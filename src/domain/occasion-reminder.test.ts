import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createActiveOccasionState,
  createCancelledOccasionState,
  createLeadDays,
  createPausedOccasionState,
  type LeadDays,
} from "./occasion";
import {
  createOccurrenceYear,
  evaluateOccasionReminderSchedule,
  observeAnnualDateInYear,
  resolveReminderDispatchInstant,
  subtractCalendarDays,
  type OccurrenceYear,
  type SchedulableOccasion,
} from "./occasion-reminder";
import {
  createIanaTimezone,
  createPlainDate,
  createUtcTimestamp,
  toEpochMs,
  toPlainDateInTimezone,
  utcTimestampFromEpochMs,
  type IanaTimezone,
  type PlainDate,
  type UtcTimestamp,
} from "../shared/time";

function mustPlainDate(raw: string): PlainDate {
  const parsed = createPlainDate(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test PlainDate: ${raw}`);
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

function mustTimezone(raw: string): IanaTimezone {
  const parsed = createIanaTimezone(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test timezone: ${raw}`);
  }
  return parsed.value;
}

function mustLeadDays(days: number): LeadDays {
  const parsed = createLeadDays(days);
  if (!parsed.ok) {
    throw new Error(`Invalid test leadDays: ${String(days)}`);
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

function formatZonedWallClock(timestamp: UtcTimestamp, timezone: IanaTimezone): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(toEpochMs(timestamp)));

  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const found = parts.find((entry) => entry.type === type)?.value;
    if (found === undefined) {
      throw new Error(`Missing Intl part ${type}`);
    }
    return found;
  };

  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}`;
}

function plainDateToUtcDayNumber(date: PlainDate): number {
  const [rawYear, rawMonth, rawDay] = date.split("-");
  const utcDate = new Date(0);
  utcDate.setUTCFullYear(Number(rawYear), Number(rawMonth) - 1, Number(rawDay));
  utcDate.setUTCHours(0, 0, 0, 0);
  return Math.floor(utcDate.getTime() / 86_400_000);
}

const PROPERTY_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "America/St_Johns",
  "Europe/London",
  "Asia/Manila",
  "Asia/Colombo",
  "Australia/Lord_Howe",
  "Pacific/Auckland",
  "Pacific/Chatham",
].map(mustTimezone);

const validPlainDateArb = (minYear: number, maxYear: number) =>
  fc
    .record({
      year: fc.integer({ min: minYear, max: maxYear }),
      month: fc.integer({ min: 1, max: 12 }),
      day: fc.integer({ min: 1, max: 31 }),
    })
    .map(({ year, month, day }) => {
      const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      return createPlainDate(iso);
    })
    .filter((result): result is { readonly ok: true; readonly value: PlainDate } => result.ok)
    .map((result) => result.value);

describe("createOccurrenceYear", () => {
  it("accepts integer years in 1..9999 and rejects non-integers or out-of-range values", () => {
    expect(createOccurrenceYear(1)).toEqual({ ok: true, value: 1 });
    expect(createOccurrenceYear(2026)).toEqual({ ok: true, value: 2026 });
    expect(createOccurrenceYear(9999)).toEqual({ ok: true, value: 9999 });

    expect(createOccurrenceYear(0)).toEqual({ ok: false, error: "OUT_OF_RANGE" });
    expect(createOccurrenceYear(-2026)).toEqual({ ok: false, error: "OUT_OF_RANGE" });
    expect(createOccurrenceYear(10000)).toEqual({ ok: false, error: "OUT_OF_RANGE" });
    expect(createOccurrenceYear(2026.5)).toEqual({ ok: false, error: "NOT_AN_INTEGER" });
    expect(createOccurrenceYear(Number.NaN)).toEqual({ ok: false, error: "NOT_AN_INTEGER" });

    expectTypeOf<OccurrenceYear>().not.toEqualTypeOf<number>();
  });
});

describe("observeAnnualDateInYear", () => {
  it("observes Feb 29 on Feb 29 in leap years and on Feb 28 in non-leap years", () => {
    const leapBirthday = mustPlainDate("1996-02-29");
    expect(observeAnnualDateInYear(leapBirthday, mustYear(2024))).toBe("2024-02-29");
    expect(observeAnnualDateInYear(leapBirthday, mustYear(2025))).toBe("2025-02-28");
    expect(observeAnnualDateInYear(leapBirthday, mustYear(2026))).toBe("2026-02-28");
    expect(observeAnnualDateInYear(leapBirthday, mustYear(2028))).toBe("2028-02-29");
    expect(observeAnnualDateInYear(leapBirthday, mustYear(2000))).toBe("2000-02-29");
    expect(observeAnnualDateInYear(leapBirthday, mustYear(2100))).toBe("2100-02-28");
  });

  it("preserves month and day for non-Feb-29 dates", () => {
    expect(observeAnnualDateInYear(mustPlainDate("1995-07-14"), mustYear(2026))).toBe("2026-07-14");
  });
});

describe("subtractCalendarDays", () => {
  it("subtracts lead days across month, leap-day, and year boundaries", () => {
    expect(subtractCalendarDays(mustPlainDate("2026-06-15"), mustLeadDays(0))).toEqual({
      ok: true,
      value: "2026-06-15",
    });
    expect(subtractCalendarDays(mustPlainDate("2026-01-05"), mustLeadDays(7))).toEqual({
      ok: true,
      value: "2025-12-29",
    });
    expect(subtractCalendarDays(mustPlainDate("2024-03-01"), mustLeadDays(1))).toEqual({
      ok: true,
      value: "2024-02-29",
    });
    expect(subtractCalendarDays(mustPlainDate("2026-03-01"), mustLeadDays(1))).toEqual({
      ok: true,
      value: "2026-02-28",
    });
    expect(subtractCalendarDays(mustPlainDate("2026-03-01"), mustLeadDays(90))).toEqual({
      ok: true,
      value: "2025-12-01",
    });
    expect(subtractCalendarDays(mustPlainDate("0001-01-10"), mustLeadDays(30))).toEqual({
      ok: false,
      error: "DATE_OUT_OF_RANGE",
    });
  });
});

describe("resolveReminderDispatchInstant", () => {
  it("computes exact UTC instants for 9:00 AM across fixed, fractional, and DST-transition days", () => {
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-06-15"), mustTimezone("UTC")),
    ).toEqual({ ok: true, value: "2026-06-15T09:00:00.000Z" });
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-06-15"), mustTimezone("Asia/Manila")),
    ).toEqual({ ok: true, value: "2026-06-15T01:00:00.000Z" });
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-01-15"), mustTimezone("America/New_York")),
    ).toEqual({ ok: true, value: "2026-01-15T14:00:00.000Z" });
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-07-15"), mustTimezone("America/New_York")),
    ).toEqual({ ok: true, value: "2026-07-15T13:00:00.000Z" });

    // US DST spring-forward (2026-03-08 02:00 EST -> 03:00 EDT): 09:00 is EDT (UTC-4)
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-03-08"), mustTimezone("America/New_York")),
    ).toEqual({ ok: true, value: "2026-03-08T13:00:00.000Z" });

    // US DST fall-back (2026-11-01 02:00 EDT -> 01:00 EST): 09:00 is EST (UTC-5)
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-11-01"), mustTimezone("America/New_York")),
    ).toEqual({ ok: true, value: "2026-11-01T14:00:00.000Z" });

    // Southern hemisphere DST transitions (Pacific/Auckland)
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-09-27"), mustTimezone("Pacific/Auckland")),
    ).toEqual({ ok: true, value: "2026-09-26T20:00:00.000Z" });
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-04-05"), mustTimezone("Pacific/Auckland")),
    ).toEqual({ ok: true, value: "2026-04-04T21:00:00.000Z" });

    // Fractional offsets
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-06-15"), mustTimezone("Asia/Colombo")),
    ).toEqual({ ok: true, value: "2026-06-15T03:30:00.000Z" });
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-06-15"), mustTimezone("Pacific/Chatham")),
    ).toEqual({ ok: true, value: "2026-06-14T20:15:00.000Z" });
    expect(
      resolveReminderDispatchInstant(mustPlainDate("2026-01-15"), mustTimezone("Pacific/Chatham")),
    ).toEqual({ ok: true, value: "2026-01-14T19:15:00.000Z" });
  });

  it("handles year 0001-01-01 without confusing 1 BC negative probes with 1 AD", () => {
    expect(
      resolveReminderDispatchInstant(mustPlainDate("0001-01-01"), mustTimezone("UTC")),
    ).toEqual({
      ok: true,
      value: "0001-01-01T09:00:00.000Z",
    });
  });

  it("resolves skipped calendar days (e.g. Pacific/Apia 2011-12-30) deterministically to the first valid instant after the gap", () => {
    const resolved = resolveReminderDispatchInstant(
      mustPlainDate("2011-12-30"),
      mustTimezone("Pacific/Apia"),
    );
    expect(resolved).toEqual({
      ok: true,
      value: "2011-12-30T10:00:00.000Z",
    });
    if (resolved.ok) {
      expect(formatZonedWallClock(resolved.value, mustTimezone("Pacific/Apia"))).toBe(
        "2011-12-31T00:00:00",
      );
    }
  });
});

describe("evaluateOccasionReminderSchedule", () => {
  it("returns inactive for Paused and Cancelled Occasions", () => {
    const paused: SchedulableOccasion = {
      kind: "annual",
      date: mustPlainDate("2026-06-15"),
      leadDays: mustLeadDays(7),
      lifecycle: createPausedOccasionState(mustTimestamp("2026-06-01T00:00:00.000Z")),
    };
    const cancelled: SchedulableOccasion = {
      kind: "one_off",
      date: mustPlainDate("2026-06-15"),
      leadDays: mustLeadDays(7),
      lifecycle: createCancelledOccasionState(mustTimestamp("2026-06-01T00:00:00.000Z")),
    };

    expect(
      evaluateOccasionReminderSchedule(
        paused,
        mustTimezone("Asia/Manila"),
        mustTimestamp("2026-06-10T05:00:00.000Z"),
      ),
    ).toEqual({ kind: "inactive" });

    expect(
      evaluateOccasionReminderSchedule(
        cancelled,
        mustTimezone("Asia/Manila"),
        mustTimestamp("2026-06-10T05:00:00.000Z"),
      ),
    ).toEqual({ kind: "inactive" });
  });

  it("evaluates one-off Occasions before, at, inside the lead window, on occurrence day, and after passing", () => {
    const occasion: SchedulableOccasion = {
      kind: "one_off",
      date: mustPlainDate("2026-06-15"),
      leadDays: mustLeadDays(7),
      lifecycle: createActiveOccasionState(),
    };
    const tz = mustTimezone("America/New_York"); // EDT = UTC-4, 09:00 on 2026-06-08 = 13:00Z

    // 1ms before 9:00 AM EDT on 2026-06-08 -> scheduled
    expect(
      evaluateOccasionReminderSchedule(occasion, tz, mustTimestamp("2026-06-08T12:59:59.999Z")),
    ).toEqual({
      kind: "scheduled",
      occurrence: {
        occurrenceYear: 2026,
        occurrenceDate: "2026-06-15",
        dispatchDate: "2026-06-08",
        scheduledFor: "2026-06-08T13:00:00.000Z",
      },
    });

    // Exact 9:00 AM EDT -> due
    expect(
      evaluateOccasionReminderSchedule(occasion, tz, mustTimestamp("2026-06-08T13:00:00.000Z")),
    ).toEqual({
      kind: "due",
      occurrence: {
        occurrenceYear: 2026,
        occurrenceDate: "2026-06-15",
        dispatchDate: "2026-06-08",
        scheduledFor: "2026-06-08T13:00:00.000Z",
      },
    });

    // Created inside lead window (e.g. 2 days before occurrence) -> immediately due
    expect(
      evaluateOccasionReminderSchedule(occasion, tz, mustTimestamp("2026-06-13T18:30:00.000Z")),
    ).toEqual({
      kind: "due",
      occurrence: {
        occurrenceYear: 2026,
        occurrenceDate: "2026-06-15",
        dispatchDate: "2026-06-08",
        scheduledFor: "2026-06-08T13:00:00.000Z",
      },
    });

    // Late evening on occurrence day in EDT (2026-06-15 23:59 EDT = 2026-06-16T03:59Z) -> still due
    expect(
      evaluateOccasionReminderSchedule(occasion, tz, mustTimestamp("2026-06-16T03:59:59.000Z")),
    ).toEqual({
      kind: "due",
      occurrence: {
        occurrenceYear: 2026,
        occurrenceDate: "2026-06-15",
        dispatchDate: "2026-06-08",
        scheduledFor: "2026-06-08T13:00:00.000Z",
      },
    });

    // Midnight after occurrence day in EDT (2026-06-16 00:00 EDT = 2026-06-16T04:00Z) -> past
    expect(
      evaluateOccasionReminderSchedule(occasion, tz, mustTimestamp("2026-06-16T04:00:00.000Z")),
    ).toEqual({ kind: "past" });
  });

  it("handles Feb 29 annual birthdays in non-leap vs leap years and cross-year lead windows", () => {
    const leapBirthday: SchedulableOccasion = {
      kind: "default_birthday",
      date: mustPlainDate("1996-02-29"),
      leadDays: mustLeadDays(7),
      lifecycle: createActiveOccasionState(),
    };
    const tz = mustTimezone("UTC");

    // Non-leap year 2026: observed Feb 28, dispatch Feb 21 09:00 UTC
    expect(
      evaluateOccasionReminderSchedule(leapBirthday, tz, mustTimestamp("2026-02-21T09:00:00.000Z")),
    ).toEqual({
      kind: "due",
      occurrence: {
        occurrenceYear: 2026,
        occurrenceDate: "2026-02-28",
        dispatchDate: "2026-02-21",
        scheduledFor: "2026-02-21T09:00:00.000Z",
      },
    });

    // Day after non-leap Feb 28 -> rolls to 2027-02-28
    expect(
      evaluateOccasionReminderSchedule(leapBirthday, tz, mustTimestamp("2026-03-01T00:00:00.000Z")),
    ).toEqual({
      kind: "scheduled",
      occurrence: {
        occurrenceYear: 2027,
        occurrenceDate: "2027-02-28",
        dispatchDate: "2027-02-21",
        scheduledFor: "2027-02-21T09:00:00.000Z",
      },
    });

    // Leap year 2028: observed Feb 29, dispatch Feb 22 09:00 UTC
    expect(
      evaluateOccasionReminderSchedule(leapBirthday, tz, mustTimestamp("2028-02-22T09:00:00.000Z")),
    ).toEqual({
      kind: "due",
      occurrence: {
        occurrenceYear: 2028,
        occurrenceDate: "2028-02-29",
        dispatchDate: "2028-02-22",
        scheduledFor: "2028-02-22T09:00:00.000Z",
      },
    });

    // Cross-year lead window: annual Jan 5 with leadDays=30 is due on Dec 6 of the previous year for next year's occurrence
    const newYearOccasion: SchedulableOccasion = {
      kind: "annual",
      date: mustPlainDate("2020-01-05"),
      leadDays: mustLeadDays(30),
      lifecycle: createActiveOccasionState(),
    };
    expect(
      evaluateOccasionReminderSchedule(
        newYearOccasion,
        mustTimezone("Asia/Manila"),
        mustTimestamp("2026-12-06T01:00:00.000Z"), // 2026-12-06 09:00 Asia/Manila
      ),
    ).toEqual({
      kind: "due",
      occurrence: {
        occurrenceYear: 2027,
        occurrenceDate: "2027-01-05",
        dispatchDate: "2026-12-06",
        scheduledFor: "2026-12-06T01:00:00.000Z",
      },
    });

    // Annual occasion with future anchor year does not trigger in earlier years
    const futureAnnual: SchedulableOccasion = {
      kind: "annual",
      date: mustPlainDate("2028-06-15"),
      leadDays: mustLeadDays(7),
      lifecycle: createActiveOccasionState(),
    };
    expect(
      evaluateOccasionReminderSchedule(futureAnnual, tz, mustTimestamp("2026-06-10T09:00:00.000Z")),
    ).toEqual({
      kind: "scheduled",
      occurrence: {
        occurrenceYear: 2028,
        occurrenceDate: "2028-06-15",
        dispatchDate: "2028-06-08",
        scheduledFor: "2028-06-08T09:00:00.000Z",
      },
    });
  });
});

describe("scheduling property invariants (fast-check)", () => {
  it("resolves 9:00:00 local wall clock across arbitrary dates and IANA timezones, preserving strict monotonicity", async () => {
    await fc.assert(
      fc.property(
        validPlainDateArb(1980, 2100),
        fc.constantFrom(...PROPERTY_TIMEZONES),
        (date, timezone) => {
          const resolved = resolveReminderDispatchInstant(date, timezone);
          expect(resolved.ok).toBe(true);
          if (!resolved.ok) return;

          expect(formatZonedWallClock(resolved.value, timezone)).toBe(`${date}T09:00:00`);

          const prevDayResult = subtractCalendarDays(date, mustLeadDays(1));
          expect(prevDayResult.ok).toBe(true);
          if (!prevDayResult.ok) return;

          const prevResolved = resolveReminderDispatchInstant(prevDayResult.value, timezone);
          expect(prevResolved.ok).toBe(true);
          if (!prevResolved.ok) return;

          expect(toEpochMs(prevResolved.value)).toBeLessThan(toEpochMs(resolved.value));
        },
      ),
      { numRuns: 150 },
    );
  });

  it("preserves exact calendar lead-day subtraction and schedule eligibility invariants across arbitrary occasions, leadDays (0..90), leap/non-leap years, and timezones", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom<"one_off" | "annual" | "default_birthday">(
          "one_off",
          "annual",
          "default_birthday",
        ),
        validPlainDateArb(1960, 2060),
        fc.integer({ min: 0, max: 90 }),
        fc.constantFrom(...PROPERTY_TIMEZONES),
        fc.integer({
          min: Date.UTC(2020, 0, 1, 0, 0, 0),
          max: Date.UTC(2040, 11, 31, 23, 59, 59),
        }),
        (kind, anchorDate, rawLeadDays, timezone, nowMs) => {
          const nowResult = utcTimestampFromEpochMs(nowMs);
          expect(nowResult.ok).toBe(true);
          if (!nowResult.ok) return;

          const now = nowResult.value;
          const today = toPlainDateInTimezone(now, timezone);
          const leadDays = mustLeadDays(rawLeadDays);
          const occasion: SchedulableOccasion = {
            kind,
            date: anchorDate,
            leadDays,
            lifecycle: createActiveOccasionState(),
          };

          const evaluation = evaluateOccasionReminderSchedule(occasion, timezone, now);

          if (evaluation.kind === "past") {
            expect(kind).toBe("one_off");
            expect(anchorDate < today).toBe(true);
            return;
          }

          expect(evaluation.kind === "due" || evaluation.kind === "scheduled").toBe(true);
          if (evaluation.kind !== "due" && evaluation.kind !== "scheduled") return;

          const { occurrence } = evaluation;
          expect(occurrence.occurrenceDate >= today).toBe(true);
          expect(
            plainDateToUtcDayNumber(occurrence.occurrenceDate) -
              plainDateToUtcDayNumber(occurrence.dispatchDate),
          ).toBe(leadDays);
          expect(formatZonedWallClock(occurrence.scheduledFor, timezone)).toBe(
            `${occurrence.dispatchDate}T09:00:00`,
          );

          if (evaluation.kind === "due") {
            expect(toEpochMs(now)).toBeGreaterThanOrEqual(toEpochMs(occurrence.scheduledFor));
          } else {
            expect(toEpochMs(now)).toBeLessThan(toEpochMs(occurrence.scheduledFor));
          }

          // Boundary transition around scheduledFor:
          const atScheduled = evaluateOccasionReminderSchedule(
            occasion,
            timezone,
            occurrence.scheduledFor,
          );
          expect(atScheduled).toEqual({ kind: "due", occurrence });

          const justBeforeResult = utcTimestampFromEpochMs(toEpochMs(occurrence.scheduledFor) - 1);
          expect(justBeforeResult.ok).toBe(true);
          if (!justBeforeResult.ok) return;

          const justBefore = evaluateOccasionReminderSchedule(
            occasion,
            timezone,
            justBeforeResult.value,
          );
          expect(justBefore).toEqual({ kind: "scheduled", occurrence });
        },
      ),
      { numRuns: 200 },
    );
  });

  it("observes Feb 29 annual dates on Feb 29 in leap years and Feb 28 in non-leap years across arbitrary years", async () => {
    const leapAnchor = mustPlainDate("1996-02-29");
    await fc.assert(
      fc.property(fc.integer({ min: 1900, max: 2200 }), (year) => {
        const observed = observeAnnualDateInYear(leapAnchor, mustYear(year));
        const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
        expect(observed).toBe(`${String(year).padStart(4, "0")}-02-${isLeap ? "29" : "28"}`);
      }),
      { numRuns: 100 },
    );
  });
});
