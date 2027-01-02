import { createBrandedValidator, type Brand } from "../shared/brand";
import { err, ok, type Result } from "../shared/result";
import {
  createPlainDate,
  toEpochMs,
  toPlainDateInTimezone,
  utcTimestampFromEpochMs,
  type IanaTimezone,
  type PlainDate,
  type UtcTimestamp,
} from "../shared/time";
import type { LeadDays, Occasion } from "./occasion";

export const MIN_OCCURRENCE_YEAR = 1;
export const MAX_OCCURRENCE_YEAR = 9999;
export const REMINDER_DISPATCH_LOCAL_HOUR = 9;

const HOUR_MS = 60 * 60 * 1000;
const SECOND_MS = 1000;
const OFFSET_PROBE_DELTAS_MS = [
  -24 * HOUR_MS,
  -12 * HOUR_MS,
  0,
  12 * HOUR_MS,
  24 * HOUR_MS,
] as const;

export type OccurrenceYear = Brand<number, "OccurrenceYear">;
export type OccurrenceYearError = "NOT_AN_INTEGER" | "OUT_OF_RANGE";

export const createOccurrenceYear = createBrandedValidator<
  number,
  "OccurrenceYear",
  OccurrenceYearError
>((input) => {
  if (!Number.isInteger(input)) {
    return err("NOT_AN_INTEGER");
  }
  if (input < MIN_OCCURRENCE_YEAR || input > MAX_OCCURRENCE_YEAR) {
    return err("OUT_OF_RANGE");
  }
  return ok(input);
});

type DistributivePick<T, K extends keyof T> = T extends unknown ? Pick<T, K> : never;

export type SchedulableOccasion = DistributivePick<
  Occasion,
  "kind" | "date" | "leadDays" | "lifecycle"
>;

export type ScheduledOccurrence = {
  readonly occurrenceYear: OccurrenceYear;
  readonly occurrenceDate: PlainDate;
  readonly dispatchDate: PlainDate;
  readonly scheduledFor: UtcTimestamp;
};

export type OccasionReminderEvaluation =
  | { readonly kind: "inactive" }
  | { readonly kind: "past" }
  | { readonly kind: "scheduled"; readonly occurrence: ScheduledOccurrence }
  | { readonly kind: "due"; readonly occurrence: ScheduledOccurrence };

type PlainDateParts = {
  readonly year: number;
  readonly month: number;
  readonly day: number;
};

const zonedWallClockFormatters = new Map<IanaTimezone, Intl.DateTimeFormat>();

function getWallClockFormatter(timezone: IanaTimezone): Intl.DateTimeFormat {
  const cached = zonedWallClockFormatters.get(timezone);
  if (cached !== undefined) {
    return cached;
  }

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    era: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  zonedWallClockFormatters.set(timezone, formatter);
  return formatter;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function parsePlainDateParts(date: PlainDate): PlainDateParts {
  const [rawYear, rawMonth, rawDay] = date.split("-");
  return {
    year: Number(rawYear),
    month: Number(rawMonth),
    day: Number(rawDay),
  };
}

function utcWallMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

function formatPlainDateParts(
  year: number,
  month: number,
  day: number,
): Result<PlainDate, "DATE_OUT_OF_RANGE"> {
  if (year < MIN_OCCURRENCE_YEAR || year > MAX_OCCURRENCE_YEAR) {
    return err("DATE_OUT_OF_RANGE");
  }
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const parsed = createPlainDate(iso);
  if (!parsed.ok) {
    return err("DATE_OUT_OF_RANGE");
  }
  return parsed;
}

export function observeAnnualDateInYear(anchorDate: PlainDate, year: OccurrenceYear): PlainDate {
  const { month, day } = parsePlainDateParts(anchorDate);
  const observedDay = month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
  const formatted = formatPlainDateParts(year, month, observedDay);
  if (!formatted.ok) {
    throw new Error(`Failed to observe annual date ${anchorDate} in year ${String(year)}`);
  }
  return formatted.value;
}

export function subtractCalendarDays(
  date: PlainDate,
  days: LeadDays,
): Result<PlainDate, "DATE_OUT_OF_RANGE"> {
  const { year, month, day } = parsePlainDateParts(date);
  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, day - days);
  utc.setUTCHours(0, 0, 0, 0);
  return formatPlainDateParts(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate());
}

function extractNumericPart(
  parts: readonly Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes,
  timezone: IanaTimezone,
): number {
  const found = parts.find((part) => part.type === type)?.value;
  if (found === undefined) {
    throw new Error(`Missing Intl part "${type}" for timezone ${timezone}`);
  }
  return Number(found);
}

function getZonedWallClockMs(epochMs: number, timezone: IanaTimezone): number {
  const parts = getWallClockFormatter(timezone).formatToParts(new Date(epochMs));
  const era = parts.find((part) => part.type === "era")?.value;
  const rawYear = extractNumericPart(parts, "year", timezone);
  const astronomicalYear = era?.startsWith("B") === true ? 1 - rawYear : rawYear;
  return utcWallMs(
    astronomicalYear,
    extractNumericPart(parts, "month", timezone),
    extractNumericPart(parts, "day", timezone),
    extractNumericPart(parts, "hour", timezone),
    extractNumericPart(parts, "minute", timezone),
    extractNumericPart(parts, "second", timezone),
  );
}

