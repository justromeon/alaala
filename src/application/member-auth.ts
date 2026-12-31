import { randomUUID } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import {
  createBirthdate,
  createDisplayName,
  createEmailAddress,
  createHandle,
  createMemberId,
  createPasswordHash,
  createPlainPassword,
  createUnverifiedEmail,
  createVerifiedEmail,
  generateMemberId,
  markMemberEmailVerified,
  MAX_PASSWORD_LENGTH,
  rehydrateBirthdate,
  type Birthdate,
  type BirthdateError,
  type DisplayName,
  type DisplayNameError,
  type EmailAddress,
  type EmailAddressError,
  type HandleError,
  type Member,
  type PlainPasswordError,
} from "../domain/member";
import type { DatabaseClient } from "../infrastructure/db/client";
import { emailVerificationTokens, members, sessions } from "../infrastructure/db/schema";
import {
  equalizePasswordTiming,
  hashPassword,
  verifyPassword,
} from "../infrastructure/security/password";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  type OpaqueToken,
} from "../infrastructure/security/tokens";
import { escapeHtml } from "../shared/html";
import { fromArray, type NonEmptyArray } from "../shared/non-empty";
import { err, ok, type Result } from "../shared/result";
import {
  addMilliseconds,
  createIanaTimezone,
  createSeconds,
  secondsToMilliseconds,
  toEpochMs,
  toPlainDateInTimezone,
  utcTimestampFromEpochMs,
  type IanaTimezone,
  type IanaTimezoneError,
  type Milliseconds,
  type Seconds,
  type UtcTimestamp,
} from "../shared/time";
import type { Clock, EmailSender } from "./ports";

function mustSeconds(value: number): Seconds {
  const parsed = createSeconds(value);
  if (!parsed.ok) {
    throw new Error(`Invalid duration seconds constant: ${String(value)}`);
  }
  return parsed.value;
}

export const SESSION_TTL_SECONDS = mustSeconds(30 * 24 * 60 * 60);
const SESSION_TTL_MS = secondsToMilliseconds(SESSION_TTL_SECONDS);
const VERIFICATION_TOKEN_TTL_MS = secondsToMilliseconds(mustSeconds(24 * 60 * 60));

const UTC_TIMEZONE: IanaTimezone = (() => {
  const result = createIanaTimezone("UTC");
  if (!result.ok) {
    throw new Error("UTC timezone must always be valid");
  }
  return result.value;
})();

export type FieldValidationError =
  | { readonly field: "email"; readonly code: EmailAddressError }
  | { readonly field: "password"; readonly code: PlainPasswordError }
  | { readonly field: "handle"; readonly code: HandleError }
  | { readonly field: "displayName"; readonly code: DisplayNameError }
  | { readonly field: "timezone"; readonly code: IanaTimezoneError }
  | { readonly field: "birthdate"; readonly code: BirthdateError };

export type SignupInput = {
  readonly email: string;
  readonly password: string;
  readonly handle: string;
  readonly displayName: string;
  readonly birthdate: string;
  readonly timezone: string;
};

export type SignupOutput = {
  readonly member: Member;
  readonly sessionToken: OpaqueToken;
  readonly verificationEmailSent: boolean;
};

export type SignupError =
  | { readonly kind: "VALIDATION_FAILED"; readonly fields: NonEmptyArray<FieldValidationError> }
  | { readonly kind: "EMAIL_ALREADY_EXISTS" }
  | { readonly kind: "HANDLE_ALREADY_EXISTS" };

export type LoginInput = {
  readonly email: string;
  readonly password: string;
};

export type LoginOutput = {
  readonly member: Member;
  readonly sessionToken: OpaqueToken;
};

export type LoginError = { readonly kind: "INVALID_CREDENTIALS" };

export type VerifyEmailError =
  | { readonly kind: "INVALID_TOKEN" }
  | { readonly kind: "TOKEN_EXPIRED" }
  | { readonly kind: "TOKEN_ALREADY_USED" }
  | { readonly kind: "ALREADY_VERIFIED" };

