import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createDisplayName,
  createHandle,
  createMemberId,
  type DisplayName,
  type Handle,
  type MemberId,
} from "./member";
import {
  createActiveOccasionState,
  createCancelledOccasionState,
  createPausedOccasionState,
  createOccasionId,
  type OccasionId,
} from "./occasion";
import { createOccurrenceYear, type OccurrenceYear } from "./occasion-reminder";
import {
  buildRsvpBreakdown,
  createRsvpId,
  evaluateRsvpWindow,
  generateRsvpId,
  isOccurrenceUpcomingForAudience,
  parseRsvpResponse,
  resolveDefaultBreakdownYear,
  resolveOccurrenceDateForYear,
  type RsvpBreakdownMember,
  type RsvpId,
  type RsvpResponse,
  type RsvpTargetOccasion,
} from "./rsvp";
import {
  createIanaTimezone,
  createPlainDate,
  createUtcTimestamp,
  toPlainDateInTimezone,
  type IanaTimezone,
  type PlainDate,
  type UtcTimestamp,
} from "../shared/time";

function mustMemberId(raw: string): MemberId {
  const parsed = createMemberId(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test MemberId: ${raw}`);
  }
  return parsed.value;
}

function mustOccasionId(raw: string): OccasionId {
  const parsed = createOccasionId(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test OccasionId: ${raw}`);
  }
  return parsed.value;
}

function mustPlainDate(raw: string): PlainDate {
  const parsed = createPlainDate(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test PlainDate: ${raw}`);
  }
  return parsed.value;
}

function mustTimezone(raw: string): IanaTimezone {
  const parsed = createIanaTimezone(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test IanaTimezone: ${raw}`);
  }
  return parsed.value;
}

function mustTimestamp(raw: string): UtcTimestamp {
  const parsed = createUtcTimestamp(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test UtcTimestamp: ${raw}`);
  }
  return parsed.value;
}

function mustYear(year: number): OccurrenceYear {
  const parsed = createOccurrenceYear(year);
  if (!parsed.ok) {
    throw new Error(`Invalid test OccurrenceYear: ${String(year)}`);
  }
  return parsed.value;
}

function mustHandle(raw: string): Handle {
  const parsed = createHandle(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test Handle: ${raw}`);
  }
  return parsed.value;
}

