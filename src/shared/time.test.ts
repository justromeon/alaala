import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  addMilliseconds,
  createIanaTimezone,
  createLocalTime,
  createMilliseconds,
  createPlainDate,
  createSeconds,
  createUtcTimestamp,
  secondsToMilliseconds,
  toEpochMs,
  toPlainDateInTimezone,
  utcTimestampFromEpochMs,
  type IanaTimezone,
  type LocalTime,
  type Milliseconds,
  type PlainDate,
  type Seconds,
  type UtcTimestamp,
} from "./time";

function isValidDateViaJsCalendar(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

describe("PlainDate", () => {
  it("accepts valid Gregorian YYYY-MM-DD dates including leap years and rejects invalid calendar dates", () => {
    expect(createPlainDate("2024-02-29")).toEqual({ ok: true, value: "2024-02-29" });
    expect(createPlainDate("2000-02-29")).toEqual({ ok: true, value: "2000-02-29" });
    expect(createPlainDate("2025-12-31")).toEqual({ ok: true, value: "2025-12-31" });

    expect(createPlainDate("2025-02-29")).toEqual({ ok: false, error: "INVALID_CALENDAR_DATE" });
    expect(createPlainDate("1900-02-29")).toEqual({ ok: false, error: "INVALID_CALENDAR_DATE" });
    expect(createPlainDate("2025-04-31")).toEqual({ ok: false, error: "INVALID_CALENDAR_DATE" });
    expect(createPlainDate("2025-00-10")).toEqual({ ok: false, error: "INVALID_CALENDAR_DATE" });
    expect(createPlainDate("2025-13-01")).toEqual({ ok: false, error: "INVALID_CALENDAR_DATE" });
    expect(createPlainDate("2025-1-5")).toEqual({ ok: false, error: "INVALID_FORMAT" });
    expect(createPlainDate(" 2025-01-05 ")).toEqual({ ok: false, error: "INVALID_FORMAT" });
    expect(createPlainDate("2025-01-05T00:00:00Z")).toEqual({
      ok: false,
      error: "INVALID_FORMAT",
    });
  });

  it("matches JS UTC calendar validity across arbitrary year/month/day triples", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 9999 }),
        fc.integer({ min: 0, max: 15 }),
        fc.integer({ min: 0, max: 35 }),
        (year, month, day) => {
          const formatted = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const result = createPlainDate(formatted);
          const expectedValid = isValidDateViaJsCalendar(year, month, day);

          expect(result.ok).toBe(expectedValid);
          if (result.ok) {
            expect(result.value).toBe(formatted);
            expectTypeOf(result.value).toEqualTypeOf<PlainDate>();
          }
        },
      ),
    );
  });

  it("keeps PlainDate nominally distinct from raw string", () => {
    expectTypeOf<string>().not.toExtend<PlainDate>();
  });
});