export type ResendVerificationError =
  | { readonly kind: "ALREADY_VERIFIED" }
  | { readonly kind: "EMAIL_DELIVERY_FAILED"; readonly message: string };

export type ProfileFieldValidationError =
  | { readonly field: "body"; readonly code: "EMPTY_UPDATE" }
  | { readonly field: "displayName"; readonly code: DisplayNameError }
  | { readonly field: "timezone"; readonly code: IanaTimezoneError }
  | { readonly field: "birthdate"; readonly code: BirthdateError };

export type UpdateProfileInput = {
  readonly displayName?: string | undefined;
  readonly birthdate?: string | undefined;
  readonly timezone?: string | undefined;
};

export type UpdateProfileError =
  | {
      readonly kind: "VALIDATION_FAILED";
      readonly fields: NonEmptyArray<ProfileFieldValidationError>;
    }
  | { readonly kind: "MEMBER_NOT_FOUND" };

export type MemberAuthDeps = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
  readonly emailSender: EmailSender;
  readonly appBaseUrl: string;
};

export type MemberAuthService = {
  readonly signup: (input: SignupInput) => Promise<Result<SignupOutput, SignupError>>;
  readonly login: (input: LoginInput) => Promise<Result<LoginOutput, LoginError>>;
  readonly logout: (rawSessionToken: string) => Promise<void>;
  readonly authenticateSession: (rawSessionToken: string) => Promise<Member | undefined>;
  readonly verifyEmailByToken: (rawToken: string) => Promise<Result<Member, VerifyEmailError>>;
  readonly resendVerificationEmail: (
    member: Member,
  ) => Promise<Result<void, ResendVerificationError>>;
  readonly updateProfile: (
    member: Member,
    input: UpdateProfileInput,
  ) => Promise<Result<Member, UpdateProfileError>>;
};

type MemberRow = typeof members.$inferSelect;

class TokenAlreadyUsedRollbackError extends Error {
  constructor() {
    super("Verification token already consumed");
  }
}

function addDurationOrThrow(base: UtcTimestamp, duration: Milliseconds): UtcTimestamp {
  const next = addMilliseconds(base, duration);
  if (!next.ok) {
    throw new Error(`Timestamp overflow adding ${String(duration)}ms to ${base}`);
  }
  return next.value;
}

function dateToUtcTimestamp(date: Date, columnName: string): UtcTimestamp {
  const parsed = utcTimestampFromEpochMs(date.getTime());
  if (!parsed.ok) {
    throw new Error(`Corrupt timestamp in members.${columnName}`);
  }
  return parsed.value;
}

function hydrateMember(row: MemberRow): Member {
  const id = createMemberId(row.id);
  const email = createEmailAddress(row.email);
  const handle = createHandle(row.handle);
  const displayName = createDisplayName(row.displayName);
  const birthdate = rehydrateBirthdate(row.birthdate);
  const timezone = createIanaTimezone(row.timezone);

  if (!id.ok || !email.ok || !handle.ok || !displayName.ok || !birthdate.ok || !timezone.ok) {
    throw new Error(`Corrupt persisted member row: ${row.id}`);
  }

  const emailState =
    row.emailVerifiedAt !== null
      ? createVerifiedEmail(
          email.value,
          dateToUtcTimestamp(row.emailVerifiedAt, "email_verified_at"),
        )
      : createUnverifiedEmail(email.value);

  return {
    id: id.value,
    emailState,
    handle: handle.value,
    displayName: displayName.value,
    birthdate: birthdate.value,
    timezone: timezone.value,
    createdAt: dateToUtcTimestamp(row.createdAt, "created_at"),
    updatedAt: dateToUtcTimestamp(row.updatedAt, "updated_at"),
  };
}

function getStringProperty(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null || !(key in value)) {
    return undefined;
  }
  const prop: unknown = Reflect.get(value, key);
  return typeof prop === "string" ? prop : undefined;
}