function mustDisplayName(raw: string): DisplayName {
  const parsed = createDisplayName(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test DisplayName: ${raw}`);
  }
  return parsed.value;
}

const OCCASION_ID = mustOccasionId("11111111-1111-4111-8111-111111111111");
const MANILA = mustTimezone("Asia/Manila");
const NEW_YORK = mustTimezone("America/New_York");

describe("Rsvp domain primitives", () => {
  it("validates and generates branded RsvpIds nominally distinct from OccasionId and MemberId", () => {
    const generated = generateRsvpId();
    const parsed = createRsvpId(generated.toUpperCase());

    expect(parsed).toEqual({ ok: true, value: generated });
    expect(createRsvpId("not-a-uuid")).toEqual({ ok: false, error: "INVALID_RSVP_ID" });

    expectTypeOf<RsvpId>().not.toEqualTypeOf<OccasionId>();
    expectTypeOf<RsvpId>().not.toEqualTypeOf<MemberId>();
    expectTypeOf<RsvpId>().not.toEqualTypeOf<string>();
  });

  it("parses valid RsvpResponse values and rejects invalid inputs", () => {
    expect(parseRsvpResponse("going")).toEqual({ ok: true, value: "going" });
    expect(parseRsvpResponse("not_going")).toEqual({ ok: true, value: "not_going" });
    expect(parseRsvpResponse("  going  ")).toEqual({ ok: false, error: "INVALID_RSVP_RESPONSE" });
    expect(parseRsvpResponse("GOING")).toEqual({ ok: false, error: "INVALID_RSVP_RESPONSE" });
    expect(parseRsvpResponse("maybe")).toEqual({ ok: false, error: "INVALID_RSVP_RESPONSE" });
    expect(parseRsvpResponse("")).toEqual({ ok: false, error: "INVALID_RSVP_RESPONSE" });
  });
});

describe("resolveOccurrenceDateForYear", () => {
  it("matches only the exact year for one-off Occasions", () => {
    const oneOff: RsvpTargetOccasion = {
      kind: "one_off",
      date: mustPlainDate("2026-06-15"),
      lifecycle: createActiveOccasionState(),
    };

    expect(resolveOccurrenceDateForYear(oneOff, mustYear(2026))).toEqual({
      ok: true,
      value: mustPlainDate("2026-06-15"),
    });
    expect(resolveOccurrenceDateForYear(oneOff, mustYear(2025))).toEqual({
      ok: false,
      error: "INVALID_OCCURRENCE_YEAR",
    });
    expect(resolveOccurrenceDateForYear(oneOff, mustYear(2027))).toEqual({
      ok: false,
      error: "INVALID_OCCURRENCE_YEAR",
    });
  });

  it("resolves annual and default Birthday occurrences including Feb 29 leap-year observation", () => {
    const leapBirthday: RsvpTargetOccasion = {
      kind: "default_birthday",
      date: mustPlainDate("1996-02-29"),
      lifecycle: createActiveOccasionState(),
    };

    expect(resolveOccurrenceDateForYear(leapBirthday, mustYear(2027))).toEqual({
      ok: true,
      value: mustPlainDate("2027-02-28"),
    });
    expect(resolveOccurrenceDateForYear(leapBirthday, mustYear(2028))).toEqual({
      ok: true,
      value: mustPlainDate("2028-02-29"),
    });
    expect(resolveOccurrenceDateForYear(leapBirthday, mustYear(1995))).toEqual({
      ok: false,
      error: "INVALID_OCCURRENCE_YEAR",
    });
  });

  it("satisfies anchor-year lower bound and observed-year invariants across arbitrary annual dates", async () => {
    const anchorDateArb = fc
      .record({
        year: fc.integer({ min: 1950, max: 2050 }),
        month: fc.integer({ min: 1, max: 12 }),
        day: fc.integer({ min: 1, max: 28 }),
      })
      .map(({ year, month, day }) =>
        mustPlainDate(
          `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
        ),
      );

    await fc.assert(
      fc.property(anchorDateArb, fc.integer({ min: 1900, max: 2100 }), (anchorDate, rawYear) => {
        const anchorYear = Number(anchorDate.slice(0, 4));
        const occasion: RsvpTargetOccasion = {
          kind: "annual",
          date: anchorDate,
          lifecycle: createActiveOccasionState(),
        };
        const result = resolveOccurrenceDateForYear(occasion, mustYear(rawYear));

        if (rawYear < anchorYear) {
          expect(result).toEqual({ ok: false, error: "INVALID_OCCURRENCE_YEAR" });
        } else {
          expect(result.ok).toBe(true);
          if (result.ok) {
            expect(Number(result.value.slice(0, 4))).toBe(rawYear);
          }
        }
      }),
    );
  });
});

