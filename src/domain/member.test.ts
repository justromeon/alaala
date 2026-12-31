import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createIanaTimezone,
  createPlainDate,
  createUtcTimestamp,
  type PlainDate,
} from "../shared/time";
import {
  createBirthdate,
  createDisplayName,
  createEmailAddress,
  createHandle,
  createMemberId,
  createPasswordHash,
  createPlainPassword,
  createUnverifiedEmail,
  generateMemberId,
  markMemberEmailVerified,
  MINIMUM_MEMBER_AGE_YEARS,
  rehydrateBirthdate,
  updateMemberProfile,
  verifyEmail,
  type Birthdate,
  type DisplayName,
  type EmailAddress,
  type EmailVerificationState,
  type Handle,
  type Member,
  type MemberId,
  type PasswordHash,
  type PlainPassword,
  type VerifiedEmail,
} from "./member";

function mustPlainDate(raw: string): PlainDate {
  const result = createPlainDate(raw);
  if (!result.ok) {
    throw new Error(`Invalid test PlainDate: ${raw}`);
  }
  return result.value;
}

function mustTimestamp(raw: string) {
  const result = createUtcTimestamp(raw);
  if (!result.ok) {
    throw new Error(`Invalid test UtcTimestamp: ${raw}`);
  }
  return result.value;
}

function mustTimezone(raw: string) {
  const result = createIanaTimezone(raw);
  if (!result.ok) {
    throw new Error(`Invalid test IanaTimezone: ${raw}`);
  }
  return result.value;
}

function computeExpectedAge(
  birthY: number,
  birthM: number,
  birthD: number,
  asOfY: number,
  asOfM: number,
  asOfD: number,
): number {
  let age = asOfY - birthY;
  if (asOfM < birthM || (asOfM === birthM && asOfD < birthD)) {
    age -= 1;
  }
  return age;
}

describe("EmailAddress", () => {
  it("trims, lowercases, and validates email addresses", () => {
    expect(createEmailAddress("  Alice.Example+tag@Example.COM  ")).toEqual({
      ok: true,
      value: "alice.example+tag@example.com",
    });

    expect(createEmailAddress("")).toEqual({ ok: false, error: "EMPTY" });
    expect(createEmailAddress("   ")).toEqual({ ok: false, error: "EMPTY" });
    expect(createEmailAddress("not-an-email")).toEqual({ ok: false, error: "INVALID_FORMAT" });
    expect(createEmailAddress("alice@localhost")).toEqual({ ok: false, error: "INVALID_FORMAT" });
    expect(createEmailAddress("alice @example.com")).toEqual({
      ok: false,
      error: "INVALID_FORMAT",
    });
    expect(createEmailAddress(`${"a".repeat(245)}@example.com`)).toEqual({
      ok: false,
      error: "TOO_LONG",
    });
  });

  it("canonicalizes valid emails idempotently and rejects whitespace/missing-@ strings", async () => {
    const localPartArb = fc
      .stringMatching(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,20}[A-Za-z0-9]$/)
      .filter((s) => !s.includes(".."));
    const domainLabelArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9-]{0,10}[A-Za-z0-9]$/);
    const tldArb = fc.constantFrom("com", "org", "net", "ph", "dev", "io");
    const padArb = fc.constantFrom("", " ", "  ");

    await fc.assert(
      fc.property(
        padArb,
        localPartArb,
        domainLabelArb,
        tldArb,
        padArb,
        (lead, local, domain, tld, trail) => {
          const raw = `${lead}${local}@${domain}.${tld}${trail}`;
          const result = createEmailAddress(raw);
          expect(result.ok).toBe(true);
          if (!result.ok) return;

          expect(result.value).toBe(`${local}@${domain}.${tld}`.toLowerCase());
          expect(createEmailAddress(result.value)).toEqual(result);
          expectTypeOf(result.value).toEqualTypeOf<EmailAddress>();
        },
      ),
    );

    await fc.assert(
      fc.property(
        fc.string().filter((s) => !s.includes("@") || /\s/.test(s.trim())),
        (invalid) => {
          expect(createEmailAddress(invalid).ok).toBe(false);
        },
      ),
    );
  });

  it("keeps EmailAddress nominally distinct from raw string and Handle", () => {
    expectTypeOf<string>().not.toExtend<EmailAddress>();
    expectTypeOf<EmailAddress>().not.toEqualTypeOf<Handle>();
  });
});