function extractPgUniqueConstraint(error: unknown): string | undefined {
  const directCode = getStringProperty(error, "code");
  if (directCode === "23505") {
    return getStringProperty(error, "constraint");
  }

  if (typeof error === "object" && error !== null && "cause" in error) {
    const cause: unknown = Reflect.get(error, "cause");
    if (getStringProperty(cause, "code") === "23505") {
      return getStringProperty(cause, "constraint");
    }
  }

  return undefined;
}

function buildVerificationEmail(
  to: EmailAddress,
  displayName: DisplayName,
  appBaseUrl: string,
  rawToken: OpaqueToken,
) {
  const verificationUrl = `${appBaseUrl}/verify-email?token=${encodeURIComponent(rawToken)}`;
  const safeDisplayName = escapeHtml(displayName);
  const safeVerificationUrl = escapeHtml(verificationUrl);

  return {
    to,
    subject: "Verify your Alaala email address",
    text: `Hi ${displayName},\n\nConfirm your email address to enable Occasion Reminders on Alaala:\n${verificationUrl}\n\nThis link expires in 24 hours.`,
    html: `<p>Hi ${safeDisplayName},</p><p>Confirm your email address to enable Occasion Reminders on Alaala:</p><p><a href="${safeVerificationUrl}">Verify your email address</a></p><p>This link expires in 24 hours.</p>`,
  };
}