describe("resolveDefaultBreakdownYear", () => {
  it("always returns the Occasion date year for one-off Occasions even after the date passes", () => {
    const oneOff: RsvpTargetOccasion = {
      kind: "one_off",
      date: mustPlainDate("2026-05-10"),
      lifecycle: createActiveOccasionState(),
    };

    expect(
      resolveDefaultBreakdownYear(oneOff, MANILA, mustTimestamp("2027-01-01T00:00:00.000Z")),
    ).toEqual({ ok: true, value: mustYear(2026) });
  });

  it("returns the current or next upcoming year in the host timezone for annual Occasions and stays total at year 9999", () => {
    const annual: RsvpTargetOccasion = {
      kind: "annual",
      date: mustPlainDate("2020-05-10"),
      lifecycle: createActiveOccasionState(),
    };

    // 2026-05-10 23:59 in Manila is still 2026-05-10
    expect(
      resolveDefaultBreakdownYear(annual, MANILA, mustTimestamp("2026-05-10T15:59:59.000Z")),
    ).toEqual({ ok: true, value: mustYear(2026) });

    // 2026-05-11 00:00 in Manila rolls over to 2027
    expect(
      resolveDefaultBreakdownYear(annual, MANILA, mustTimestamp("2026-05-10T16:00:00.000Z")),
    ).toEqual({ ok: true, value: mustYear(2027) });

    // Year 9999 rollover returns an error Result instead of throwing
    expect(
      resolveDefaultBreakdownYear(annual, MANILA, mustTimestamp("9999-12-31T12:00:00.000Z")),
    ).toEqual({ ok: false, error: "OCCURRENCE_YEAR_OUT_OF_RANGE" });
  });

  it("evaluates whether an occurrence uses the current audience or historical participants", () => {
    const active = { lifecycle: createActiveOccasionState() };
    const cancelled = {
      lifecycle: createCancelledOccasionState(mustTimestamp("2026-05-01T00:00:00.000Z")),
    };

    expect(
      isOccurrenceUpcomingForAudience(
        active,
        mustPlainDate("2026-05-20"),
        MANILA,
        mustTimestamp("2026-05-20T15:59:59.000Z"),
      ),
    ).toBe(true);
    expect(
      isOccurrenceUpcomingForAudience(
        active,
        mustPlainDate("2026-05-20"),
        MANILA,
        mustTimestamp("2026-05-20T16:00:00.000Z"),
      ),
    ).toBe(false);
    expect(
      isOccurrenceUpcomingForAudience(
        cancelled,
        mustPlainDate("2026-05-20"),
        MANILA,
        mustTimestamp("2026-05-10T00:00:00.000Z"),
      ),
    ).toBe(false);
  });
});

