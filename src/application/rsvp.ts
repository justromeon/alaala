import { and, eq, inArray, ne, or } from "drizzle-orm";
import { createMemberPair } from "../domain/friendship";
import { createMemberId, type MemberId } from "../domain/member";
import {
  createActiveOccasionState,
  createCancelledOccasionState,
  createOccasionId,
  createOccasionMessage,
  createOccasionTitle,
  createPausedOccasionState,
  createSafeHttpUrl,
  type OccasionId,
  type OccasionIdError,
  type OccasionLifecycle,
  type OccasionLinks,
  type OccasionMessage,
  type OccasionTitle,
  type SafeHttpUrl,
} from "../domain/occasion";
import { createOccurrenceYear, type OccurrenceYear } from "../domain/occasion-reminder";
import {
  buildRsvpBreakdown,
  createRsvpId,
  evaluateRsvpWindow,
  generateRsvpId,
  isOccurrenceUpcomingForAudience,
  parseRsvpResponse,
  resolveDefaultBreakdownYear,
  resolveOccurrenceDateForYear,
  type RsvpBreakdown,
  type RsvpBreakdownMember,
  type RsvpBreakdownResponseRecord,
  type RsvpId,
  type RsvpResponse,
  type RsvpTargetOccasion,
} from "../domain/rsvp";
import type { DatabaseClient, DatabaseTransaction } from "../infrastructure/db/client";
import {
  friendships,
  members,
  occasionInvitees,
  occasionReminderDispatches,
  occasions,
  rsvps,
} from "../infrastructure/db/schema";
import {
  verifyRsvpToken,
  type RsvpSigningSecret,
  type RsvpTokenPayload,
} from "../infrastructure/security/rsvp-token";
import { err, ok, type Result } from "../shared/result";
import {
  createIanaTimezone,
  createLocalTime,
  createPlainDate,
  toEpochMs,
  toPlainDateInTimezone,
  utcTimestampFromEpochMs,
  type IanaTimezone,
  type LocalTime,
  type PlainDate,
  type UtcTimestamp,
} from "../shared/time";
import { hydrateMemberSummary, type MemberSummary, type UnfriendCleanupHook } from "./friendship";
import type { Clock } from "./ports";

type QueryExecutor = DatabaseClient["db"] | DatabaseTransaction;

export type RsvpServiceDeps = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
  readonly rsvpSigningSecret?: RsvpSigningSecret;
};

export type RsvpOccasionSummary = {
  readonly id: OccasionId;
  readonly title: OccasionTitle;
  readonly message: OccasionMessage | undefined;
  readonly occurrenceYear: OccurrenceYear;
  readonly occurrenceDate: PlainDate;
  readonly localTime: LocalTime | undefined;
  readonly hostTimezone: IanaTimezone;
  readonly host: MemberSummary;
  readonly links: OccasionLinks;
};

export type RsvpPageView = {
  readonly occasion: RsvpOccasionSummary;
  readonly recipient: MemberSummary;
  readonly currentResponse: RsvpResponse | undefined;
};

export type SubmittedRsvpView = {
  readonly occasion: RsvpOccasionSummary;
  readonly recipient: MemberSummary;
  readonly currentResponse: RsvpResponse;
};

export type RsvpTokenViewError =
  | { readonly kind: "RSVP_UNCONFIGURED" }
  | { readonly kind: "INVALID_TOKEN" }
  | { readonly kind: "OCCASION_NOT_FOUND" }
  | { readonly kind: "RECIPIENT_NOT_FOUND" }
  | { readonly kind: "NOT_INVITED" }
  | {
      readonly kind: "OCCASION_CANCELLED";
      readonly occasionTitle: OccasionTitle;
      readonly host: MemberSummary;
      readonly occurrenceDate: PlainDate;
    }
  | {
      readonly kind: "INVALID_OCCURRENCE";
      readonly occasionTitle: OccasionTitle;
      readonly host: MemberSummary;
    }
  | {
      readonly kind: "RSVP_EXPIRED";
      readonly occasionTitle: OccasionTitle;
      readonly host: MemberSummary;
      readonly occurrenceDate: PlainDate;
    };

export type SubmitRsvpError =
  RsvpTokenViewError | { readonly kind: "INVALID_RESPONSE"; readonly page: RsvpPageView };

export type GetRsvpBreakdownError =
  | { readonly kind: "INVALID_OCCASION_ID"; readonly code: OccasionIdError }
  | { readonly kind: "INVALID_OCCURRENCE_YEAR"; readonly code: "INVALID_OCCURRENCE_YEAR" }
  | { readonly kind: "OCCASION_NOT_FOUND" }
  | { readonly kind: "FORBIDDEN" };