function pickEarlierExactMatch(
  current: number | undefined,
  candidateMs: number,
  targetWallMs: number,
  timezone: IanaTimezone,
): number | undefined {
  if (getZonedWallClockMs(candidateMs, timezone) !== targetWallMs) {
    return current;
  }
  if (current === undefined || candidateMs < current) {
    return candidateMs;
  }
  return current;
}

function findExactLocalMatchMs(targetWallMs: number, timezone: IanaTimezone): number | undefined {
  let earliestMatch: number | undefined;

  for (const deltaMs of OFFSET_PROBE_DELTAS_MS) {
    const probeMs = targetWallMs + deltaMs;
    const initialOffsetMs = getZonedWallClockMs(probeMs, timezone) - probeMs;
    const candidateMs = targetWallMs - initialOffsetMs;
    const refinedOffsetMs = getZonedWallClockMs(candidateMs, timezone) - candidateMs;
    const refinedMs = targetWallMs - refinedOffsetMs;

    earliestMatch = pickEarlierExactMatch(earliestMatch, candidateMs, targetWallMs, timezone);
    earliestMatch = pickEarlierExactMatch(earliestMatch, refinedMs, targetWallMs, timezone);
  }

  return earliestMatch;
}

function findFirstInstantAtOrAfterWallMs(targetWallMs: number, timezone: IanaTimezone): number {
  let lowSec = Math.floor((targetWallMs - 36 * HOUR_MS) / SECOND_MS);
  let highSec = Math.ceil((targetWallMs + 36 * HOUR_MS) / SECOND_MS);

  while (lowSec < highSec) {
    const midSec = lowSec + Math.floor((highSec - lowSec) / 2);
    if (getZonedWallClockMs(midSec * SECOND_MS, timezone) < targetWallMs) {
      lowSec = midSec + 1;
    } else {
      highSec = midSec;
    }
  }

  return lowSec * SECOND_MS;
}

export function resolveReminderDispatchInstant(
  dispatchDate: PlainDate,
  timezone: IanaTimezone,
): Result<UtcTimestamp, "TIMESTAMP_OUT_OF_RANGE"> {
  const { year, month, day } = parsePlainDateParts(dispatchDate);
  const targetWallMs = utcWallMs(year, month, day, REMINDER_DISPATCH_LOCAL_HOUR, 0, 0);

  const resolvedMs =
    findExactLocalMatchMs(targetWallMs, timezone) ??
    findFirstInstantAtOrAfterWallMs(targetWallMs, timezone);

  const timestamp = utcTimestampFromEpochMs(resolvedMs);
  if (!timestamp.ok) {
    return err("TIMESTAMP_OUT_OF_RANGE");
  }
  return timestamp;
}

function resolveNextOccurrenceDate(
  occasion: SchedulableOccasion,
  today: PlainDate,
): { readonly occurrenceYear: OccurrenceYear; readonly occurrenceDate: PlainDate } | undefined {
  const anchorParts = parsePlainDateParts(occasion.date);

  if (occasion.kind === "one_off") {
    if (occasion.date < today) {
      return undefined;
    }
    const yearResult = createOccurrenceYear(anchorParts.year);
    if (!yearResult.ok) {
      return undefined;
    }
    return { occurrenceYear: yearResult.value, occurrenceDate: occasion.date };
  }

  const todayParts = parsePlainDateParts(today);
  const startingYear = Math.max(todayParts.year, anchorParts.year);
  const firstYearResult = createOccurrenceYear(startingYear);
  if (!firstYearResult.ok) {
    return undefined;
  }

  const firstObserved = observeAnnualDateInYear(occasion.date, firstYearResult.value);
  if (firstObserved >= today) {
    return { occurrenceYear: firstYearResult.value, occurrenceDate: firstObserved };
  }

  const nextYearResult = createOccurrenceYear(startingYear + 1);
  if (!nextYearResult.ok) {
    return undefined;
  }
  return {
    occurrenceYear: nextYearResult.value,
    occurrenceDate: observeAnnualDateInYear(occasion.date, nextYearResult.value),
  };
}

export function evaluateOccasionReminderSchedule(
  occasion: SchedulableOccasion,
  hostTimezone: IanaTimezone,
  now: UtcTimestamp,
): OccasionReminderEvaluation {
  if (occasion.lifecycle.status !== "active") {
    return { kind: "inactive" };
  }

  const today = toPlainDateInTimezone(now, hostTimezone);
  const nextOccurrence = resolveNextOccurrenceDate(occasion, today);
  if (nextOccurrence === undefined) {
    return { kind: "past" };
  }

  const dispatchDateResult = subtractCalendarDays(nextOccurrence.occurrenceDate, occasion.leadDays);
  if (!dispatchDateResult.ok) {
    return { kind: "past" };
  }

  const scheduledForResult = resolveReminderDispatchInstant(dispatchDateResult.value, hostTimezone);
  if (!scheduledForResult.ok) {
    return { kind: "past" };
  }

  const occurrence: ScheduledOccurrence = {
    occurrenceYear: nextOccurrence.occurrenceYear,
    occurrenceDate: nextOccurrence.occurrenceDate,
    dispatchDate: dispatchDateResult.value,
    scheduledFor: scheduledForResult.value,
  };

  return toEpochMs(now) >= toEpochMs(occurrence.scheduledFor)
    ? { kind: "due", occurrence }
    : { kind: "scheduled", occurrence };
}