describe("evaluateRsvpWindow", () => {
  const activeOneOff: RsvpTargetOccasion = {
    kind: "one_off",
    date: mustPlainDate("2026-05-20"),
    lifecycle: createActiveOccasionState(),
  };

  it("keeps RSVP open through the final second of the Occasion date in the host timezone and expires at local midnight", () => {
    // 2026-05-20 23:59:59 Asia/Manila (UTC+8) = 2026-05-20T15:59:59.000Z
    expect(
      evaluateRsvpWindow({
        occasion: activeOneOff,
        occurrenceYear: mustYear(2026),
        hostTimezone: MANILA,
        now: mustTimestamp("2026-05-20T15:59:59.000Z"),
        isInvited: true,
      }),
    ).toEqual({
      kind: "open",
      occurrenceDate: mustPlainDate("2026-05-20"),
    });

    // 2026-05-21 00:00:00 Asia/Manila (UTC+8) = 2026-05-20T16:00:00.000Z
    expect(
      evaluateRsvpWindow({
        occasion: activeOneOff,
        occurrenceYear: mustYear(2026),
        hostTimezone: MANILA,
        now: mustTimestamp("2026-05-20T16:00:00.000Z"),
        isInvited: true,
      }),
    ).toEqual({
      kind: "expired",
      occurrenceDate: mustPlainDate("2026-05-20"),
    });
  });

  it("rejects unfriended or non-invited recipients even if the Occasion is cancelled or expired", () => {
    const cancelled: RsvpTargetOccasion = {
      kind: "one_off",
      date: mustPlainDate("2026-05-20"),
      lifecycle: createCancelledOccasionState(mustTimestamp("2026-05-10T00:00:00.000Z")),
    };

    expect(
      evaluateRsvpWindow({
        occasion: cancelled,
        occurrenceYear: mustYear(2026),
        hostTimezone: NEW_YORK,
        now: mustTimestamp("2026-05-15T00:00:00.000Z"),
        isInvited: false,
      }),
    ).toEqual({ kind: "not_invited" });
  });

  it("returns cancelled for invited recipients when the Occasion is Cancelled", () => {
    const cancelled: RsvpTargetOccasion = {
      kind: "one_off",
      date: mustPlainDate("2026-05-20"),
      lifecycle: createCancelledOccasionState(mustTimestamp("2026-05-10T00:00:00.000Z")),
    };

    expect(
      evaluateRsvpWindow({
        occasion: cancelled,
        occurrenceYear: mustYear(2026),
        hostTimezone: NEW_YORK,
        now: mustTimestamp("2026-05-15T00:00:00.000Z"),
        isInvited: true,
      }),
    ).toEqual({
      kind: "cancelled",
      occurrenceDate: mustPlainDate("2026-05-20"),
    });
  });

  it("keeps RSVP open for an already-dispatched occurrence even if an annual Occasion is Paused", () => {
    const pausedAnnual: RsvpTargetOccasion = {
      kind: "annual",
      date: mustPlainDate("2020-05-20"),
      lifecycle: createPausedOccasionState(mustTimestamp("2026-05-15T00:00:00.000Z")),
    };

    expect(
      evaluateRsvpWindow({
        occasion: pausedAnnual,
        occurrenceYear: mustYear(2026),
        hostTimezone: NEW_YORK,
        now: mustTimestamp("2026-05-18T12:00:00.000Z"),
        isInvited: true,
      }),
    ).toEqual({
      kind: "open",
      occurrenceDate: mustPlainDate("2026-05-20"),
    });
  });

  it("returns invalid_occurrence when occurrenceYear does not match the Occasion", () => {
    expect(
      evaluateRsvpWindow({
        occasion: activeOneOff,
        occurrenceYear: mustYear(2027),
        hostTimezone: MANILA,
        now: mustTimestamp("2026-05-15T00:00:00.000Z"),
        isInvited: true,
      }),
    ).toEqual({ kind: "invalid_occurrence" });
  });

  it("never grants open access when uninvited, cancelled, or past the Occasion date", async () => {
    const statusArb = fc.constantFrom("active" as const, "paused" as const, "cancelled" as const);
    const epochArb = fc.integer({
      min: Date.UTC(2025, 0, 1),
      max: Date.UTC(2027, 11, 31),
    });

    await fc.assert(
      fc.property(statusArb, fc.boolean(), epochArb, (status, isInvited, epochMs) => {
        const now = mustTimestamp(new Date(epochMs).toISOString());
        const lifecycle =
          status === "active"
            ? createActiveOccasionState()
            : status === "paused"
              ? createPausedOccasionState(mustTimestamp("2026-01-01T00:00:00.000Z"))
              : createCancelledOccasionState(mustTimestamp("2026-01-01T00:00:00.000Z"));
        const occasion: RsvpTargetOccasion = {
          kind: "annual",
          date: mustPlainDate("2020-06-15"),
          lifecycle,
        };

        const outcome = evaluateRsvpWindow({
          occasion,
          occurrenceYear: mustYear(2026),
          hostTimezone: MANILA,
          now,
          isInvited,
        });

        const today = toPlainDateInTimezone(now, MANILA);
        if (!isInvited) {
          expect(outcome.kind).toBe("not_invited");
        } else if (status === "cancelled") {
          expect(outcome.kind).toBe("cancelled");
        } else if (today > mustPlainDate("2026-06-15")) {
          expect(outcome.kind).toBe("expired");
        } else {
          expect(outcome.kind).toBe("open");
        }
      }),
    );
  });
});