describe("UtcTimestamp", () => {
  it("normalizes RFC 3339 timestamps with explicit offsets to canonical UTC ISO strings", () => {
    expect(createUtcTimestamp("2026-05-01T09:00:00Z")).toEqual({
      ok: true,
      value: "2026-05-01T09:00:00.000Z",
    });
    expect(createUtcTimestamp("2026-05-01T17:00:00+08:00")).toEqual({
      ok: true,
      value: "2026-05-01T09:00:00.000Z",
    });
    expect(createUtcTimestamp("2026-05-01T09:00:00.123456Z")).toEqual({
      ok: true,
      value: "2026-05-01T09:00:00.123Z",
    });
  });

  it("rejects naive timestamps, rolled-over calendar dates, out-of-range times, and year 0000/10000 overflows", () => {
    expect(createUtcTimestamp("2026-05-01T09:00:00")).toEqual({
      ok: false,
      error: "INVALID_FORMAT",
    });
    expect(createUtcTimestamp("2026-05-01")).toEqual({ ok: false, error: "INVALID_FORMAT" });
    expect(createUtcTimestamp("2025-02-29T00:00:00Z")).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
    expect(createUtcTimestamp("2026-05-01T24:00:00Z")).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
    expect(createUtcTimestamp("2026-05-01T09:60:00Z")).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
    expect(createUtcTimestamp("2026-05-01T09:00:00+24:00")).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
    expect(createUtcTimestamp("0001-01-01T00:00:00+08:00")).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
    expect(createUtcTimestamp("9999-12-31T23:59:59-08:00")).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
    expect(utcTimestampFromEpochMs(Number.NaN)).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
    expect(utcTimestampFromEpochMs(Number.POSITIVE_INFINITY)).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
  });

  it("round-trips epoch milliseconds and normalizes explicit offsets idempotently", async () => {
    const minMs = Date.UTC(1970, 0, 1);
    const maxMs = Date.UTC(2999, 11, 31, 23, 59, 59, 999);

    await fc.assert(
      fc.property(fc.integer({ min: minMs, max: maxMs }), (epochMs) => {
        const created = utcTimestampFromEpochMs(epochMs);
        expect(created.ok).toBe(true);
        if (!created.ok) return;

        expectTypeOf(created.value).toEqualTypeOf<UtcTimestamp>();
        expect(toEpochMs(created.value)).toBe(epochMs);
        expect(createUtcTimestamp(created.value)).toEqual(created);
      }),
    );

    await fc.assert(
      fc.property(
        fc.integer({ min: 1970, max: 2100 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 59 }),
        fc.constantFrom("+", "-"),
        fc.integer({ min: 0, max: 14 }),
        fc.constantFrom(0, 30, 45),
        (year, month, day, hour, minute, sign, offH, offM) => {
          const input = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00${sign}${String(offH).padStart(2, "0")}:${String(offM).padStart(2, "0")}`;
          const parsed = createUtcTimestamp(input);
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;

          expect(createUtcTimestamp(parsed.value)).toEqual(parsed);
          expect(toEpochMs(parsed.value)).toBe(Date.parse(input));
        },
      ),
    );
  });

  it("keeps UtcTimestamp nominally distinct from PlainDate and string", () => {
    expectTypeOf<UtcTimestamp>().not.toEqualTypeOf<PlainDate>();
    expectTypeOf<string>().not.toExtend<UtcTimestamp>();
  });
});

describe("LocalTime", () => {
  it("accepts valid 24-hour HH:MM values and rejects invalid format or out-of-range times", () => {
    expect(createLocalTime("00:00")).toEqual({ ok: true, value: "00:00" });
    expect(createLocalTime("09:00")).toEqual({ ok: true, value: "09:00" });
    expect(createLocalTime("23:59")).toEqual({ ok: true, value: "23:59" });

    expect(createLocalTime("24:00")).toEqual({ ok: false, error: "INVALID_TIME" });
    expect(createLocalTime("12:60")).toEqual({ ok: false, error: "INVALID_TIME" });
    expect(createLocalTime("9:00")).toEqual({ ok: false, error: "INVALID_FORMAT" });
    expect(createLocalTime("09:00:00")).toEqual({ ok: false, error: "INVALID_FORMAT" });
    expect(createLocalTime(" 09:00 ")).toEqual({ ok: false, error: "INVALID_FORMAT" });
  });

  it("matches exact 24-hour [00:00, 23:59] boundaries across arbitrary hour/minute pairs", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 30 }),
        fc.integer({ min: 0, max: 75 }),
        (hour, minute) => {
          const formatted = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
          const result = createLocalTime(formatted);
          const expectedValid = hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;

          expect(result.ok).toBe(expectedValid);
          if (result.ok) {
            expect(result.value).toBe(formatted);
            expectTypeOf(result.value).toEqualTypeOf<LocalTime>();
          }
        },
      ),
    );
  });

  it("keeps LocalTime nominally distinct from other time brands and string", () => {
    expectTypeOf<LocalTime>().not.toEqualTypeOf<PlainDate>();
    expectTypeOf<LocalTime>().not.toEqualTypeOf<UtcTimestamp>();
    expectTypeOf<string>().not.toExtend<LocalTime>();
  });
});

describe("IanaTimezone", () => {
  it("accepts and canonicalizes valid IANA timezones while rejecting offsets, abbreviations, and invalid names", () => {
    expect(createIanaTimezone("UTC")).toEqual({ ok: true, value: "UTC" });
    expect(createIanaTimezone("Etc/UTC")).toEqual({ ok: true, value: "UTC" });
    expect(createIanaTimezone("Asia/Manila")).toEqual({ ok: true, value: "Asia/Manila" });
    expect(createIanaTimezone("asia/manila")).toEqual({ ok: true, value: "Asia/Manila" });
    expect(createIanaTimezone("America/New_York")).toEqual({
      ok: true,
      value: "America/New_York",
    });

    expect(createIanaTimezone("")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
    expect(createIanaTimezone(" UTC ")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
    expect(createIanaTimezone("+08:00")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
    expect(createIanaTimezone("-05:00")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
    expect(createIanaTimezone("GMT+0")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
    expect(createIanaTimezone("GMT-0")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
    expect(createIanaTimezone("GMT+8")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
    expect(createIanaTimezone("EST")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
    expect(createIanaTimezone("Mars/Olympus")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
  });

  it("accepts every supported IANA zone idempotently and rejects arbitrary numeric UTC offsets", async () => {
    const supportedZones = ["UTC", ...Intl.supportedValuesOf("timeZone")];

    await fc.assert(
      fc.property(fc.constantFrom(...supportedZones), (zone) => {
        const first = createIanaTimezone(zone);
        expect(first.ok).toBe(true);
        if (!first.ok) return;

        expectTypeOf(first.value).toEqualTypeOf<IanaTimezone>();
        expect(createIanaTimezone(first.value)).toEqual(first);
      }),
    );

    await fc.assert(
      fc.property(
        fc.constantFrom("+", "-"),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 59 }),
        (sign, hour, minute) => {
          const offset = `${sign}${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
          expect(createIanaTimezone(offset)).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
        },
      ),
    );
  });

  it("keeps IanaTimezone nominally distinct from other time brands and string", () => {
    expectTypeOf<IanaTimezone>().not.toEqualTypeOf<PlainDate>();
    expectTypeOf<IanaTimezone>().not.toEqualTypeOf<UtcTimestamp>();
    expectTypeOf<IanaTimezone>().not.toEqualTypeOf<LocalTime>();
    expectTypeOf<string>().not.toExtend<IanaTimezone>();
  });
});

describe("toPlainDateInTimezone", () => {
  it("converts a UTC timestamp to the local calendar PlainDate across timezone boundaries", () => {
    const instant = createUtcTimestamp("2026-05-01T02:30:00.000Z");
    const manila = createIanaTimezone("Asia/Manila");
    const losAngeles = createIanaTimezone("America/Los_Angeles");
    const utc = createIanaTimezone("UTC");
    if (!instant.ok || !manila.ok || !losAngeles.ok || !utc.ok) {
      throw new Error("expected valid time fixtures");
    }

    expect(toPlainDateInTimezone(instant.value, utc.value)).toBe("2026-05-01");
    expect(toPlainDateInTimezone(instant.value, manila.value)).toBe("2026-05-01");
    expect(toPlainDateInTimezone(instant.value, losAngeles.value)).toBe("2026-04-30");
  });
});

describe("Seconds and Milliseconds", () => {
  it("validates non-negative durations, converts units explicitly, and adds to UtcTimestamp", () => {
    const secs = createSeconds(90);
    const ms = createMilliseconds(1500);
    const base = createUtcTimestamp("2026-05-01T09:00:00.000Z");
    if (!secs.ok || !ms.ok || !base.ok) {
      throw new Error("expected valid duration fixtures");
    }

    expect(secondsToMilliseconds(secs.value)).toBe(90_000);
    expect(addMilliseconds(base.value, secondsToMilliseconds(secs.value))).toEqual({
      ok: true,
      value: "2026-05-01T09:01:30.000Z",
    });
    expect(addMilliseconds(base.value, ms.value)).toEqual({
      ok: true,
      value: "2026-05-01T09:00:01.500Z",
    });

    expect(createSeconds(-1)).toEqual({ ok: false, error: "INVALID_DURATION" });
    expect(createMilliseconds(Number.NaN)).toEqual({ ok: false, error: "INVALID_DURATION" });
    expectTypeOf<Seconds>().not.toEqualTypeOf<Milliseconds>();
    expectTypeOf<number>().not.toExtend<Seconds>();
    expectTypeOf<number>().not.toExtend<Milliseconds>();
  });
});
