import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { FriendshipId } from "./friendship";
import {
  createBirthdate,
  createDisplayName,
  createMemberId,
  type Birthdate,
  type DisplayName,
  type MemberId,
} from "./member";
import type { MemoryId } from "./memory";
import {
  cancelOccasion,
  createActiveOccasionState,
  createAnnualRecurrence,
  createCancelledOccasionState,
  createDefaultBirthdayOccasion,
  createDefaultBirthdayTitle,
  createLeadDays,
  createOccasion,
  createOccasionId,
  createOccasionMessage,
  createOccasionTitle,
  createOneOffRecurrence,
  createPausedOccasionState,
  createSafeHttpUrl,
  createSelectedFriendsAudience,
  DEFAULT_BIRTHDAY_LEAD_DAYS,
  EMPTY_OCCASION_LINKS,
  generateOccasionId,
  MAX_LEAD_DAYS,
  MAX_OCCASION_MESSAGE_LENGTH,
  MAX_OCCASION_TITLE_LENGTH,
  MAX_SAFE_HTTP_URL_LENGTH,
  MIN_LEAD_DAYS,
  parseOptionalOccasionMessage,
  parseOptionalSafeHttpUrl,
  pauseOccasion,
  resumeOccasion,
  syncDefaultBirthdayDate,
  updateOccasion,
  validateDeleteOccasion,
  type DefaultBirthdayOccasion,
  type LeadDays,
  type OccasionAudience,
  type OccasionId,
  type OccasionMessage,
  type OccasionTitle,
  type OneOffOccasion,
  type SafeHttpUrl,
  type SelectedFriendsAudience,
} from "./occasion";
import {
  createLocalTime,
  createPlainDate,
  createUtcTimestamp,
  type LocalTime,
  type PlainDate,
  type UtcTimestamp,
} from "../shared/time";

function mustMemberId(raw: string): MemberId {
  const result = createMemberId(raw);
  if (!result.ok) {
    throw new Error(`Invalid test MemberId: ${raw}`);
  }
  return result.value;
}

function mustDisplayName(raw: string): DisplayName {
  const result = createDisplayName(raw);
  if (!result.ok) {
    throw new Error(`Invalid test DisplayName: ${raw}`);
  }
  return result.value;
}

function mustPlainDate(raw: string): PlainDate {
  const result = createPlainDate(raw);
  if (!result.ok) {
    throw new Error(`Invalid test PlainDate: ${raw}`);
  }
  return result.value;
}

function mustBirthdate(raw: string): Birthdate {
  const result = createBirthdate(raw, mustPlainDate("2026-05-01"));
  if (!result.ok) {
    throw new Error(`Invalid test Birthdate: ${raw}`);
  }
  return result.value;
}

function mustTimestamp(raw: string): UtcTimestamp {
  const result = createUtcTimestamp(raw);
  if (!result.ok) {
    throw new Error(`Invalid test UtcTimestamp: ${raw}`);
  }
  return result.value;
}

function mustTitle(raw: string): OccasionTitle {
  const result = createOccasionTitle(raw);
  if (!result.ok) {
    throw new Error(`Invalid test OccasionTitle: ${raw}`);
  }
  return result.value;
}

function mustLeadDays(raw: number): LeadDays {
  const result = createLeadDays(raw);
  if (!result.ok) {
    throw new Error(`Invalid test LeadDays: ${String(raw)}`);
  }
  return result.value;
}

function mustLocalTime(raw: string): LocalTime {
  const result = createLocalTime(raw);
  if (!result.ok) {
    throw new Error(`Invalid test LocalTime: ${raw}`);
  }
  return result.value;
}

function mustSafeUrl(raw: string): SafeHttpUrl {
  const result = createSafeHttpUrl(raw);
  if (!result.ok) {
    throw new Error(`Invalid test SafeHttpUrl: ${raw}`);
  }
  return result.value;
}

