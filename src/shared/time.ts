import { createBrandedTransform, createBrandedValidator, type Brand } from "./brand";
import { err, ok, type Result } from "./result";

const PLAIN_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const UTC_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-](\d{2}):(\d{2}))$/;
const CANONICAL_UTC_ISO_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const LOCAL_TIME_REGEX = /^(\d{2}):(\d{2})$/;

export type PlainDate = Brand<string, "PlainDate">;
export type PlainDateError = "INVALID_FORMAT" | "INVALID_CALENDAR_DATE";

export type UtcTimestamp = Brand<string, "UtcTimestamp">;
export type UtcTimestampError = "INVALID_FORMAT" | "INVALID_TIMESTAMP";

export type LocalTime = Brand<string, "LocalTime">;
export type LocalTimeError = "INVALID_FORMAT" | "INVALID_TIME";

export type IanaTimezone = Brand<string, "IanaTimezone">;
export type IanaTimezoneError = "INVALID_TIMEZONE";

export type Seconds = Brand<number, "Seconds">;
export type Milliseconds = Brand<number, "Milliseconds">;
export type DurationError = "INVALID_DURATION";

export const createSeconds = createBrandedValidator<number, "Seconds", DurationError>((input) => {
  if (!Number.isFinite(input) || input < 0) {
    return err("INVALID_DURATION");
  }
  return ok(input);
});

export const createMilliseconds = createBrandedValidator<number, "Milliseconds", DurationError>(
  (input) => {
    if (!Number.isFinite(input) || input < 0) {
      return err("INVALID_DURATION");
    }
    return ok(input);
  },
);

export const secondsToMilliseconds = createBrandedTransform<Seconds, number, "Milliseconds">(
  (seconds) => seconds * 1000,
);

const CANONICAL_IANA_TIMEZONES: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  map.set("utc", "UTC");
  map.set("etc/utc", "UTC");
  for (const zone of Intl.supportedValuesOf("timeZone")) {
    map.set(zone.toLowerCase(), zone);
  }
  return map;
})();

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

function isValidUtcTimestampParts(match: RegExpExecArray): boolean {
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    return false;
  }

  const offsetToken = match[8];
  if (offsetToken === undefined || offsetToken === "Z") {
    return true;
  }

  return Number(match[9]) <= 23 && Number(match[10]) <= 59;
}

export const createUtcTimestamp = createBrandedValidator<string, "UtcTimestamp", UtcTimestampError>(
  (input) => {
    const match = UTC_TIMESTAMP_REGEX.exec(input);
    if (match === null) {
      return err("INVALID_FORMAT");
    }

    if (!isValidUtcTimestampParts(match)) {
      return err("INVALID_TIMESTAMP");
    }

    const parsedMs = Date.parse(input);
    if (!Number.isFinite(parsedMs)) {
      return err("INVALID_TIMESTAMP");
    }

    const canonicalIso = new Date(parsedMs).toISOString();
    if (!CANONICAL_UTC_ISO_REGEX.test(canonicalIso) || canonicalIso.startsWith("0000-")) {
      return err("INVALID_TIMESTAMP");
    }

    return ok(canonicalIso);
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

export function addMilliseconds(
  timestamp: UtcTimestamp,
  duration: Milliseconds,
): Result<UtcTimestamp, UtcTimestampError> {
  return utcTimestampFromEpochMs(toEpochMs(timestamp) + duration);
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

    const canonical = CANONICAL_IANA_TIMEZONES.get(input.toLowerCase());
    if (canonical === undefined) {
      return err("INVALID_TIMEZONE");
    }

    return ok(canonical);
  },
);

export function toPlainDateInTimezone(timestamp: UtcTimestamp, timezone: IanaTimezone): PlainDate {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(new Date(toEpochMs(timestamp)));
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`Failed to format calendar date in timezone ${timezone}`);
  }

  const parsed = createPlainDate(`${year.padStart(4, "0")}-${month}-${day}`);
  if (!parsed.ok) {
    throw new Error(`Intl.DateTimeFormat produced invalid PlainDate: ${year}-${month}-${day}`);
  }

  return parsed.value;
}