export type RsvpService = {
  readonly viewSignedRsvp: (rawToken: string) => Promise<Result<RsvpPageView, RsvpTokenViewError>>;
  readonly submitSignedRsvp: (
    rawToken: string,
    rawResponse: string,
  ) => Promise<Result<SubmittedRsvpView, SubmitRsvpError>>;
  readonly getHostRsvpBreakdown: (
    actorId: MemberId,
    rawOccasionId: string,
    rawOccurrenceYear?: string,
  ) => Promise<Result<RsvpBreakdown, GetRsvpBreakdownError>>;
};

type OccasionWithHostRow = {
  readonly id: string;
  readonly hostId: string;
  readonly hostHandle: string;
  readonly hostDisplayName: string;
  readonly hostTimezone: string;
  readonly title: string;
  readonly message: string | null;
  readonly recurrenceKind: string;
  readonly isDefaultBirthday: boolean;
  readonly occasionDate: string;
  readonly localTime: string | null;
  readonly audienceKind: string;
  readonly facebookUrl: string | null;
  readonly websiteUrl: string | null;
  readonly googleMapsUrl: string | null;
  readonly externalSignupUrl: string | null;
  readonly status: string;
  readonly pausedAt: Date | null;
  readonly cancelledAt: Date | null;
};

type HydratedOccasionContext = {
  readonly id: OccasionId;
  readonly target: RsvpTargetOccasion;
  readonly title: OccasionTitle;
  readonly message: OccasionMessage | undefined;
  readonly localTime: LocalTime | undefined;
  readonly audienceKind: "all_friends" | "selected_friends";
  readonly links: OccasionLinks;
  readonly host: MemberSummary;
  readonly hostTimezone: IanaTimezone;
};

function parseTimestampOrThrow(date: Date, label: string, id: string): UtcTimestamp {
  const parsed = utcTimestampFromEpochMs(date.getTime());
  if (!parsed.ok) {
    throw new Error(`Corrupt persisted timestamp ${label}: ${id}`);
  }
  return parsed.value;
}

function parsePlainDateOrThrow(raw: string, id: string): PlainDate {
  const parsed = createPlainDate(raw);
  if (!parsed.ok) {
    throw new Error(`Corrupt persisted occasion_date: ${id}`);
  }
  return parsed.value;
}

function parseTimezoneOrThrow(raw: string, memberId: string): IanaTimezone {
  const parsed = createIanaTimezone(raw);
  if (!parsed.ok) {
    throw new Error(`Corrupt persisted member timezone: ${memberId}`);
  }
  return parsed.value;
}

function parseOptionalUrlOrThrow(
  raw: string | null,
  column: string,
  occasionId: string,
): SafeHttpUrl | undefined {
  if (raw === null) {
    return undefined;
  }
  const parsed = createSafeHttpUrl(raw);
  if (!parsed.ok) {
    throw new Error(`Corrupt persisted URL in occasions.${column}: ${occasionId}`);
  }
  return parsed.value;
}

function hydrateOccasionLifecycle(
  row: Pick<OccasionWithHostRow, "id" | "status" | "pausedAt" | "cancelledAt">,
): OccasionLifecycle {
  if (row.status === "active" && row.pausedAt === null && row.cancelledAt === null) {
    return createActiveOccasionState();
  }
  if (row.status === "paused" && row.pausedAt !== null && row.cancelledAt === null) {
    return createPausedOccasionState(parseTimestampOrThrow(row.pausedAt, "pausedAt", row.id));
  }
  if (row.status === "cancelled" && row.pausedAt === null && row.cancelledAt !== null) {
    return createCancelledOccasionState(
      parseTimestampOrThrow(row.cancelledAt, "cancelledAt", row.id),
    );
  }
  throw new Error(`Corrupt persisted occasion lifecycle: ${row.id}`);
}

function hydrateTargetOccasion(
  row: Pick<
    OccasionWithHostRow,
    | "id"
    | "isDefaultBirthday"
    | "recurrenceKind"
    | "occasionDate"
    | "status"
    | "pausedAt"
    | "cancelledAt"
  >,
): RsvpTargetOccasion {
  const date = parsePlainDateOrThrow(row.occasionDate, row.id);
  const lifecycle = hydrateOccasionLifecycle(row);

  if (row.isDefaultBirthday) {
    if (row.recurrenceKind !== "annual" || lifecycle.status === "cancelled") {
      throw new Error(`Corrupt default birthday occasion row: ${row.id}`);
    }
    return { kind: "default_birthday", date, lifecycle };
  }

  if (row.recurrenceKind === "one_off") {
    if (lifecycle.status === "paused") {
      throw new Error(`Corrupt one_off occasion status: ${row.id}`);
    }
    return { kind: "one_off", date, lifecycle };
  }

  if (row.recurrenceKind === "annual") {
    return { kind: "annual", date, lifecycle };
  }

  throw new Error(`Corrupt occasion recurrence_kind: ${row.id}`);
}