const ALICE_ID = mustMemberId("11111111-1111-4111-8111-111111111111");
const BOB_ID = mustMemberId("22222222-2222-4222-8222-222222222222");
const CHARLIE_ID = mustMemberId("33333333-3333-4333-8333-333333333333");
const T1 = mustTimestamp("2026-05-01T09:00:00.000Z");
const T2 = mustTimestamp("2026-05-02T10:00:00.000Z");
const T3 = mustTimestamp("2026-05-03T11:00:00.000Z");

describe("OccasionId", () => {
  it("validates and normalizes UUID OccasionIds and keeps them nominally distinct", () => {
    const id = generateOccasionId();
    expect(createOccasionId(id)).toEqual({ ok: true, value: id });
    expect(createOccasionId(id.toUpperCase())).toEqual({ ok: true, value: id });
    expect(createOccasionId("not-a-uuid")).toEqual({ ok: false, error: "INVALID_OCCASION_ID" });

    expectTypeOf<string>().not.toExtend<OccasionId>();
    expectTypeOf<OccasionId>().not.toEqualTypeOf<MemberId>();
    expectTypeOf<OccasionId>().not.toEqualTypeOf<FriendshipId>();
    expectTypeOf<OccasionId>().not.toEqualTypeOf<MemoryId>();
  });
});

describe("OccasionTitle", () => {
  it("enforces 1..100 single-line trimmed characters and rejects control characters", () => {
    expect(createOccasionTitle("  Summer Dinner  ")).toEqual({ ok: true, value: "Summer Dinner" });
    expect(createOccasionTitle("a".repeat(MAX_OCCASION_TITLE_LENGTH))).toEqual({
      ok: true,
      value: "a".repeat(MAX_OCCASION_TITLE_LENGTH),
    });

    expect(createOccasionTitle("")).toEqual({ ok: false, error: "EMPTY" });
    expect(createOccasionTitle("   ")).toEqual({ ok: false, error: "EMPTY" });
    expect(createOccasionTitle("a".repeat(MAX_OCCASION_TITLE_LENGTH + 1))).toEqual({
      ok: false,
      error: "TOO_LONG",
    });
    expect(createOccasionTitle("Line 1\nLine 2")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });
    expect(createOccasionTitle("Tab\tTitle")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });

    expectTypeOf<string>().not.toExtend<OccasionTitle>();
  });

  it("matches exact acceptance/rejection bounds and canonicalization idempotence across arbitrary inputs", async () => {
    const printableChar = fc
      .integer({ min: 0x20, max: 0x7e })
      .map((code) => String.fromCharCode(code));
    const validTitleBody = fc
      .string({ unit: printableChar, minLength: 1, maxLength: MAX_OCCASION_TITLE_LENGTH })
      .filter((s) => s.trim().length > 0);
    const overlongTitle = fc.string({
      unit: fc.constantFrom("a", "b", "c", "1", "2"),
      minLength: MAX_OCCASION_TITLE_LENGTH + 1,
      maxLength: MAX_OCCASION_TITLE_LENGTH + 40,
    });

    await fc.assert(
      fc.property(
        fc.tuple(
          fc.string({ unit: fc.constant(" "), maxLength: 3 }),
          validTitleBody,
          fc.string({ unit: fc.constant(" "), maxLength: 3 }),
        ),
        ([lead, body, trail]) => {
          const result = createOccasionTitle(`${lead}${body}${trail}`);
          expect(result.ok).toBe(true);
          if (result.ok) {
            expect(result.value).toBe(body.trim());
            expect(result.value.length).toBeGreaterThanOrEqual(1);
            expect(result.value.length).toBeLessThanOrEqual(MAX_OCCASION_TITLE_LENGTH);
            expect(createOccasionTitle(result.value)).toEqual(result);
          }
        },
      ),
    );

    await fc.assert(
      fc.property(overlongTitle, (raw) => {
        expect(createOccasionTitle(raw)).toEqual({ ok: false, error: "TOO_LONG" });
      }),
    );

    await fc.assert(
      fc.property(fc.string({ maxLength: 140 }), (raw) => {
        let hasForbiddenControl = false;
        for (let i = 0; i < raw.length; i += 1) {
          const code = raw.charCodeAt(i);
          if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) {
            hasForbiddenControl = true;
            break;
          }
        }
        const trimmed = raw.trim();
        const expectedValid =
          !hasForbiddenControl &&
          trimmed.length >= 1 &&
          trimmed.length <= MAX_OCCASION_TITLE_LENGTH;
        const result = createOccasionTitle(raw);

        expect(result.ok).toBe(expectedValid);
        if (result.ok) {
          expect(result.value).toBe(trimmed);
          expect(createOccasionTitle(result.value)).toEqual(result);
        }
      }),
    );
  });

  it("builds a valid default Birthday title for any valid DisplayName", () => {
    const title = createDefaultBirthdayTitle(mustDisplayName("Alice"));
    expect(title).toBe("Alice's Birthday");
    expect(createOccasionTitle(title)).toEqual({ ok: true, value: title });
  });
});