export function createMemberAuthService(deps: MemberAuthDeps): MemberAuthService {
  const appBaseUrl = deps.appBaseUrl;

  return {
    async signup(input: SignupInput): Promise<Result<SignupOutput, SignupError>> {
      const now = deps.clock.now();
      const fieldErrors: FieldValidationError[] = [];

      const emailResult = createEmailAddress(input.email);
      if (!emailResult.ok) {
        fieldErrors.push({ field: "email", code: emailResult.error });
      }

      const passwordResult = createPlainPassword(input.password);
      if (!passwordResult.ok) {
        fieldErrors.push({ field: "password", code: passwordResult.error });
      }

      const handleResult = createHandle(input.handle);
      if (!handleResult.ok) {
        fieldErrors.push({ field: "handle", code: handleResult.error });
      }

      const displayNameResult = createDisplayName(input.displayName);
      if (!displayNameResult.ok) {
        fieldErrors.push({ field: "displayName", code: displayNameResult.error });
      }

      const timezoneResult = createIanaTimezone(input.timezone);
      if (!timezoneResult.ok) {
        fieldErrors.push({ field: "timezone", code: timezoneResult.error });
      }

      const referenceTimezone = timezoneResult.ok ? timezoneResult.value : UTC_TIMEZONE;
      const asOfDate = toPlainDateInTimezone(now, referenceTimezone);
      const birthdateResult = createBirthdate(input.birthdate, asOfDate);
      if (!birthdateResult.ok) {
        fieldErrors.push({ field: "birthdate", code: birthdateResult.error });
      }

      const nonEmptyErrors = fromArray(fieldErrors);
      if (
        nonEmptyErrors !== undefined ||
        !emailResult.ok ||
        !passwordResult.ok ||
        !handleResult.ok ||
        !displayNameResult.ok ||
        !timezoneResult.ok ||
        !birthdateResult.ok
      ) {
        if (nonEmptyErrors === undefined) {
          throw new Error("Validation failed without recording a field error");
        }
        return err({
          kind: "VALIDATION_FAILED",
          fields: nonEmptyErrors,
        });
      }

      const passwordHash = await hashPassword(passwordResult.value);
      const memberId = generateMemberId();
      const sessionToken = generateOpaqueToken();
      const sessionExpiresAt = addDurationOrThrow(now, SESSION_TTL_MS);
      const verificationToken = generateOpaqueToken();
      const verificationTokenId = randomUUID();
      const verificationExpiresAt = addDurationOrThrow(now, VERIFICATION_TOKEN_TTL_MS);

      const nowDate = new Date(toEpochMs(now));
      const sessionExpiresDate = new Date(toEpochMs(sessionExpiresAt));
      const verificationExpiresDate = new Date(toEpochMs(verificationExpiresAt));

      try {
        await deps.db.db.transaction(async (tx) => {
          await tx.insert(members).values({
            id: memberId,
            email: emailResult.value,
            emailVerifiedAt: null,
            passwordHash,
            handle: handleResult.value,
            displayName: displayNameResult.value,
            birthdate: birthdateResult.value,
            timezone: timezoneResult.value,
            createdAt: nowDate,
            updatedAt: nowDate,
          });

          await tx.insert(sessions).values({
            id: randomUUID(),
            memberId,
            tokenHash: hashOpaqueToken(sessionToken),
            expiresAt: sessionExpiresDate,
            revokedAt: null,
            createdAt: nowDate,
          });

          await tx.insert(emailVerificationTokens).values({
            id: verificationTokenId,
            memberId,
            tokenHash: hashOpaqueToken(verificationToken),
            expiresAt: verificationExpiresDate,
            usedAt: null,
            createdAt: nowDate,
          });
        });
      } catch (cause) {
        const constraint = extractPgUniqueConstraint(cause);
        if (constraint === "members_email_unique") {
          return err({ kind: "EMAIL_ALREADY_EXISTS" });
        }
        if (constraint === "members_handle_unique") {
          return err({ kind: "HANDLE_ALREADY_EXISTS" });
        }
        throw cause;
      }

      const emailDelivery = await deps.emailSender.send(
        buildVerificationEmail(
          emailResult.value,
          displayNameResult.value,
          appBaseUrl,
          verificationToken,
        ),
      );

      if (!emailDelivery.ok) {
        await deps.db.db
          .delete(emailVerificationTokens)
          .where(eq(emailVerificationTokens.id, verificationTokenId));
      }

      const member: Member = {
        id: memberId,
        emailState: createUnverifiedEmail(emailResult.value),
        handle: handleResult.value,
        displayName: displayNameResult.value,
        birthdate: birthdateResult.value,
        timezone: timezoneResult.value,
        createdAt: now,
        updatedAt: now,
      };

      return ok({
        member,
        sessionToken,
        verificationEmailSent: emailDelivery.ok,
      });
    },

    async login(input: LoginInput): Promise<Result<LoginOutput, LoginError>> {
      const emailResult = createEmailAddress(input.email);
      if (
        !emailResult.ok ||
        input.password.length === 0 ||
        input.password.length > MAX_PASSWORD_LENGTH
      ) {
        await equalizePasswordTiming();
        return err({ kind: "INVALID_CREDENTIALS" });
      }

      const rows = await deps.db.db
        .select()
        .from(members)
        .where(eq(members.email, emailResult.value))
        .limit(1);

      const row = rows[0];
      if (row === undefined) {
        await equalizePasswordTiming();
        return err({ kind: "INVALID_CREDENTIALS" });
      }

      const storedHash = createPasswordHash(row.passwordHash);
      if (!storedHash.ok) {
        throw new Error(`Corrupt password hash for member: ${row.id}`);
      }

      const passwordMatches = await verifyPassword(storedHash.value, input.password);
      if (!passwordMatches) {
        return err({ kind: "INVALID_CREDENTIALS" });
      }

      const now = deps.clock.now();
      const sessionToken = generateOpaqueToken();
      const sessionExpiresAt = addDurationOrThrow(now, SESSION_TTL_MS);

      await deps.db.db.insert(sessions).values({
        id: randomUUID(),
        memberId: row.id,
        tokenHash: hashOpaqueToken(sessionToken),
        expiresAt: new Date(toEpochMs(sessionExpiresAt)),
        revokedAt: null,
        createdAt: new Date(toEpochMs(now)),
      });

      return ok({
        member: hydrateMember(row),
        sessionToken,
      });
    },

    async logout(rawSessionToken: string): Promise<void> {
      if (rawSessionToken.length === 0) {
        return;
      }

      const now = deps.clock.now();
      await deps.db.db
        .update(sessions)
        .set({ revokedAt: new Date(toEpochMs(now)) })
        .where(
          and(eq(sessions.tokenHash, hashOpaqueToken(rawSessionToken)), isNull(sessions.revokedAt)),
        );
    },

    async authenticateSession(rawSessionToken: string): Promise<Member | undefined> {
      if (rawSessionToken.length === 0) {
        return undefined;
      }

      const nowDate = new Date(toEpochMs(deps.clock.now()));
      const rows = await deps.db.db
        .select({ member: members })
        .from(sessions)
        .innerJoin(members, eq(sessions.memberId, members.id))
        .where(
          and(
            eq(sessions.tokenHash, hashOpaqueToken(rawSessionToken)),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, nowDate),
          ),
        )
        .limit(1);

      const matched = rows[0];
      if (matched === undefined) {
        return undefined;
      }

      return hydrateMember(matched.member);
    },

    async verifyEmailByToken(rawToken: string): Promise<Result<Member, VerifyEmailError>> {
      const trimmedToken = rawToken.trim();
      if (trimmedToken.length === 0) {
        return err({ kind: "INVALID_TOKEN" });
      }

      const now = deps.clock.now();
      const nowDate = new Date(toEpochMs(now));
      const tokenHash = hashOpaqueToken(trimmedToken);

      try {
        return await deps.db.db.transaction(async (tx) => {
          const tokenRows = await tx
            .select()
            .from(emailVerificationTokens)
            .where(eq(emailVerificationTokens.tokenHash, tokenHash))
            .limit(1);

          const tokenRow = tokenRows[0];
          if (tokenRow === undefined) {
            return err({ kind: "INVALID_TOKEN" });
          }

          if (tokenRow.usedAt !== null) {
            return err({ kind: "TOKEN_ALREADY_USED" });
          }

          if (tokenRow.expiresAt.getTime() <= nowDate.getTime()) {
            return err({ kind: "TOKEN_EXPIRED" });
          }

          const memberRows = await tx
            .select()
            .from(members)
            .where(eq(members.id, tokenRow.memberId))
            .limit(1);

          const memberRow = memberRows[0];
          if (memberRow === undefined) {
            return err({ kind: "INVALID_TOKEN" });
          }

          const member = hydrateMember(memberRow);
          const verified = markMemberEmailVerified(member, now);
          if (!verified.ok) {
            return err({ kind: "ALREADY_VERIFIED" });
          }

          const updatedMembers = await tx
            .update(members)
            .set({ emailVerifiedAt: nowDate, updatedAt: nowDate })
            .where(and(eq(members.id, member.id), isNull(members.emailVerifiedAt)))
            .returning();

          const updatedRow = updatedMembers[0];
          if (updatedRow === undefined) {
            return err({ kind: "ALREADY_VERIFIED" });
          }

          const consumed = await tx
            .update(emailVerificationTokens)
            .set({ usedAt: nowDate })
            .where(
              and(
                eq(emailVerificationTokens.id, tokenRow.id),
                isNull(emailVerificationTokens.usedAt),
              ),
            )
            .returning({ id: emailVerificationTokens.id });

          if (consumed.length === 0) {
            throw new TokenAlreadyUsedRollbackError();
          }

          return ok(hydrateMember(updatedRow));
        });
      } catch (cause) {
        if (cause instanceof TokenAlreadyUsedRollbackError) {
          return err({ kind: "TOKEN_ALREADY_USED" });
        }
        throw cause;
      }
    },

    async resendVerificationEmail(member: Member): Promise<Result<void, ResendVerificationError>> {
      switch (member.emailState.status) {
        case "verified":
          return err({ kind: "ALREADY_VERIFIED" });
        case "unverified": {
          const now = deps.clock.now();
          const verificationToken = generateOpaqueToken();
          const tokenId = randomUUID();
          const expiresAt = addDurationOrThrow(now, VERIFICATION_TOKEN_TTL_MS);

          const issued = await deps.db.db.transaction(async (tx) => {
            const currentRows = await tx
              .select({ emailVerifiedAt: members.emailVerifiedAt })
              .from(members)
              .where(eq(members.id, member.id))
              .for("update")
              .limit(1);

            const current = currentRows[0];
            if (current?.emailVerifiedAt !== null) {
              return false;
            }

            await tx.insert(emailVerificationTokens).values({
              id: tokenId,
              memberId: member.id,
              tokenHash: hashOpaqueToken(verificationToken),
              expiresAt: new Date(toEpochMs(expiresAt)),
              usedAt: null,
              createdAt: new Date(toEpochMs(now)),
            });

            return true;
          });

          if (!issued) {
            return err({ kind: "ALREADY_VERIFIED" });
          }

          const delivery = await deps.emailSender.send(
            buildVerificationEmail(
              member.emailState.email,
              member.displayName,
              appBaseUrl,
              verificationToken,
            ),
          );

          if (!delivery.ok) {
            await deps.db.db
              .delete(emailVerificationTokens)
              .where(eq(emailVerificationTokens.id, tokenId));
            return err({
              kind: "EMAIL_DELIVERY_FAILED",
              message: delivery.error.message,
            });
          }

          return ok(undefined);
        }
      }
    },

    async updateProfile(
      member: Member,
      input: UpdateProfileInput,
    ): Promise<Result<Member, UpdateProfileError>> {
      if (
        input.displayName === undefined &&
        input.birthdate === undefined &&
        input.timezone === undefined
      ) {
        return err({
          kind: "VALIDATION_FAILED",
          fields: [{ field: "body", code: "EMPTY_UPDATE" }],
        });
      }

      const now = deps.clock.now();
      const fieldErrors: ProfileFieldValidationError[] = [];

      let nextDisplayName: DisplayName | undefined;
      if (input.displayName !== undefined) {
        const parsed = createDisplayName(input.displayName);
        if (!parsed.ok) {
          fieldErrors.push({ field: "displayName", code: parsed.error });
        } else {
          nextDisplayName = parsed.value;
        }
      }

      let nextTimezone: IanaTimezone | undefined;
      if (input.timezone !== undefined) {
        const parsed = createIanaTimezone(input.timezone);
        if (!parsed.ok) {
          fieldErrors.push({ field: "timezone", code: parsed.error });
        } else {
          nextTimezone = parsed.value;
        }
      }

      let nextBirthdate: Birthdate | undefined;
      if (input.birthdate !== undefined || nextTimezone !== undefined) {
        const effectiveTimezone = nextTimezone ?? member.timezone;
        const asOfDate = toPlainDateInTimezone(now, effectiveTimezone);
        const birthdateCandidate = input.birthdate ?? member.birthdate;
        const parsed = createBirthdate(birthdateCandidate, asOfDate);
        if (!parsed.ok) {
          fieldErrors.push({ field: "birthdate", code: parsed.error });
        } else if (input.birthdate !== undefined) {
          nextBirthdate = parsed.value;
        }
      }

      const nonEmptyErrors = fromArray(fieldErrors);
      if (nonEmptyErrors !== undefined) {
        return err({
          kind: "VALIDATION_FAILED",
          fields: nonEmptyErrors,
        });
      }

      const updatedRows = await deps.db.db
        .update(members)
        .set({
          ...(nextDisplayName !== undefined ? { displayName: nextDisplayName } : {}),
          ...(nextBirthdate !== undefined ? { birthdate: nextBirthdate } : {}),
          ...(nextTimezone !== undefined ? { timezone: nextTimezone } : {}),
          updatedAt: new Date(toEpochMs(now)),
        })
        .where(eq(members.id, member.id))
        .returning();

      const updatedRow = updatedRows[0];
      if (updatedRow === undefined) {
        return err({ kind: "MEMBER_NOT_FOUND" });
      }

      return ok(hydrateMember(updatedRow));
    },
  };
}