function hydrateOptionalTextFields(
  row: Pick<OccasionWithHostRow, "id" | "message" | "localTime">,
): {
  readonly message: OccasionMessage | undefined;
  readonly localTime: LocalTime | undefined;
} {
  let message: OccasionMessage | undefined;
  if (row.message !== null) {
    const parsedMessage = createOccasionMessage(row.message);
    if (!parsedMessage.ok) {
      throw new Error(`Corrupt persisted occasion message: ${row.id}`);
    }
    message = parsedMessage.value;
  }

  let localTime: LocalTime | undefined;
  if (row.localTime !== null) {
    const parsedTime = createLocalTime(row.localTime);
    if (!parsedTime.ok) {
      throw new Error(`Corrupt persisted occasion local_time: ${row.id}`);
    }
    localTime = parsedTime.value;
  }

  return { message, localTime };
}

function hydrateOccasionContext(row: OccasionWithHostRow): HydratedOccasionContext {
  const id = createOccasionId(row.id);
  const title = createOccasionTitle(row.title);
  if (!id.ok || !title.ok) {
    throw new Error(`Corrupt persisted occasion row: ${row.id}`);
  }
  if (row.audienceKind !== "all_friends" && row.audienceKind !== "selected_friends") {
    throw new Error(`Corrupt persisted audience_kind: ${row.id}`);
  }

  const host = hydrateMemberSummary({
    id: row.hostId,
    handle: row.hostHandle,
    displayName: row.hostDisplayName,
  });
  const hostTimezone = parseTimezoneOrThrow(row.hostTimezone, row.hostId);
  const optional = hydrateOptionalTextFields(row);

  return {
    id: id.value,
    target: hydrateTargetOccasion(row),
    title: title.value,
    message: optional.message,
    localTime: optional.localTime,
    audienceKind: row.audienceKind,
    links: {
      facebookUrl: parseOptionalUrlOrThrow(row.facebookUrl, "facebook_url", row.id),
      websiteUrl: parseOptionalUrlOrThrow(row.websiteUrl, "website_url", row.id),
      googleMapsUrl: parseOptionalUrlOrThrow(row.googleMapsUrl, "google_maps_url", row.id),
      externalSignupUrl: parseOptionalUrlOrThrow(
        row.externalSignupUrl,
        "external_signup_url",
        row.id,
      ),
    },
    host,
    hostTimezone,
  };
}

async function loadOccasionHostId(
  executor: QueryExecutor,
  occasionId: OccasionId,
): Promise<MemberId | undefined> {
  const rows = await executor
    .select({ hostId: occasions.hostId })
    .from(occasions)
    .where(eq(occasions.id, occasionId))
    .limit(1);

  const row = rows[0];
  if (row === undefined) {
    return undefined;
  }
  const hostId = createMemberId(row.hostId);
  if (!hostId.ok) {
    throw new Error(`Corrupt persisted occasions.host_id: ${occasionId}`);
  }
  return hostId.value;
}

async function loadOccasionWithHost(
  executor: QueryExecutor,
  occasionId: OccasionId,
  options: { readonly lockShare?: boolean } = {},
): Promise<HydratedOccasionContext | undefined> {
  const baseQuery = executor
    .select({
      id: occasions.id,
      hostId: occasions.hostId,
      hostHandle: members.handle,
      hostDisplayName: members.displayName,
      hostTimezone: members.timezone,
      title: occasions.title,
      message: occasions.message,
      recurrenceKind: occasions.recurrenceKind,
      isDefaultBirthday: occasions.isDefaultBirthday,
      occasionDate: occasions.occasionDate,
      localTime: occasions.localTime,
      audienceKind: occasions.audienceKind,
      facebookUrl: occasions.facebookUrl,
      websiteUrl: occasions.websiteUrl,
      googleMapsUrl: occasions.googleMapsUrl,
      externalSignupUrl: occasions.externalSignupUrl,
      status: occasions.status,
      pausedAt: occasions.pausedAt,
      cancelledAt: occasions.cancelledAt,
    })
    .from(occasions)
    .innerJoin(members, eq(occasions.hostId, members.id))
    .where(eq(occasions.id, occasionId))
    .limit(1);

  const rows = options.lockShare === true ? await baseQuery.for("share") : await baseQuery;
  const row = rows[0];
  return row === undefined ? undefined : hydrateOccasionContext(row);
}