describe("OccasionMessage and parseOptionalOccasionMessage", () => {
  it("supports up to 1000 multiline characters and normalizes empty optional values to undefined", () => {
    expect(createOccasionMessage("Line 1\r\nLine 2")).toEqual({
      ok: true,
      value: "Line 1\nLine 2",
    });
    expect(createOccasionMessage("m".repeat(MAX_OCCASION_MESSAGE_LENGTH))).toEqual({
      ok: true,
      value: "m".repeat(MAX_OCCASION_MESSAGE_LENGTH),
    });
    expect(createOccasionMessage("m".repeat(MAX_OCCASION_MESSAGE_LENGTH + 1))).toEqual({
      ok: false,
      error: "TOO_LONG",
    });
    expect(parseOptionalOccasionMessage(undefined)).toEqual({ ok: true, value: undefined });
    expect(parseOptionalOccasionMessage(null)).toEqual({ ok: true, value: undefined });
    expect(parseOptionalOccasionMessage("   \n  ")).toEqual({ ok: true, value: undefined });
    expect(parseOptionalOccasionMessage("m".repeat(MAX_OCCASION_MESSAGE_LENGTH + 1))).toEqual({
      ok: false,
      error: "TOO_LONG",
    });

    expectTypeOf<string>().not.toExtend<OccasionMessage>();
  });
});

describe("LeadDays", () => {
  it("accepts integer bounds 0..90 and rejects non-integers and out-of-range values", () => {
    expect(createLeadDays(MIN_LEAD_DAYS)).toEqual({ ok: true, value: 0 });
    expect(createLeadDays(-0)).toEqual({ ok: true, value: 0 });
    expect(createLeadDays(DEFAULT_BIRTHDAY_LEAD_DAYS)).toEqual({ ok: true, value: 7 });
    expect(createLeadDays(MAX_LEAD_DAYS)).toEqual({ ok: true, value: 90 });

    expect(createLeadDays(-1)).toEqual({ ok: false, error: "OUT_OF_RANGE" });
    expect(createLeadDays(91)).toEqual({ ok: false, error: "OUT_OF_RANGE" });
    expect(createLeadDays(7.5)).toEqual({ ok: false, error: "NOT_AN_INTEGER" });
    expect(createLeadDays(Number.NaN)).toEqual({ ok: false, error: "NOT_AN_INTEGER" });
    expect(createLeadDays(Number.POSITIVE_INFINITY)).toEqual({
      ok: false,
      error: "NOT_AN_INTEGER",
    });

    expectTypeOf<number>().not.toExtend<LeadDays>();
  });

  it("enforces exact 0..90 integer acceptance boundary across arbitrary numbers", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -500, max: 500 }),
          fc.double({ min: -500, max: 500, noDefaultInfinity: false }),
        ),
        (candidate) => {
          const result = createLeadDays(candidate);
          const expectedValid =
            Number.isInteger(candidate) && candidate >= MIN_LEAD_DAYS && candidate <= MAX_LEAD_DAYS;

          expect(result.ok).toBe(expectedValid);
          if (result.ok) {
            expect(Object.is(result.value, -0)).toBe(false);
            expect(result.value).toBeGreaterThanOrEqual(MIN_LEAD_DAYS);
            expect(result.value).toBeLessThanOrEqual(MAX_LEAD_DAYS);
          }
        },
      ),
    );
  });
});