describe("buildRsvpBreakdown", () => {
  const bob: RsvpBreakdownMember = {
    id: mustMemberId("22222222-2222-4222-8222-222222222222"),
    handle: mustHandle("bob"),
    displayName: mustDisplayName("Bob"),
  };
  const carol: RsvpBreakdownMember = {
    id: mustMemberId("33333333-3333-4333-8333-333333333333"),
    handle: mustHandle("carol"),
    displayName: mustDisplayName("Carol"),
  };
  const dave: RsvpBreakdownMember = {
    id: mustMemberId("44444444-4444-4444-8444-444444444444"),
    handle: mustHandle("dave"),
    displayName: mustDisplayName("Dave"),
  };
  const outsiderId = mustMemberId("55555555-5555-4555-8555-555555555555");

  it("partitions participants into going, notGoing, and pending with deterministic ordering and ignores non-participants", () => {
    const breakdown = buildRsvpBreakdown({
      occasionId: OCCASION_ID,
      occurrenceYear: mustYear(2026),
      occurrenceDate: mustPlainDate("2026-05-20"),
      participants: [dave, bob, carol],
      responses: [
        {
          memberId: bob.id,
          response: "going",
          respondedAt: mustTimestamp("2026-05-14T10:00:00.000Z"),
        },
        {
          memberId: carol.id,
          response: "not_going",
          respondedAt: mustTimestamp("2026-05-13T10:00:00.000Z"),
        },
        {
          memberId: outsiderId,
          response: "going",
          respondedAt: mustTimestamp("2026-05-12T10:00:00.000Z"),
        },
      ],
    });

    expect(breakdown).toEqual({
      occasionId: OCCASION_ID,
      occurrenceYear: mustYear(2026),
      occurrenceDate: mustPlainDate("2026-05-20"),
      counts: {
        going: 1,
        notGoing: 1,
        pending: 1,
        total: 3,
      },
      going: [{ member: bob, respondedAt: mustTimestamp("2026-05-14T10:00:00.000Z") }],
      notGoing: [{ member: carol, respondedAt: mustTimestamp("2026-05-13T10:00:00.000Z") }],
      pending: [{ member: dave }],
    });
  });

  it("preserves exact partition invariants across arbitrary participant and response sets", async () => {
    const responseChoiceArb = fc.constantFrom<RsvpResponse | undefined>(
      "going",
      "not_going",
      undefined,
    );

    await fc.assert(
      fc.property(fc.array(responseChoiceArb, { minLength: 0, maxLength: 15 }), (choices) => {
        const participants: RsvpBreakdownMember[] = choices.map((_, index) => {
          const hex = String(index + 1).padStart(12, "0");
          return {
            id: mustMemberId(`00000000-0000-4000-8000-${hex}`),
            handle: mustHandle(`friend_${String(index)}`),
            displayName: mustDisplayName(`Friend ${String(index)}`),
          };
        });

        const responses = participants.flatMap((participant, index) => {
          const choice = choices[index];
          if (choice === undefined) {
            return [];
          }
          return [
            {
              memberId: participant.id,
              response: choice,
              respondedAt: mustTimestamp(`2026-05-14T10:${String(index).padStart(2, "0")}:00.000Z`),
            },
          ];
        });

        const breakdown = buildRsvpBreakdown({
          occasionId: OCCASION_ID,
          occurrenceYear: mustYear(2026),
          occurrenceDate: mustPlainDate("2026-05-20"),
          participants,
          responses,
        });

        expect(breakdown.counts.going).toBe(breakdown.going.length);
        expect(breakdown.counts.notGoing).toBe(breakdown.notGoing.length);
        expect(breakdown.counts.pending).toBe(breakdown.pending.length);
        expect(breakdown.counts.going + breakdown.counts.notGoing + breakdown.counts.pending).toBe(
          breakdown.counts.total,
        );
        expect(breakdown.counts.total).toBe(participants.length);

        const seenIds = new Set([
          ...breakdown.going.map((entry) => entry.member.id),
          ...breakdown.notGoing.map((entry) => entry.member.id),
          ...breakdown.pending.map((entry) => entry.member.id),
        ]);
        expect(seenIds.size).toBe(participants.length);
      }),
    );
  });
});