async function loadMemberSummary(
  executor: QueryExecutor,
  memberId: MemberId,
): Promise<MemberSummary | undefined> {
  const rows = await executor
    .select({
      id: members.id,
      handle: members.handle,
      displayName: members.displayName,
    })
    .from(members)
    .where(eq(members.id, memberId))
    .limit(1);

  const row = rows[0];
  return row === undefined ? undefined : hydrateMemberSummary(row);
}

async function hasAcceptedFriendship(
  executor: QueryExecutor,
  hostId: MemberId,
  memberId: MemberId,
  options: { readonly lockShare?: boolean } = {},
): Promise<boolean> {
  const pair = createMemberPair(hostId, memberId);
  if (!pair.ok) {
    return false;
  }

  const baseQuery = executor
    .select({ id: friendships.id })
    .from(friendships)
    .where(
      and(
        eq(friendships.memberLowId, pair.value.memberLowId),
        eq(friendships.memberHighId, pair.value.memberHighId),
        eq(friendships.status, "accepted"),
      ),
    )
    .limit(1);

  const rows = options.lockShare === true ? await baseQuery.for("share") : await baseQuery;
  return rows.length > 0;
}

async function isInSelectedFriendsInvitees(
  executor: QueryExecutor,
  occasionId: OccasionId,
  memberId: MemberId,
): Promise<boolean> {
  const rows = await executor
    .select({ memberId: occasionInvitees.memberId })
    .from(occasionInvitees)
    .where(
      and(eq(occasionInvitees.occasionId, occasionId), eq(occasionInvitees.memberId, memberId)),
    )
    .limit(1);

  return rows.length > 0;
}