describe("SafeHttpUrl", () => {
  it("accepts http and https URLs and rejects javascript:, data:, file:, credentials, and control chars", () => {
    expect(createSafeHttpUrl("  HTTPS://Example.COM/rsvp?id=1  ")).toEqual({
      ok: true,
      value: "https://example.com/rsvp?id=1",
    });
    expect(createSafeHttpUrl("http://localhost:3000/party")).toEqual({
      ok: true,
      value: "http://localhost:3000/party",
    });

    expect(createSafeHttpUrl("")).toEqual({ ok: false, error: "EMPTY" });
    expect(createSafeHttpUrl("   ")).toEqual({ ok: false, error: "EMPTY" });
    expect(createSafeHttpUrl("javascript:alert(1)")).toEqual({
      ok: false,
      error: "UNSUPPORTED_SCHEME",
    });
    expect(createSafeHttpUrl("JAVASCRIPT:alert(1)")).toEqual({
      ok: false,
      error: "UNSUPPORTED_SCHEME",
    });
    expect(createSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toEqual({
      ok: false,
      error: "UNSUPPORTED_SCHEME",
    });
    expect(createSafeHttpUrl("file:///etc/passwd")).toEqual({
      ok: false,
      error: "UNSUPPORTED_SCHEME",
    });
    expect(createSafeHttpUrl("mailto:test@example.com")).toEqual({
      ok: false,
      error: "UNSUPPORTED_SCHEME",
    });
    expect(createSafeHttpUrl("https://user:pass@example.com/path")).toEqual({
      ok: false,
      error: "INVALID_URL",
    });
    expect(createSafeHttpUrl("https://example.com/\nnewline")).toEqual({
      ok: false,
      error: "INVALID_URL",
    });
    expect(
      createSafeHttpUrl(`https://example.com/${"a".repeat(MAX_SAFE_HTTP_URL_LENGTH)}`),
    ).toEqual({
      ok: false,
      error: "TOO_LONG",
    });

    expect(parseOptionalSafeHttpUrl(undefined)).toEqual({ ok: true, value: undefined });
    expect(parseOptionalSafeHttpUrl(null)).toEqual({ ok: true, value: undefined });
    expect(parseOptionalSafeHttpUrl("   ")).toEqual({ ok: true, value: undefined });

    expectTypeOf<string>().not.toExtend<SafeHttpUrl>();
  });

  it("accepts generated http(s) URLs idempotently and rejects all non-http(s) schemes", async () => {
    await fc.assert(
      fc.property(fc.webUrl({ validSchemes: ["http", "https"] }), (candidate) => {
        const result = createSafeHttpUrl(candidate);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.value.length).toBeLessThanOrEqual(MAX_SAFE_HTTP_URL_LENGTH);
          expect(result.value.startsWith("http://") || result.value.startsWith("https://")).toBe(
            true,
          );
          expect(createSafeHttpUrl(result.value)).toEqual(result);
        }
      }),
    );

    const forbiddenSchemes = fc.constantFrom(
      "javascript",
      "data",
      "file",
      "ftp",
      "mailto",
      "vbscript",
      "ws",
      "wss",
    );
    const safeSuffix = fc.string({
      unit: fc.constantFrom("a", "b", "c", "1", "/", ":", ".", "-", "_"),
      minLength: 1,
      maxLength: 30,
    });

    await fc.assert(
      fc.property(fc.tuple(forbiddenSchemes, safeSuffix), ([scheme, rest]) => {
        const result = createSafeHttpUrl(`${scheme}:${rest}`);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(["UNSUPPORTED_SCHEME", "INVALID_URL"]).toContain(result.error);
        }
      }),
    );
  });
});