describe("Handle", () => {
  it("accepts and canonicalizes 3-30 char [a-z0-9_] handles and rejects invalid length or characters", () => {
    expect(createHandle("abc")).toEqual({ ok: true, value: "abc" });
    expect(createHandle("  Alice_01  ")).toEqual({ ok: true, value: "alice_01" });
    expect(createHandle("a".repeat(30))).toEqual({ ok: true, value: "a".repeat(30) });

    expect(createHandle("ab")).toEqual({ ok: false, error: "TOO_SHORT" });
    expect(createHandle("   ")).toEqual({ ok: false, error: "TOO_SHORT" });
    expect(createHandle("a".repeat(31))).toEqual({ ok: false, error: "TOO_LONG" });
    expect(createHandle("@alice")).toEqual({ ok: false, error: "INVALID_CHARACTERS" });
    expect(createHandle("alice-01")).toEqual({ ok: false, error: "INVALID_CHARACTERS" });
    expect(createHandle("alice 01")).toEqual({ ok: false, error: "INVALID_CHARACTERS" });
  });

  it("matches exact length [3, 30] and [a-z0-9_] character rules across arbitrary strings", async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 40 }), (raw) => {
        const result = createHandle(raw);
        const normalized = raw.trim().toLowerCase();
        const expectedValid = /^[a-z0-9_]{3,30}$/.test(normalized);

        expect(result.ok).toBe(expectedValid);
        if (result.ok) {
          expect(result.value).toBe(normalized);
          expect(createHandle(result.value)).toEqual(result);
          expectTypeOf(result.value).toEqualTypeOf<Handle>();
        }
      }),
    );
  });

  it("keeps Handle nominally distinct from raw string and DisplayName", () => {
    expectTypeOf<string>().not.toExtend<Handle>();
    expectTypeOf<Handle>().not.toEqualTypeOf<DisplayName>();
  });
});

describe("DisplayName", () => {
  it("trims 1-50 single-line display names and rejects empty, multiline, control chars, or >50 chars", () => {
    expect(createDisplayName("  Maria Clara  ")).toEqual({ ok: true, value: "Maria Clara" });
    expect(createDisplayName("A")).toEqual({ ok: true, value: "A" });
    expect(createDisplayName("x".repeat(50))).toEqual({ ok: true, value: "x".repeat(50) });

    expect(createDisplayName("")).toEqual({ ok: false, error: "EMPTY" });
    expect(createDisplayName("   ")).toEqual({ ok: false, error: "EMPTY" });
    expect(createDisplayName("x".repeat(51))).toEqual({ ok: false, error: "TOO_LONG" });
    expect(createDisplayName("Maria\nClara")).toEqual({ ok: false, error: "INVALID_CHARACTERS" });
    expect(createDisplayName("Maria\rClara")).toEqual({ ok: false, error: "INVALID_CHARACTERS" });
    expect(createDisplayName("Maria\tClara")).toEqual({ ok: false, error: "INVALID_CHARACTERS" });
    expect(createDisplayName("Maria\u0000Clara")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });
    expect(createDisplayName("Maria\u2028Clara")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });
  });

  it("enforces exact single-line trimmed [1, 50] invariants across arbitrary strings", async () => {
    const hasForbiddenChar = (raw: string): boolean => {
      for (let i = 0; i < raw.length; i += 1) {
        const code = raw.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) {
          return true;
        }
      }
      return false;
    };

    await fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 65 }), (raw) => {
        const result = createDisplayName(raw);
        const hasForbidden = hasForbiddenChar(raw);
        const trimmed = raw.trim();
        const expectedValid = !hasForbidden && trimmed.length >= 1 && trimmed.length <= 50;

        expect(result.ok).toBe(expectedValid);
        if (result.ok) {
          expect(result.value).toBe(trimmed);
          expect(createDisplayName(result.value)).toEqual(result);
          expectTypeOf(result.value).toEqualTypeOf<DisplayName>();
        }
      }),
    );
  });
});

