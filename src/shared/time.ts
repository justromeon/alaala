import { createBrandedValidator, type Brand } from "./brand";
import { err, ok, type Result } from "./result";

const PLAIN_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const UTC_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-](\d{2}):(\d{2}))$/;
const LOCAL_TIME_REGEX = /^(\d{2}):(\d{2})$/;

export type PlainDate = Brand<string, "PlainDate">;
export type PlainDateError = "INVALID_FORMAT" | "INVALID_CALENDAR_DATE";

export type UtcTimestamp = Brand<string, "UtcTimestamp">;
export type UtcTimestampError = "INVALID_FORMAT" | "INVALID_TIMESTAMP";

export type LocalTime = Brand<string, "LocalTime">;
export type LocalTimeError = "INVALID_FORMAT" | "INVALID_TIME";

export type IanaTimezone = Brand<string, "IanaTimezone">;
export type IanaTimezoneError = "INVALID_TIMEZONE";

const SUPPORTED_IANA_TIMEZONES = new Set<string>(["UTC", ...Intl.supportedValuesOf("timeZone")]);

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInGregorianMonth(year: number, month: number): number {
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

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  return (
    year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInGregorianMonth(year, month)
  );
}

export const createPlainDate = createBrandedValidator<string, "PlainDate", PlainDateError>(
  (input) => {
    const match = PLAIN_DATE_REGEX.exec(input);
    if (match === null) {
      return err("INVALID_FORMAT");
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    if (!isValidCalendarDate(year, month, day)) {
      return err("INVALID_CALENDAR_DATE");
    }

    return ok(input);
  },
);

export const createUtcTimestamp = createBrandedValidator<string, "UtcTimestamp", UtcTimestampError>(
  (input) => {
    const match = UTC_TIMESTAMP_REGEX.exec(input);
    if (match === null) {
      return err("INVALID_FORMAT");
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    const offsetToken = match[8];

    if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
      return err("INVALID_TIMESTAMP");
    }

    if (offsetToken !== undefined && offsetToken !== "Z") {
      const offsetHour = Number(match[9]);
      const offsetMinute = Number(match[10]);
      if (offsetHour > 23 || offsetMinute > 59) {
        return err("INVALID_TIMESTAMP");
      }
    }

    const parsedMs = Date.parse(input);
    if (!Number.isFinite(parsedMs)) {
      return err("INVALID_TIMESTAMP");
    }

    return ok(new Date(parsedMs).toISOString());
  },
);

export function utcTimestampFromEpochMs(epochMs: number): Result<UtcTimestamp, UtcTimestampError> {
  if (!Number.isFinite(epochMs)) {
    return err("INVALID_TIMESTAMP");
  }

  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) {
    return err("INVALID_TIMESTAMP");
  }

  return createUtcTimestamp(date.toISOString());
}

export function toEpochMs(timestamp: UtcTimestamp): number {
  return Date.parse(timestamp);
}

export const createLocalTime = createBrandedValidator<string, "LocalTime", LocalTimeError>(
  (input) => {
    const match = LOCAL_TIME_REGEX.exec(input);
    if (match === null) {
      return err("INVALID_FORMAT");
    }

    const hour = Number(match[1]);
    const minute = Number(match[2]);

    if (hour > 23 || minute > 59) {
      return err("INVALID_TIME");
    }

    return ok(input);
  },
);

export const createIanaTimezone = createBrandedValidator<string, "IanaTimezone", IanaTimezoneError>(
  (input) => {
    if (input.length === 0 || /\s/.test(input)) {
      return err("INVALID_TIMEZONE");
    }

    try {
      const canonical = new Intl.DateTimeFormat("en-US", {
        timeZone: input,
      }).resolvedOptions().timeZone;

      if (!SUPPORTED_IANA_TIMEZONES.has(canonical)) {
        return err("INVALID_TIMEZONE");
      }

      return ok(canonical);
    } catch {
      return err("INVALID_TIMEZONE");
    }
  },
);