describe("OccasionAudience", () => {
  it("requires a non-empty list of accepted friends for SelectedFriends and deduplicates IDs", () => {
    const friends = new Set<MemberId>([BOB_ID, CHARLIE_ID]);

    const empty = createSelectedFriendsAudience([], ALICE_ID, friends);
    expect(empty).toEqual({ ok: false, error: "EMPTY_INVITEES" });

    const selfInvited = createSelectedFriendsAudience([ALICE_ID], ALICE_ID, friends);
    expect(selfInvited).toEqual({ ok: false, error: "NON_FRIEND_INVITEE" });

    const strangerId = mustMemberId("44444444-4444-4444-8444-444444444444");
    const withStranger = createSelectedFriendsAudience([BOB_ID, strangerId], ALICE_ID, friends);
    expect(withStranger).toEqual({ ok: false, error: "NON_FRIEND_INVITEE" });

    const valid = createSelectedFriendsAudience([BOB_ID, CHARLIE_ID, BOB_ID], ALICE_ID, friends);
    expect(valid).toEqual({
      ok: true,
      value: {
        kind: "selected_friends",
        inviteeIds: [BOB_ID, CHARLIE_ID],
      },
    });

    expectTypeOf<SelectedFriendsAudience["inviteeIds"]>().toEqualTypeOf<
      readonly [MemberId, ...MemberId[]]
    >();
    expectTypeOf<OccasionAudience>().toBeObject();
  });
});