describe("Birthdate", () => {
  it("enforces past calendar date and minimum age of 13 including exact birthday and leap-day boundaries", () => {
    const asOf = mustPlainDate("2026-05-01");

    expect(createBirthdate("2013-05-01", asOf)).toEqual({ ok: true, value: "2013-05-01" });
    expect(createBirthdate("2013-05-02", asOf)).toEqual({ ok: false, error: "UNDER_MINIMUM_AGE" });
    expect(createBirthdate("2026-05-01", asOf)).toEqual({ ok: false, error: "NOT_IN_PAST" });
    expect(createBirthdate("2026-05-02", asOf)).toEqual({ ok: false, error: "NOT_IN_PAST" });
    expect(createBirthdate("2012-02-29", mustPlainDate("2025-02-28"))).toEqual({
      ok: false,
      error: "UNDER_MINIMUM_AGE",
    });
    expect(createBirthdate("2012-02-29", mustPlainDate("2025-03-01"))).toEqual({
      ok: true,
      value: "2012-02-29",
    });
    expect(createBirthdate("2013-02-29", asOf)).toEqual({
      ok: false,
      error: "INVALID_CALENDAR_DATE",
    });
    expect(createBirthdate("not-a-date", asOf)).toEqual({ ok: false, error: "INVALID_FORMAT" });
  });

  it("matches exact >= 13 age boundary across arbitrary valid birthdates and reference dates", async () => {
    const validDateArb = (minYear: number, maxYear: number) =>
      fc
        .tuple(
          fc.integer({ min: minYear, max: maxYear }),
          fc.integer({ min: 1, max: 12 }),
          fc.integer({ min: 1, max: 31 }),
        )
        .map(([y, m, d]) => ({
          y,
          m,
          d,
          raw: `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
        }))
        .filter((entry) => createPlainDate(entry.raw).ok);

    await fc.assert(
      fc.property(validDateArb(1950, 2035), validDateArb(2020, 2035), (birth, asOf) => {
        const asOfDate = mustPlainDate(asOf.raw);
        const result = createBirthdate(birth.raw, asOfDate);

        if (birth.raw >= asOf.raw) {
          expect(result).toEqual({ ok: false, error: "NOT_IN_PAST" });
          return;
        }

        const expectedAge = computeExpectedAge(birth.y, birth.m, birth.d, asOf.y, asOf.m, asOf.d);
        if (expectedAge < MINIMUM_MEMBER_AGE_YEARS) {
          expect(result).toEqual({ ok: false, error: "UNDER_MINIMUM_AGE" });
          return;
        }

        expect(result).toEqual({ ok: true, value: birth.raw });
        if (result.ok) {
          expectTypeOf(result.value).toEqualTypeOf<Birthdate>();
        }
      }),
    );
  });

  it("rehydrates persisted valid calendar dates without clock checks and rejects invalid dates", () => {
    expect(rehydrateBirthdate("2024-02-29")).toEqual({ ok: true, value: "2024-02-29" });
    expect(rehydrateBirthdate("2025-02-29")).toEqual({ ok: false, error: "INVALID_CALENDAR_DATE" });
    expect(rehydrateBirthdate("bad")).toEqual({ ok: false, error: "INVALID_FORMAT" });
  });

  it("keeps Birthdate nominally distinct from PlainDate and raw string", () => {
    expectTypeOf<Birthdate>().not.toEqualTypeOf<PlainDate>();
    expectTypeOf<string>().not.toExtend<Birthdate>();
  });
});

describe("PlainPassword, PasswordHash, and MemberId", () => {
  it("enforces exact 8-128 character bounds without trimming passwords", () => {
    expect(createPlainPassword("12345678")).toEqual({ ok: true, value: "12345678" });
    expect(createPlainPassword("   pass  ")).toEqual({ ok: true, value: "   pass  " });
    expect(createPlainPassword("a".repeat(128))).toEqual({ ok: true, value: "a".repeat(128) });
    expect(createPlainPassword("1234567")).toEqual({ ok: false, error: "TOO_SHORT" });
    expect(createPlainPassword("a".repeat(129))).toEqual({ ok: false, error: "TOO_LONG" });
  });

  it("validates Argon2id password hashes and UUID MemberIds", () => {
    const generated = generateMemberId();
    expect(createMemberId(generated)).toEqual({ ok: true, value: generated });
    expect(createMemberId(generated.toUpperCase())).toEqual({ ok: true, value: generated });
    expect(createMemberId("not-a-uuid")).toEqual({ ok: false, error: "INVALID_MEMBER_ID" });

    expect(createPasswordHash("$argon2id$v=19$m=19456,t=2,p=1$salt$hash")).toEqual({
      ok: true,
      value: "$argon2id$v=19$m=19456,t=2,p=1$salt$hash",
    });
    expect(createPasswordHash("$bcrypt$fake")).toEqual({
      ok: false,
      error: "INVALID_PASSWORD_HASH",
    });

    expectTypeOf<MemberId>().not.toEqualTypeOf<EmailAddress>();
    expectTypeOf<PlainPassword>().not.toEqualTypeOf<PasswordHash>();
  });
});

describe("EmailVerificationState and Member transitions", () => {
  it("transitions Unverified -> Verified with timestamp and rejects double verification", () => {
    const emailResult = createEmailAddress("alice@example.com");
    if (!emailResult.ok) throw new Error("expected valid email");

    const unverified: EmailVerificationState = createUnverifiedEmail(emailResult.value);
    const verifiedAt = mustTimestamp("2026-05-01T10:00:00.000Z");

    const verified = verifyEmail(unverified, verifiedAt);
    expect(verified).toEqual({
      ok: true,
      value: {
        status: "verified",
        email: emailResult.value,
        verifiedAt,
      },
    });

    if (!verified.ok) return;
    expectTypeOf(verified.value).toEqualTypeOf<VerifiedEmail>();

    const secondAttempt = verifyEmail(verified.value, mustTimestamp("2026-05-01T10:05:00.000Z"));
    expect(secondAttempt).toEqual({ ok: false, error: "ALREADY_VERIFIED" });
  });

  it("updates Member profile immutably and transitions Member email state", () => {
    const email = createEmailAddress("alice@example.com");
    const handle = createHandle("alice_01");
    const displayName = createDisplayName("Alice");
    const newDisplayName = createDisplayName("Alice Reyes");
    const birthdate = createBirthdate("1995-05-10", mustPlainDate("2026-05-01"));
    const newBirthdate = createBirthdate("1996-06-15", mustPlainDate("2026-05-01"));
    if (
      !email.ok ||
      !handle.ok ||
      !displayName.ok ||
      !newDisplayName.ok ||
      !birthdate.ok ||
      !newBirthdate.ok
    ) {
      throw new Error("expected valid fixtures");
    }

    const createdAt = mustTimestamp("2026-05-01T09:00:00.000Z");
    const member: Member = {
      id: generateMemberId(),
      emailState: createUnverifiedEmail(email.value),
      handle: handle.value,
      displayName: displayName.value,
      birthdate: birthdate.value,
      timezone: mustTimezone("UTC"),
      createdAt,
      updatedAt: createdAt,
    };

    const updatedAt = mustTimestamp("2026-05-01T09:30:00.000Z");
    const updated = updateMemberProfile(
      member,
      {
        displayName: newDisplayName.value,
        birthdate: newBirthdate.value,
        timezone: mustTimezone("Asia/Manila"),
      },
      updatedAt,
    );

    expect(updated.displayName).toBe("Alice Reyes");
    expect(updated.birthdate).toBe("1996-06-15");
    expect(updated.timezone).toBe("Asia/Manila");
    expect(updated.updatedAt).toBe(updatedAt);
    // Original member remains untouched.
    expect(member.displayName).toBe("Alice");
    expect(member.timezone).toBe("UTC");

    const verifiedAt = mustTimestamp("2026-05-01T10:00:00.000Z");
    const verifiedMember = markMemberEmailVerified(updated, verifiedAt);
    expect(verifiedMember.ok).toBe(true);
    if (verifiedMember.ok) {
      expect(verifiedMember.value.emailState).toEqual({
        status: "verified",
        email: email.value,
        verifiedAt,
      });
      expect(verifiedMember.value.updatedAt).toBe(verifiedAt);
    }
  });
});
