import type { Brand } from "../shared/brand";
import { err, ok, type Result } from "../shared/result";
import {
  toEpochMs,
  toPlainDateInTimezone,
  type IanaTimezone,
  type PlainDate,
  type UtcTimestamp,
} from "../shared/time";
import { createUuidIdFactory } from "../shared/uuid-id";
import type { DisplayName, Handle, MemberId } from "./member";
import type { Occasion, OccasionId } from "./occasion";
import {
  createOccurrenceYear,
  observeAnnualDateInYear,
  type OccurrenceYear,
} from "./occasion-reminder";

export type RsvpId = Brand<string, "RsvpId">;
export type RsvpIdError = "INVALID_RSVP_ID";

const rsvpIdFactory = createUuidIdFactory<"RsvpId", RsvpIdError>("INVALID_RSVP_ID");

export const createRsvpId = rsvpIdFactory.parse;
export const generateRsvpId = rsvpIdFactory.generate;

export type RsvpResponse = "going" | "not_going";
export type RsvpResponseError = "INVALID_RSVP_RESPONSE";

export function parseRsvpResponse(raw: string): Result<RsvpResponse, RsvpResponseError> {
  if (raw === "going" || raw === "not_going") {
    return ok(raw);
  }
  return err("INVALID_RSVP_RESPONSE");
}

type DistributivePick<T, K extends keyof T> = T extends unknown ? Pick<T, K> : never;

export type RsvpTargetOccasion = DistributivePick<Occasion, "kind" | "date" | "lifecycle">;

export type ResolveOccurrenceDateError = "INVALID_OCCURRENCE_YEAR";

function extractYearFromPlainDate(date: PlainDate): number {
  return Number(date.slice(0, 4));
}

export function resolveOccurrenceDateForYear(
  occasion: Pick<RsvpTargetOccasion, "kind" | "date">,
  occurrenceYear: OccurrenceYear,
): Result<PlainDate, ResolveOccurrenceDateError> {
  const anchorYear = extractYearFromPlainDate(occasion.date);

  switch (occasion.kind) {
    case "one_off":
      if (occurrenceYear !== anchorYear) {
        return err("INVALID_OCCURRENCE_YEAR");
      }
      return ok(occasion.date);
    case "annual":
    case "default_birthday":
      if (occurrenceYear < anchorYear) {
        return err("INVALID_OCCURRENCE_YEAR");
      }
      return ok(observeAnnualDateInYear(occasion.date, occurrenceYear));
  }
}

export type ResolveDefaultBreakdownYearError = "OCCURRENCE_YEAR_OUT_OF_RANGE";

export function resolveDefaultBreakdownYear(
  occasion: Pick<RsvpTargetOccasion, "kind" | "date">,
  hostTimezone: IanaTimezone,
  now: UtcTimestamp,
): Result<OccurrenceYear, ResolveDefaultBreakdownYearError> {
  const anchorYear = extractYearFromPlainDate(occasion.date);

  if (occasion.kind === "one_off") {
    const parsed = createOccurrenceYear(anchorYear);
    return parsed.ok ? parsed : err("OCCURRENCE_YEAR_OUT_OF_RANGE");
  }

  const today = toPlainDateInTimezone(now, hostTimezone);
  const todayYear = extractYearFromPlainDate(today);
  const startingYearResult = createOccurrenceYear(Math.max(todayYear, anchorYear));
  if (!startingYearResult.ok) {
    return err("OCCURRENCE_YEAR_OUT_OF_RANGE");
  }

  const observed = observeAnnualDateInYear(occasion.date, startingYearResult.value);
  if (observed >= today) {
    return startingYearResult;
  }

  const nextYearResult = createOccurrenceYear(startingYearResult.value + 1);
  return nextYearResult.ok ? nextYearResult : err("OCCURRENCE_YEAR_OUT_OF_RANGE");
}

export function isOccurrenceUpcomingForAudience(
  occasion: Pick<RsvpTargetOccasion, "lifecycle">,
  occurrenceDate: PlainDate,
  hostTimezone: IanaTimezone,
  now: UtcTimestamp,
): boolean {
  if (occasion.lifecycle.status === "cancelled") {
    return false;
  }
  return occurrenceDate >= toPlainDateInTimezone(now, hostTimezone);
}

export type EvaluateRsvpWindowInput = {
  readonly occasion: RsvpTargetOccasion;
  readonly occurrenceYear: OccurrenceYear;
  readonly hostTimezone: IanaTimezone;
  readonly now: UtcTimestamp;
  readonly isInvited: boolean;
};