describe("Default Birthday and Occasion lifecycle state machine", () => {
  it("makes paused one-off and cancelled default birthday unrepresentable at compile time", () => {
    expectTypeOf<OneOffOccasion["lifecycle"]["status"]>().toEqualTypeOf<"active" | "cancelled">();
    expectTypeOf<DefaultBirthdayOccasion["lifecycle"]["status"]>().toEqualTypeOf<
      "active" | "paused"
    >();
  });

  it("creates an Active annual default Birthday with AllFriends and leadDays 7 and syncs birthdate", () => {
    const birthday = createDefaultBirthdayOccasion({
      id: generateOccasionId(),
      hostId: ALICE_ID,
      displayName: mustDisplayName("Alice"),
      birthdate: mustBirthdate("1995-05-10"),
      now: T1,
    });

    expect(birthday.kind).toBe("default_birthday");
    expect(birthday.date).toBe("1995-05-10");
    expect(birthday.audience).toEqual({ kind: "all_friends" });
    expect(birthday.leadDays).toBe(7);
    expect(birthday.lifecycle).toEqual(createActiveOccasionState());

    const synced = syncDefaultBirthdayDate(birthday, mustBirthdate("1996-02-29"), T2);
    expect(synced.kind).toBe("default_birthday");
    expect(synced.date).toBe("1996-02-29");
    expect(synced.updatedAt).toBe(T2);

    expect(validateDeleteOccasion(synced, ALICE_ID, false)).toEqual({
      ok: false,
      error: "DEFAULT_BIRTHDAY_CANNOT_BE_DELETED",
    });
    expect(cancelOccasion(synced, ALICE_ID, T3)).toEqual({
      ok: false,
      error: "DEFAULT_BIRTHDAY_CANNOT_BE_CANCELLED",
    });
  });

  it("allows pausing and resuming annual Occasions (including default Birthday) and rejects pausing one-off", () => {
    const birthday = createDefaultBirthdayOccasion({
      id: generateOccasionId(),
      hostId: ALICE_ID,
      displayName: mustDisplayName("Alice"),
      birthdate: mustBirthdate("1995-05-10"),
      now: T1,
    });

    const paused = pauseOccasion(birthday, ALICE_ID, T2);
    expect(paused.ok).toBe(true);
    if (!paused.ok) {
      return;
    }
    expect(paused.value.lifecycle).toEqual(createPausedOccasionState(T2));
    expect(pauseOccasion(paused.value, ALICE_ID, T3)).toEqual({
      ok: false,
      error: "ALREADY_PAUSED",
    });

    const resumed = resumeOccasion(paused.value, ALICE_ID, T3);
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) {
      return;
    }
    expect(resumed.value.lifecycle).toEqual(createActiveOccasionState());
    expect(resumeOccasion(resumed.value, ALICE_ID, T3)).toEqual({
      ok: false,
      error: "NOT_PAUSED",
    });

    const oneOff = createOccasion({
      id: generateOccasionId(),
      hostId: ALICE_ID,
      title: mustTitle("Housewarming"),
      message: undefined,
      recurrence: createOneOffRecurrence(mustPlainDate("2026-08-20")),
      localTime: mustLocalTime("18:30"),
      leadDays: mustLeadDays(3),
      audience: { kind: "all_friends" },
      links: { ...EMPTY_OCCASION_LINKS, websiteUrl: mustSafeUrl("https://example.com") },
      now: T1,
    });

    expect(pauseOccasion(oneOff, ALICE_ID, T2)).toEqual({
      ok: false,
      error: "ONLY_ANNUAL_CAN_BE_PAUSED",
    });
  });

  it("enforces delete vs cancel rules based on default Birthday and sent reminder history", () => {
    const custom = createOccasion({
      id: generateOccasionId(),
      hostId: ALICE_ID,
      title: mustTitle("Book Club"),
      message: undefined,
      recurrence: createAnnualRecurrence(mustPlainDate("2026-09-01")),
      localTime: undefined,
      leadDays: mustLeadDays(7),
      audience: { kind: "all_friends" },
      links: EMPTY_OCCASION_LINKS,
      now: T1,
    });

    expect(validateDeleteOccasion(custom, BOB_ID, false)).toEqual({
      ok: false,
      error: "NOT_HOST",
    });
    expect(validateDeleteOccasion(custom, ALICE_ID, false)).toEqual({
      ok: true,
      value: custom.id,
    });
    expect(validateDeleteOccasion(custom, ALICE_ID, true)).toEqual({
      ok: false,
      error: "OCCASION_HAS_SENT_REMINDERS",
    });

    const cancelled = cancelOccasion(custom, ALICE_ID, T2);
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) {
      return;
    }
    expect(cancelled.value.lifecycle).toEqual(createCancelledOccasionState(T2));
    expect(cancelOccasion(cancelled.value, ALICE_ID, T3)).toEqual({
      ok: false,
      error: "ALREADY_CANCELLED",
    });
    expect(pauseOccasion(cancelled.value, ALICE_ID, T3)).toEqual({
      ok: false,
      error: "OCCASION_CANCELLED",
    });
    expect(resumeOccasion(cancelled.value, ALICE_ID, T3)).toEqual({
      ok: false,
      error: "OCCASION_CANCELLED",
    });
    expect(updateOccasion(cancelled.value, ALICE_ID, { title: mustTitle("Updated") }, T3)).toEqual({
      ok: false,
      error: "OCCASION_CANCELLED",
    });
  });

  it("protects default Birthday recurrence and date invariants during updates", () => {
    const birthday = createDefaultBirthdayOccasion({
      id: generateOccasionId(),
      hostId: ALICE_ID,
      displayName: mustDisplayName("Alice"),
      birthdate: mustBirthdate("1995-05-10"),
      now: T1,
    });

    expect(
      updateOccasion(
        birthday,
        ALICE_ID,
        { recurrence: createOneOffRecurrence(mustPlainDate("2026-05-10")) },
        T2,
      ),
    ).toEqual({ ok: false, error: "DEFAULT_BIRTHDAY_MUST_BE_ANNUAL" });

    expect(
      updateOccasion(
        birthday,
        ALICE_ID,
        { recurrence: createAnnualRecurrence(mustPlainDate("1995-06-15")) },
        T2,
      ),
    ).toEqual({ ok: false, error: "DEFAULT_BIRTHDAY_DATE_MANAGED_BY_PROFILE" });

    const edited = updateOccasion(
      birthday,
      ALICE_ID,
      {
        title: mustTitle("Alice's Birthday Dinner"),
        leadDays: mustLeadDays(14),
      },
      T2,
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) {
      return;
    }
    expect(edited.value.title).toBe("Alice's Birthday Dinner");
    expect(edited.value.leadDays).toBe(14);
    expect(edited.value.kind).toBe("default_birthday");
    expect(edited.value.date).toBe("1995-05-10");
  });
});
