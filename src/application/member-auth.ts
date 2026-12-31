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
  rehydrateBirthdate,
  updateMemberProfile,
  type Birthdate,
  type BirthdateError,
  type DisplayName,
  type DisplayNameError,
  type EmailAddress,
  type EmailAddressError,
  type HandleError,
  type Member,
  type MemberProfilePatch,
  type PlainPasswordError,
} from "../domain/member";
import type { DatabaseClient } from "../infrastructure/db/client";
import { emailVerificationTokens, members, sessions } from "../infrastructure/db/schema";
import {
  hashPassword,
  verifyPassword,
  verifyPasswordAgainstDummy,
} from "../infrastructure/security/password";
import { generateOpaqueToken, hashOpaqueToken } from "../infrastructure/security/tokens";
import { err, ok, type Result } from "../shared/result";
import {
  createIanaTimezone,
  toEpochMs,
  toPlainDateInTimezone,
  utcTimestampFromEpochMs,
  type IanaTimezone,
  type IanaTimezoneError,
  type UtcTimestamp,
} from "../shared/time";
import type { Clock, EmailSender } from "./ports";

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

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
  readonly sessionToken: string;
  readonly sessionExpiresAt: UtcTimestamp;
  readonly verificationEmailSent: boolean;
};

export type SignupError =
  | { readonly kind: "VALIDATION_FAILED"; readonly fields: readonly FieldValidationError[] }
  | { readonly kind: "EMAIL_ALREADY_EXISTS" }
  | { readonly kind: "HANDLE_ALREADY_EXISTS" };

export type LoginInput = {
  readonly email: string;
  readonly password: string;
};

export type LoginOutput = {
  readonly member: Member;
  readonly sessionToken: string;
  readonly sessionExpiresAt: UtcTimestamp;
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
  | { readonly field: "displayName"; readonly code: DisplayNameError }
  | { readonly field: "timezone"; readonly code: IanaTimezoneError }
  | { readonly field: "birthdate"; readonly code: BirthdateError };

export type UpdateProfileInput = {
  readonly displayName?: string | undefined;
  readonly birthdate?: string | undefined;
  readonly timezone?: string | undefined;
};

export type UpdateProfileError = {
  readonly kind: "VALIDATION_FAILED";
  readonly fields: readonly ProfileFieldValidationError[];
};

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

function addDurationMs(base: UtcTimestamp, deltaMs: number): UtcTimestamp {
  const next = utcTimestampFromEpochMs(toEpochMs(base) + deltaMs);
  if (!next.ok) {
    throw new Error(`Timestamp overflow adding ${String(deltaMs)}ms to ${base}`);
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
  displayName: string,
  appBaseUrl: string,
  rawToken: string,
) {
  const verificationUrl = `${appBaseUrl}/verify-email?token=${encodeURIComponent(rawToken)}`;
  return {
    to,
    subject: "Verify your Alaala email address",
    text: `Hi ${displayName},\n\nConfirm your email address to enable Occasion Reminders on Alaala:\n${verificationUrl}\n\nThis link expires in 24 hours.`,
    html: `<p>Hi ${displayName},</p><p>Confirm your email address to enable Occasion Reminders on Alaala:</p><p><a href="${verificationUrl}">Verify your email address</a></p><p>This link expires in 24 hours.</p>`,
  };
}

export function createMemberAuthService(deps: MemberAuthDeps): MemberAuthService {
  const normalizedBaseUrl = deps.appBaseUrl.replace(/\/+$/, "");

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

      if (
        !emailResult.ok ||
        !passwordResult.ok ||
        !handleResult.ok ||
        !displayNameResult.ok ||
        !timezoneResult.ok ||
        !birthdateResult.ok
      ) {
        return err({
          kind: "VALIDATION_FAILED",
          fields: fieldErrors,
        });
      }

      const passwordHash = await hashPassword(passwordResult.value);
      const memberId = generateMemberId();
      const sessionToken = generateOpaqueToken();
      const sessionExpiresAt = addDurationMs(now, SESSION_TTL_MS);
      const verificationToken = generateOpaqueToken();
      const verificationExpiresAt = addDurationMs(now, VERIFICATION_TOKEN_TTL_MS);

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
            id: randomUUID(),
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
          normalizedBaseUrl,
          verificationToken,
        ),
      );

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
        sessionExpiresAt,
        verificationEmailSent: emailDelivery.ok,
      });
    },

    async login(input: LoginInput): Promise<Result<LoginOutput, LoginError>> {
      const emailResult = createEmailAddress(input.email);
      if (!emailResult.ok) {
        await verifyPasswordAgainstDummy(input.password);
        return err({ kind: "INVALID_CREDENTIALS" });
      }

      const rows = await deps.db.db
        .select()
        .from(members)
        .where(eq(members.email, emailResult.value))
        .limit(1);

      const row = rows[0];
      if (row === undefined) {
        await verifyPasswordAgainstDummy(input.password);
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
      const sessionExpiresAt = addDurationMs(now, SESSION_TTL_MS);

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
        sessionExpiresAt,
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

      return deps.db.db.transaction(async (tx) => {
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
          return err({ kind: "TOKEN_ALREADY_USED" });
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
          .returning({ id: members.id });

        if (updatedMembers.length === 0) {
          return err({ kind: "ALREADY_VERIFIED" });
        }

        return ok(verified.value);
      });
    },

    async resendVerificationEmail(member: Member): Promise<Result<void, ResendVerificationError>> {
      switch (member.emailState.status) {
        case "verified":
          return err({ kind: "ALREADY_VERIFIED" });
        case "unverified": {
          const now = deps.clock.now();
          const verificationToken = generateOpaqueToken();
          const tokenId = randomUUID();
          const expiresAt = addDurationMs(now, VERIFICATION_TOKEN_TTL_MS);

          await deps.db.db.insert(emailVerificationTokens).values({
            id: tokenId,
            memberId: member.id,
            tokenHash: hashOpaqueToken(verificationToken),
            expiresAt: new Date(toEpochMs(expiresAt)),
            usedAt: null,
            createdAt: new Date(toEpochMs(now)),
          });

          const delivery = await deps.emailSender.send(
            buildVerificationEmail(
              member.emailState.email,
              member.displayName,
              normalizedBaseUrl,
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
      if (input.birthdate !== undefined) {
        const effectiveTimezone = nextTimezone ?? member.timezone;
        const asOfDate = toPlainDateInTimezone(now, effectiveTimezone);
        const parsed = createBirthdate(input.birthdate, asOfDate);
        if (!parsed.ok) {
          fieldErrors.push({ field: "birthdate", code: parsed.error });
        } else {
          nextBirthdate = parsed.value;
        }
      }

      if (fieldErrors.length > 0) {
        return err({
          kind: "VALIDATION_FAILED",
          fields: fieldErrors,
        });
      }

      const patch: MemberProfilePatch = {
        ...(nextDisplayName !== undefined ? { displayName: nextDisplayName } : {}),
        ...(nextBirthdate !== undefined ? { birthdate: nextBirthdate } : {}),
        ...(nextTimezone !== undefined ? { timezone: nextTimezone } : {}),
      };

      const updatedMember = updateMemberProfile(member, patch, now);

      await deps.db.db
        .update(members)
        .set({
          displayName: updatedMember.displayName,
          birthdate: updatedMember.birthdate,
          timezone: updatedMember.timezone,
          updatedAt: new Date(toEpochMs(updatedMember.updatedAt)),
        })
        .where(eq(members.id, member.id));

      return ok(updatedMember);
    },
  };
}
