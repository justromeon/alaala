import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createBrandedTransform, createBrandedValidator, type Brand } from "../shared/brand";
import { err, ok, type Result } from "../shared/result";
import {
  createPlainDate,
  type IanaTimezone,
  type PlainDate,
  type PlainDateError,
  type UtcTimestamp,
} from "../shared/time";

export const MINIMUM_MEMBER_AGE_YEARS = 13;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDLE_REGEX = /^[a-z0-9_]+$/;
const MAX_EMAIL_LENGTH = 254;
const MIN_HANDLE_LENGTH = 3;
const MAX_HANDLE_LENGTH = 30;
const MAX_DISPLAY_NAME_LENGTH = 50;
const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

const emailSchema = z.email();

function hasForbiddenDisplayNameChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

export type MemberId = Brand<string, "MemberId">;
export type MemberIdError = "INVALID_MEMBER_ID";

export const createMemberId = createBrandedValidator<string, "MemberId", MemberIdError>((input) => {
  if (!UUID_REGEX.test(input)) {
    return err("INVALID_MEMBER_ID");
  }
  return ok(input.toLowerCase());
});

const brandMemberId = createBrandedTransform<string, string, "MemberId">((id) => id);

export function generateMemberId(): MemberId {
  return brandMemberId(randomUUID());
}

export type EmailAddress = Brand<string, "EmailAddress">;
export type EmailAddressError = "EMPTY" | "TOO_LONG" | "INVALID_FORMAT";

export const createEmailAddress = createBrandedValidator<string, "EmailAddress", EmailAddressError>(
  (input) => {
    const normalized = input.trim().toLowerCase();
    if (normalized.length === 0) {
      return err("EMPTY");
    }
    if (normalized.length > MAX_EMAIL_LENGTH) {
      return err("TOO_LONG");
    }
    if (!emailSchema.safeParse(normalized).success) {
      return err("INVALID_FORMAT");
    }
    return ok(normalized);
  },
);

export type Handle = Brand<string, "Handle">;
export type HandleError = "TOO_SHORT" | "TOO_LONG" | "INVALID_CHARACTERS";

export const createHandle = createBrandedValidator<string, "Handle", HandleError>((input) => {
  const normalized = input.trim().toLowerCase();
  if (normalized.length < MIN_HANDLE_LENGTH) {
    return err("TOO_SHORT");
  }
  if (normalized.length > MAX_HANDLE_LENGTH) {
    return err("TOO_LONG");
  }
  if (!HANDLE_REGEX.test(normalized)) {
    return err("INVALID_CHARACTERS");
  }
  return ok(normalized);
});

export type DisplayName = Brand<string, "DisplayName">;
export type DisplayNameError = "EMPTY" | "TOO_LONG" | "INVALID_CHARACTERS";

export const createDisplayName = createBrandedValidator<string, "DisplayName", DisplayNameError>(
  (input) => {
    if (hasForbiddenDisplayNameChar(input)) {
      return err("INVALID_CHARACTERS");
    }
    const trimmed = input.trim();
    if (trimmed.length === 0) {
      return err("EMPTY");
    }
    if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
      return err("TOO_LONG");
    }
    return ok(trimmed);
  },
);

export type PlainPassword = Brand<string, "PlainPassword">;
export type PlainPasswordError = "TOO_SHORT" | "TOO_LONG";

export const createPlainPassword = createBrandedValidator<
  string,
  "PlainPassword",
  PlainPasswordError
>((input) => {
  if (input.length < MIN_PASSWORD_LENGTH) {
    return err("TOO_SHORT");
  }
  if (input.length > MAX_PASSWORD_LENGTH) {
    return err("TOO_LONG");
  }
  return ok(input);
});

export type PasswordHash = Brand<string, "PasswordHash">;
export type PasswordHashError = "INVALID_PASSWORD_HASH";

export const createPasswordHash = createBrandedValidator<string, "PasswordHash", PasswordHashError>(
  (input) => {
    if (!input.startsWith("$argon2id$")) {
      return err("INVALID_PASSWORD_HASH");
    }
    return ok(input);
  },
);

export type Birthdate = Brand<string, "Birthdate">;
export type BirthdateError = PlainDateError | "NOT_IN_PAST" | "UNDER_MINIMUM_AGE";

const brandBirthdate = createBrandedTransform<PlainDate, string, "Birthdate">((date) => date);

function parsePlainDateParts(date: PlainDate): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
} {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

export function createBirthdate(
  rawDate: string,
  asOf: PlainDate,
): Result<Birthdate, BirthdateError> {
  const parsed = createPlainDate(rawDate);
  if (!parsed.ok) {
    return parsed;
  }

  if (parsed.value >= asOf) {
    return err("NOT_IN_PAST");
  }

  const birth = parsePlainDateParts(parsed.value);
  const reference = parsePlainDateParts(asOf);

  let age = reference.year - birth.year;
  if (
    reference.month < birth.month ||
    (reference.month === birth.month && reference.day < birth.day)
  ) {
    age -= 1;
  }

  if (age < MINIMUM_MEMBER_AGE_YEARS) {
    return err("UNDER_MINIMUM_AGE");
  }

  return ok(brandBirthdate(parsed.value));
}

export function rehydrateBirthdate(rawDate: string): Result<Birthdate, PlainDateError> {
  const parsed = createPlainDate(rawDate);
  if (!parsed.ok) {
    return parsed;
  }
  return ok(brandBirthdate(parsed.value));
}

export type UnverifiedEmail = {
  readonly status: "unverified";
  readonly email: EmailAddress;
};

export type VerifiedEmail = {
  readonly status: "verified";
  readonly email: EmailAddress;
  readonly verifiedAt: UtcTimestamp;
};

export type EmailVerificationState = UnverifiedEmail | VerifiedEmail;
export type EmailVerificationError = "ALREADY_VERIFIED";

export function createUnverifiedEmail(email: EmailAddress): UnverifiedEmail {
  return {
    status: "unverified",
    email,
  };
}

export function createVerifiedEmail(email: EmailAddress, verifiedAt: UtcTimestamp): VerifiedEmail {
  return {
    status: "verified",
    email,
    verifiedAt,
  };
}

export function verifyEmail(
  state: EmailVerificationState,
  verifiedAt: UtcTimestamp,
): Result<VerifiedEmail, EmailVerificationError> {
  switch (state.status) {
    case "unverified":
      return ok(createVerifiedEmail(state.email, verifiedAt));
    case "verified":
      return err("ALREADY_VERIFIED");
  }
}

export type Member = {
  readonly id: MemberId;
  readonly emailState: EmailVerificationState;
  readonly handle: Handle;
  readonly displayName: DisplayName;
  readonly birthdate: Birthdate;
  readonly timezone: IanaTimezone;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
};

export type MemberProfilePatch = {
  readonly displayName?: DisplayName;
  readonly birthdate?: Birthdate;
  readonly timezone?: IanaTimezone;
};

export function updateMemberProfile(
  member: Member,
  patch: MemberProfilePatch,
  updatedAt: UtcTimestamp,
): Member {
  return {
    ...member,
    displayName: patch.displayName ?? member.displayName,
    birthdate: patch.birthdate ?? member.birthdate,
    timezone: patch.timezone ?? member.timezone,
    updatedAt,
  };
}

export function markMemberEmailVerified(
  member: Member,
  verifiedAt: UtcTimestamp,
): Result<Member, EmailVerificationError> {
  const verified = verifyEmail(member.emailState, verifiedAt);
  if (!verified.ok) {
    return verified;
  }

  return ok({
    ...member,
    emailState: verified.value,
    updatedAt: verifiedAt,
  });
}