export type RsvpWindowEvaluation =
  | { readonly kind: "not_invited" }
  | { readonly kind: "invalid_occurrence" }
  | { readonly kind: "cancelled"; readonly occurrenceDate: PlainDate }
  | { readonly kind: "expired"; readonly occurrenceDate: PlainDate }
  | { readonly kind: "open"; readonly occurrenceDate: PlainDate };

export function evaluateRsvpWindow(input: EvaluateRsvpWindowInput): RsvpWindowEvaluation {
  if (!input.isInvited) {
    return { kind: "not_invited" };
  }

  const occurrenceDateResult = resolveOccurrenceDateForYear(input.occasion, input.occurrenceYear);
  if (!occurrenceDateResult.ok) {
    return { kind: "invalid_occurrence" };
  }
  const occurrenceDate = occurrenceDateResult.value;

  if (input.occasion.lifecycle.status === "cancelled") {
    return { kind: "cancelled", occurrenceDate };
  }

  const today = toPlainDateInTimezone(input.now, input.hostTimezone);
  if (today > occurrenceDate) {
    return { kind: "expired", occurrenceDate };
  }

  return { kind: "open", occurrenceDate };
}

export type RsvpBreakdownMember = {
  readonly id: MemberId;
  readonly handle: Handle;
  readonly displayName: DisplayName;
};

export type RsvpBreakdownResponseRecord = {
  readonly memberId: MemberId;
  readonly response: RsvpResponse;
  readonly respondedAt: UtcTimestamp;
};

export type RsvpRespondedEntry = {
  readonly member: RsvpBreakdownMember;
  readonly respondedAt: UtcTimestamp;
};

export type RsvpPendingEntry = {
  readonly member: RsvpBreakdownMember;
};

export type RsvpBreakdownCounts = {
  readonly going: number;
  readonly notGoing: number;
  readonly pending: number;
  readonly total: number;
};

export type RsvpBreakdown = {
  readonly occasionId: OccasionId;
  readonly occurrenceYear: OccurrenceYear;
  readonly occurrenceDate: PlainDate;
  readonly counts: RsvpBreakdownCounts;
  readonly going: readonly RsvpRespondedEntry[];
  readonly notGoing: readonly RsvpRespondedEntry[];
  readonly pending: readonly RsvpPendingEntry[];
};

export type BuildRsvpBreakdownInput = {
  readonly occasionId: OccasionId;
  readonly occurrenceYear: OccurrenceYear;
  readonly occurrenceDate: PlainDate;
  readonly participants: readonly RsvpBreakdownMember[];
  readonly responses: readonly RsvpBreakdownResponseRecord[];
};

function compareRespondedEntries(left: RsvpRespondedEntry, right: RsvpRespondedEntry): number {
  const timeDiff = toEpochMs(left.respondedAt) - toEpochMs(right.respondedAt);
  if (timeDiff !== 0) {
    return timeDiff;
  }
  return left.member.handle.localeCompare(right.member.handle);
}

function comparePendingEntries(left: RsvpPendingEntry, right: RsvpPendingEntry): number {
  return left.member.handle.localeCompare(right.member.handle);
}

export function buildRsvpBreakdown(input: BuildRsvpBreakdownInput): RsvpBreakdown {
  const responsesByMemberId = new Map<MemberId, RsvpBreakdownResponseRecord>();
  for (const record of input.responses) {
    responsesByMemberId.set(record.memberId, record);
  }

  const seenParticipantIds = new Set<MemberId>();
  const going: RsvpRespondedEntry[] = [];
  const notGoing: RsvpRespondedEntry[] = [];
  const pending: RsvpPendingEntry[] = [];

  for (const participant of input.participants) {
    if (seenParticipantIds.has(participant.id)) {
      continue;
    }
    seenParticipantIds.add(participant.id);

    const record = responsesByMemberId.get(participant.id);
    if (record === undefined) {
      pending.push({ member: participant });
      continue;
    }

    switch (record.response) {
      case "going":
        going.push({ member: participant, respondedAt: record.respondedAt });
        break;
      case "not_going":
        notGoing.push({ member: participant, respondedAt: record.respondedAt });
        break;
    }
  }

  going.sort(compareRespondedEntries);
  notGoing.sort(compareRespondedEntries);
  pending.sort(comparePendingEntries);

  return {
    occasionId: input.occasionId,
    occurrenceYear: input.occurrenceYear,
    occurrenceDate: input.occurrenceDate,
    counts: {
      going: going.length,
      notGoing: notGoing.length,
      pending: pending.length,
      total: going.length + notGoing.length + pending.length,
    },
    going,
    notGoing,
    pending,
  };
}
