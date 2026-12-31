import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createIanaTimezone,
  createLocalTime,
  createPlainDate,
  createUtcTimestamp,
  toEpochMs,
  utcTimestampFromEpochMs,
  type IanaTimezone,
  type LocalTime,
  type PlainDate,
  type UtcTimestamp,
} from "./time";

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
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

  it("matches exact Gregorian calendar validity across arbitrary year/month/day triples", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 9999 }),
        fc.integer({ min: 0, max: 15 }),
        fc.integer({ min: 0, max: 35 }),
        (year, month, day) => {
          const formatted = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const result = createPlainDate(formatted);
          const expectedValid =
            month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);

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

  it("rejects naive timestamps without offset, rolled-over calendar dates, and out-of-range times", () => {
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
    expect(utcTimestampFromEpochMs(Number.NaN)).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
    expect(utcTimestampFromEpochMs(Number.POSITIVE_INFINITY)).toEqual({
      ok: false,
      error: "INVALID_TIMESTAMP",
    });
  });

  it("round-trips epoch milliseconds and is idempotent under createUtcTimestamp", async () => {
    // 1970-01-01 through 2999-12-31 in epoch ms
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
  it("accepts and canonicalizes valid IANA timezones while rejecting offsets and invalid names", () => {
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
    expect(createIanaTimezone("GMT+8")).toEqual({ ok: false, error: "INVALID_TIMEZONE" });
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