async function loadExistingRsvpResponse(
  executor: QueryExecutor,
  payload: RsvpTokenPayload,
): Promise<RsvpResponse | undefined> {
  const rows = await executor
    .select({ response: rsvps.response })
    .from(rsvps)
    .where(
      and(
        eq(rsvps.occasionId, payload.occasionId),
        eq(rsvps.occurrenceYear, payload.occurrenceYear),
        eq(rsvps.memberId, payload.memberId),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (row === undefined) {
    return undefined;
  }

  const parsed = parseRsvpResponse(row.response);
  if (!parsed.ok) {
    throw new Error(`Corrupt persisted rsvps.response: ${row.response}`);
  }
  return parsed.value;
}

function toOccasionSummary(
  context: HydratedOccasionContext,
  occurrenceYear: OccurrenceYear,
  occurrenceDate: PlainDate,
): RsvpOccasionSummary {
  return {
    id: context.id,
    title: context.title,
    message: context.message,
    occurrenceYear,
    occurrenceDate,
    localTime: context.localTime,
    hostTimezone: context.hostTimezone,
    host: context.host,
    links: context.links,
  };
}

function verifyTokenWithConfiguredSecret(
  secret: RsvpSigningSecret | undefined,
  rawToken: string,
): Result<RsvpTokenPayload, RsvpTokenViewError> {
  if (secret === undefined) {
    return err({ kind: "RSVP_UNCONFIGURED" });
  }
  const verified = verifyRsvpToken(rawToken.trim(), secret);
  if (!verified.ok) {
    return err({ kind: "INVALID_TOKEN" });
  }
  return verified;
}

type ResolvedOpenRsvp = {
  readonly occasionSummary: RsvpOccasionSummary;
  readonly recipient: MemberSummary;
};

async function resolveOpenRsvpContext(
  executor: QueryExecutor,
  payload: RsvpTokenPayload,
  now: UtcTimestamp,
  options: { readonly lockShare?: boolean } = {},
): Promise<Result<ResolvedOpenRsvp, RsvpTokenViewError>> {
  // Lock order when lockShare is enabled: friendships FOR SHARE -> occasions FOR SHARE.
  // Matches `unfriend` (friendships FOR UPDATE -> occasions FOR UPDATE) so concurrent
  // unfriend + RSVP POST serialize cleanly without TOCTOU races or deadlocks.
  let isAcceptedFriend = false;
  if (options.lockShare === true) {
    const hostId = await loadOccasionHostId(executor, payload.occasionId);
    if (hostId === undefined) {
      return err({ kind: "OCCASION_NOT_FOUND" });
    }
    isAcceptedFriend = await hasAcceptedFriendship(executor, hostId, payload.memberId, {
      lockShare: true,
    });
  }

  const context = await loadOccasionWithHost(executor, payload.occasionId, options);
  if (context === undefined) {
    return err({ kind: "OCCASION_NOT_FOUND" });
  }

  const recipient = await loadMemberSummary(executor, payload.memberId);
  if (recipient === undefined) {
    return err({ kind: "RECIPIENT_NOT_FOUND" });
  }

  if (options.lockShare !== true) {
    isAcceptedFriend = await hasAcceptedFriendship(executor, context.host.id, payload.memberId);
  }

  const isInvited =
    isAcceptedFriend &&
    (context.audienceKind === "all_friends" ||
      (await isInSelectedFriendsInvitees(executor, context.id, payload.memberId)));

  const window = evaluateRsvpWindow({
    occasion: context.target,
    occurrenceYear: payload.occurrenceYear,
    hostTimezone: context.hostTimezone,
    now,
    isInvited,
  });

  switch (window.kind) {
    case "not_invited":
      return err({ kind: "NOT_INVITED" });
    case "invalid_occurrence":
      return err({
        kind: "INVALID_OCCURRENCE",
        occasionTitle: context.title,
        host: context.host,
      });
    case "cancelled":
      return err({
        kind: "OCCASION_CANCELLED",
        occasionTitle: context.title,
        host: context.host,
        occurrenceDate: window.occurrenceDate,
      });
    case "expired":
      return err({
        kind: "RSVP_EXPIRED",
        occasionTitle: context.title,
        host: context.host,
        occurrenceDate: window.occurrenceDate,
      });
    case "open":
      return ok({
        occasionSummary: toOccasionSummary(context, payload.occurrenceYear, window.occurrenceDate),
        recipient,
      });
  }
}

async function viewSignedRsvp(
  deps: RsvpServiceDeps,
  rawToken: string,
): Promise<Result<RsvpPageView, RsvpTokenViewError>> {
  const verified = verifyTokenWithConfiguredSecret(deps.rsvpSigningSecret, rawToken);
  if (!verified.ok) {
    return verified;
  }

  const resolved = await resolveOpenRsvpContext(deps.db.db, verified.value, deps.clock.now());
  if (!resolved.ok) {
    return resolved;
  }

  const currentResponse = await loadExistingRsvpResponse(deps.db.db, verified.value);
  return ok({
    occasion: resolved.value.occasionSummary,
    recipient: resolved.value.recipient,
    currentResponse,
  });
}

async function submitSignedRsvp(
  deps: RsvpServiceDeps,
  rawToken: string,
  rawResponse: string,
): Promise<Result<SubmittedRsvpView, SubmitRsvpError>> {
  const verified = verifyTokenWithConfiguredSecret(deps.rsvpSigningSecret, rawToken);
  if (!verified.ok) {
    return verified;
  }

  return deps.db.db.transaction(async (tx) => {
    const now = deps.clock.now();
    const resolved = await resolveOpenRsvpContext(tx, verified.value, now, { lockShare: true });
    if (!resolved.ok) {
      return resolved;
    }

    const parsedResponse = parseRsvpResponse(rawResponse);
    if (!parsedResponse.ok) {
      const currentResponse = await loadExistingRsvpResponse(tx, verified.value);
      return err({
        kind: "INVALID_RESPONSE" as const,
        page: {
          occasion: resolved.value.occasionSummary,
          recipient: resolved.value.recipient,
          currentResponse,
        },
      });
    }

    const nowDate = new Date(toEpochMs(now));
    await tx
      .insert(rsvps)
      .values({
        id: generateRsvpId(),
        occasionId: verified.value.occasionId,
        occurrenceYear: verified.value.occurrenceYear,
        memberId: verified.value.memberId,
        response: parsedResponse.value,
        createdAt: nowDate,
        updatedAt: nowDate,
      })
      .onConflictDoUpdate({
        target: [rsvps.occasionId, rsvps.occurrenceYear, rsvps.memberId],
        set: {
          response: parsedResponse.value,
          updatedAt: nowDate,
        },
      });

    return ok({
      occasion: resolved.value.occasionSummary,
      recipient: resolved.value.recipient,
      currentResponse: parsedResponse.value,
    });
  });
}

function parseOptionalYearQuery(
  rawYear: string | undefined,
): Result<OccurrenceYear | undefined, "INVALID_OCCURRENCE_YEAR"> {
  if (rawYear === undefined) {
    return ok(undefined);
  }
  const trimmed = rawYear.trim();
  if (!/^\d+$/.test(trimmed)) {
    return err("INVALID_OCCURRENCE_YEAR");
  }
  const parsed = createOccurrenceYear(Number(trimmed));
  if (!parsed.ok) {
    return err("INVALID_OCCURRENCE_YEAR");
  }
  return parsed;
}

async function loadAcceptedFriendIds(
  executor: QueryExecutor,
  hostId: MemberId,
): Promise<readonly MemberId[]> {
  const rows = await executor
    .select({
      memberLowId: friendships.memberLowId,
      memberHighId: friendships.memberHighId,
    })
    .from(friendships)
    .where(
      and(
        eq(friendships.status, "accepted"),
        or(eq(friendships.memberLowId, hostId), eq(friendships.memberHighId, hostId)),
      ),
    );

  const friendIds: MemberId[] = [];
  for (const row of rows) {
    const peerRaw = row.memberLowId === hostId ? row.memberHighId : row.memberLowId;
    const peerId = createMemberId(peerRaw);
    if (!peerId.ok) {
      throw new Error(`Corrupt persisted friendship peer ID: ${peerRaw}`);
    }
    friendIds.push(peerId.value);
  }
  return friendIds;
}

async function loadMembersByIds(
  executor: QueryExecutor,
  memberIds: readonly MemberId[],
): Promise<readonly RsvpBreakdownMember[]> {
  if (memberIds.length === 0) {
    return [];
  }

  const rows = await executor
    .select({
      id: members.id,
      handle: members.handle,
      displayName: members.displayName,
    })
    .from(members)
    .where(inArray(members.id, [...memberIds]));

  return rows.map((row) => hydrateMemberSummary(row));
}

async function loadCurrentAudienceMemberIds(
  executor: QueryExecutor,
  context: HydratedOccasionContext,
): Promise<readonly MemberId[]> {
  const acceptedFriendIds = await loadAcceptedFriendIds(executor, context.host.id);
  if (acceptedFriendIds.length === 0 || context.audienceKind === "all_friends") {
    return acceptedFriendIds;
  }

  const acceptedSet = new Set<MemberId>(acceptedFriendIds);
  const inviteeRows = await executor
    .select({ memberId: occasionInvitees.memberId })
    .from(occasionInvitees)
    .where(eq(occasionInvitees.occasionId, context.id));

  const eligibleIds: MemberId[] = [];
  for (const row of inviteeRows) {
    const parsedId = createMemberId(row.memberId);
    if (!parsedId.ok) {
      throw new Error(`Corrupt persisted occasion_invitees.member_id: ${row.memberId}`);
    }
    if (acceptedSet.has(parsedId.value)) {
      eligibleIds.push(parsedId.value);
    }
  }

  return eligibleIds;
}

async function loadHistoricalParticipantMembers(
  executor: QueryExecutor,
  context: HydratedOccasionContext,
  occurrenceYear: OccurrenceYear,
  responses: readonly RsvpBreakdownResponseRecord[],
): Promise<readonly RsvpBreakdownMember[]> {
  const [dispatchRows, currentAudienceIds] = await Promise.all([
    executor
      .select({ recipientMemberId: occasionReminderDispatches.recipientMemberId })
      .from(occasionReminderDispatches)
      .where(
        and(
          eq(occasionReminderDispatches.occasionId, context.id),
          eq(occasionReminderDispatches.occurrenceYear, occurrenceYear),
          eq(occasionReminderDispatches.status, "sent"),
        ),
      ),
    loadCurrentAudienceMemberIds(executor, context),
  ]);

  const currentAudienceSet = new Set<MemberId>(currentAudienceIds);
  const uniqueIds = new Set<MemberId>();
  for (const response of responses) {
    uniqueIds.add(response.memberId);
  }
  for (const row of dispatchRows) {
    const parsedId = createMemberId(row.recipientMemberId);
    if (!parsedId.ok) {
      throw new Error(
        `Corrupt persisted occasion_reminder_dispatches.recipient_member_id: ${row.recipientMemberId}`,
      );
    }
    if (currentAudienceSet.has(parsedId.value)) {
      uniqueIds.add(parsedId.value);
    }
  }

  return loadMembersByIds(executor, [...uniqueIds]);
}

async function loadOccurrenceRsvpResponses(
  executor: QueryExecutor,
  occasionId: OccasionId,
  occurrenceYear: OccurrenceYear,
): Promise<readonly RsvpBreakdownResponseRecord[]> {
  const rows = await executor
    .select({
      id: rsvps.id,
      memberId: rsvps.memberId,
      response: rsvps.response,
      updatedAt: rsvps.updatedAt,
    })
    .from(rsvps)
    .where(and(eq(rsvps.occasionId, occasionId), eq(rsvps.occurrenceYear, occurrenceYear)));

  return rows.map((row) => {
    const memberId = createMemberId(row.memberId);
    const response = parseRsvpResponse(row.response);
    if (!memberId.ok || !response.ok) {
      throw new Error(`Corrupt persisted rsvps row: ${row.id}`);
    }
    return {
      memberId: memberId.value,
      response: response.value,
      respondedAt: parseTimestampOrThrow(row.updatedAt, "rsvps.updatedAt", row.id),
    };
  });
}

function resolveTargetBreakdownYear(
  context: HydratedOccasionContext,
  explicitYear: OccurrenceYear | undefined,
  now: UtcTimestamp,
): Result<OccurrenceYear, "INVALID_OCCURRENCE_YEAR"> {
  if (explicitYear !== undefined) {
    return ok(explicitYear);
  }
  const defaultYear = resolveDefaultBreakdownYear(context.target, context.hostTimezone, now);
  return defaultYear.ok ? defaultYear : err("INVALID_OCCURRENCE_YEAR");
}

async function getHostRsvpBreakdown(
  deps: RsvpServiceDeps,
  actorId: MemberId,
  rawOccasionId: string,
  rawOccurrenceYear?: string,
): Promise<Result<RsvpBreakdown, GetRsvpBreakdownError>> {
  const occasionIdResult = createOccasionId(rawOccasionId);
  if (!occasionIdResult.ok) {
    return err({ kind: "INVALID_OCCASION_ID", code: occasionIdResult.error });
  }

  const parsedYearResult = parseOptionalYearQuery(rawOccurrenceYear);
  if (!parsedYearResult.ok) {
    return err({ kind: "INVALID_OCCURRENCE_YEAR", code: parsedYearResult.error });
  }

  const context = await loadOccasionWithHost(deps.db.db, occasionIdResult.value);
  if (context === undefined) {
    return err({ kind: "OCCASION_NOT_FOUND" });
  }
  if (context.host.id !== actorId) {
    return err({ kind: "FORBIDDEN" });
  }

  const now = deps.clock.now();
  const targetYearResult = resolveTargetBreakdownYear(context, parsedYearResult.value, now);
  if (!targetYearResult.ok) {
    return err({ kind: "INVALID_OCCURRENCE_YEAR", code: targetYearResult.error });
  }
  const occurrenceYear = targetYearResult.value;

  const occurrenceDateResult = resolveOccurrenceDateForYear(context.target, occurrenceYear);
  if (!occurrenceDateResult.ok) {
    return err({ kind: "INVALID_OCCURRENCE_YEAR", code: occurrenceDateResult.error });
  }
  const occurrenceDate = occurrenceDateResult.value;

  const responses = await loadOccurrenceRsvpResponses(deps.db.db, context.id, occurrenceYear);
  const participants = isOccurrenceUpcomingForAudience(
    context.target,
    occurrenceDate,
    context.hostTimezone,
    now,
  )
    ? await loadMembersByIds(deps.db.db, await loadCurrentAudienceMemberIds(deps.db.db, context))
    : await loadHistoricalParticipantMembers(deps.db.db, context, occurrenceYear, responses);

  return ok(
    buildRsvpBreakdown({
      occasionId: context.id,
      occurrenceYear,
      occurrenceDate,
      participants,
      responses,
    }),
  );
}

function parsePersistedRsvpIdAndYear(
  rawId: string,
  rawYear: number,
): { readonly id: RsvpId; readonly occurrenceYear: OccurrenceYear } {
  const rsvpId = createRsvpId(rawId);
  const occurrenceYear = createOccurrenceYear(rawYear);
  if (!rsvpId.ok || !occurrenceYear.ok) {
    throw new Error(`Corrupt persisted rsvps row: ${rawId}`);
  }
  return { id: rsvpId.value, occurrenceYear: occurrenceYear.value };
}

export async function pruneRemovedInviteeUpcomingRsvpsInTx(
  tx: DatabaseTransaction,
  occasion: Pick<RsvpTargetOccasion, "kind" | "date" | "lifecycle"> & { readonly id: OccasionId },
  retainedInviteeIds: ReadonlySet<MemberId>,
  todayInHostTimezone: PlainDate,
): Promise<void> {
  if (occasion.lifecycle.status === "cancelled") {
    return;
  }

  const rows = await tx
    .select({
      id: rsvps.id,
      memberId: rsvps.memberId,
      occurrenceYear: rsvps.occurrenceYear,
    })
    .from(rsvps)
    .where(eq(rsvps.occasionId, occasion.id));

  const idsToDelete: RsvpId[] = [];
  for (const row of rows) {
    const memberId = createMemberId(row.memberId);
    if (!memberId.ok) {
      throw new Error(`Corrupt persisted rsvps.member_id: ${row.id}`);
    }
    if (retainedInviteeIds.has(memberId.value)) {
      continue;
    }

    const parsed = parsePersistedRsvpIdAndYear(row.id, row.occurrenceYear);
    const dateResult = resolveOccurrenceDateForYear(occasion, parsed.occurrenceYear);
    if (dateResult.ok && dateResult.value >= todayInHostTimezone) {
      idsToDelete.push(parsed.id);
    }
  }

  if (idsToDelete.length > 0) {
    await tx.delete(rsvps).where(inArray(rsvps.id, idsToDelete));
  }
}

async function deleteUpcomingRsvpsForPairDirectionInTx(
  tx: DatabaseTransaction,
  hostId: MemberId,
  inviteeId: MemberId,
  todayInHostTimezone: PlainDate,
): Promise<void> {
  const rows = await tx
    .select({
      rsvpId: rsvps.id,
      occurrenceYear: rsvps.occurrenceYear,
      occasionId: occasions.id,
      recurrenceKind: occasions.recurrenceKind,
      isDefaultBirthday: occasions.isDefaultBirthday,
      occasionDate: occasions.occasionDate,
      status: occasions.status,
      pausedAt: occasions.pausedAt,
      cancelledAt: occasions.cancelledAt,
    })
    .from(rsvps)
    .innerJoin(occasions, eq(rsvps.occasionId, occasions.id))
    .where(
      and(
        eq(occasions.hostId, hostId),
        eq(rsvps.memberId, inviteeId),
        ne(occasions.status, "cancelled"),
      ),
    );

  const idsToDelete: RsvpId[] = [];
  for (const row of rows) {
    const parsed = parsePersistedRsvpIdAndYear(row.rsvpId, row.occurrenceYear);
    const target = hydrateTargetOccasion({
      id: row.occasionId,
      isDefaultBirthday: row.isDefaultBirthday,
      recurrenceKind: row.recurrenceKind,
      occasionDate: row.occasionDate,
      status: row.status,
      pausedAt: row.pausedAt,
      cancelledAt: row.cancelledAt,
    });
    const dateResult = resolveOccurrenceDateForYear(target, parsed.occurrenceYear);
    if (dateResult.ok && dateResult.value >= todayInHostTimezone) {
      idsToDelete.push(parsed.id);
    }
  }

  if (idsToDelete.length > 0) {
    await tx.delete(rsvps).where(inArray(rsvps.id, idsToDelete));
  }
}

export function createRsvpUnfriendCleanupHook(deps: {
  readonly clock: Clock;
}): UnfriendCleanupHook {
  return async (tx, friendship) => {
    const { memberLowId, memberHighId } = friendship.pair;
    const now = deps.clock.now();

    const memberRows = await tx
      .select({ id: members.id, timezone: members.timezone })
      .from(members)
      .where(inArray(members.id, [memberLowId, memberHighId]));

    const timezonesById = new Map<MemberId, IanaTimezone>();
    for (const row of memberRows) {
      const memberId = createMemberId(row.id);
      if (!memberId.ok) {
        throw new Error(`Corrupt persisted member id during RSVP unfriend cleanup: ${row.id}`);
      }
      timezonesById.set(memberId.value, parseTimezoneOrThrow(row.timezone, row.id));
    }

    const lowTimezone = timezonesById.get(memberLowId);
    const highTimezone = timezonesById.get(memberHighId);
    if (lowTimezone === undefined || highTimezone === undefined) {
      throw new Error(`Missing member timezone while cleaning up RSVPs for ${friendship.id}`);
    }

    await deleteUpcomingRsvpsForPairDirectionInTx(
      tx,
      memberLowId,
      memberHighId,
      toPlainDateInTimezone(now, lowTimezone),
    );
    await deleteUpcomingRsvpsForPairDirectionInTx(
      tx,
      memberHighId,
      memberLowId,
      toPlainDateInTimezone(now, highTimezone),
    );

    return undefined;
  };
}

export function createRsvpService(deps: RsvpServiceDeps): RsvpService {
  return {
    viewSignedRsvp: (rawToken) => viewSignedRsvp(deps, rawToken),
    submitSignedRsvp: (rawToken, rawResponse) => submitSignedRsvp(deps, rawToken, rawResponse),
    getHostRsvpBreakdown: (actorId, rawOccasionId, rawOccurrenceYear) =>
      getHostRsvpBreakdown(deps, actorId, rawOccasionId, rawOccurrenceYear),
  };
}
