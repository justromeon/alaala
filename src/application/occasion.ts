import { and, asc, desc, eq, gte, inArray, ne, or } from "drizzle-orm";
import { createMemberId, type MemberId, type MemberIdError } from "../domain/member";
import {
  cancelOccasion as cancelOccasionDomain,
  createActiveOccasionState,
  createAnnualRecurrence,
  createCancelledOccasionState,
  createLeadDays,
  createOccasion as createOccasionDomain,
  createOccasionId,
  createOccasionMessage,
  createOccasionTitle,
  createOneOffRecurrence,
  createPausedOccasionState,
  createSafeHttpUrl,
  createSelectedFriendsAudience,
  generateOccasionId,
  parseOptionalOccasionMessage,
  parseOptionalSafeHttpUrl,
  pauseOccasion as pauseOccasionDomain,
  resumeOccasion as resumeOccasionDomain,
  updateOccasion as updateOccasionDomain,
  validateDeleteOccasion,
  type ConfigurableOccasionAudience,
  type LeadDays,
  type LeadDaysError,
  type Occasion,
  type OccasionAudience,
  type OccasionId,
  type OccasionIdError,
  type OccasionLifecycle,
  type OccasionLinks,
  type OccasionMessage,
  type OccasionPatch,
  type OccasionRecurrence,
  type OccasionTitle,
  type OccasionTitleError,
  type OptionalFieldPatch,
  type OptionalOccasionMessageError,
  type OptionalSafeHttpUrlError,
  type SafeHttpUrl,
  type SelectedFriendsAudienceError,
} from "../domain/occasion";
import type { DatabaseClient, DatabaseTransaction } from "../infrastructure/db/client";
import {
  friendships,
  members,
  occasionInvitees,
  occasionReminderDispatches,
  occasions,
} from "../infrastructure/db/schema";
import { fromArray, type NonEmptyArray } from "../shared/non-empty";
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
  type LocalTimeError,
  type PlainDate,
  type PlainDateError,
  type UtcTimestamp,
} from "../shared/time";
import { hydrateMemberSummary, type MemberSummary, type UnfriendCleanupHook } from "./friendship";
import type { Clock } from "./ports";

export type OccasionAudienceView =
  | { readonly kind: "all_friends" }
  | { readonly kind: "selected_friends"; readonly invitees: readonly MemberSummary[] };

export type OccasionView = {
  readonly occasion: Occasion;
  readonly audienceView: OccasionAudienceView;
};

export type OccasionLinksInput = {
  readonly facebookUrl?: string | null | undefined;
  readonly websiteUrl?: string | null | undefined;
  readonly googleMapsUrl?: string | null | undefined;
  readonly externalSignupUrl?: string | null | undefined;
};

export type OccasionAudienceInput =
  | { readonly kind: "all_friends" }
  | { readonly kind: "selected_friends"; readonly inviteeIds: readonly string[] };

export type CreateOccasionCommand = {
  readonly title: string;
  readonly message?: string | null | undefined;
  readonly recurrence: "one_off" | "annual";
  readonly date: string;
  readonly localTime?: string | null | undefined;
  readonly leadDays: number;
  readonly audience: OccasionAudienceInput;
  readonly links?: OccasionLinksInput | undefined;
};

export type UpdateOccasionCommand = {
  readonly title?: string | undefined;
  readonly message?: string | null | undefined;
  readonly recurrence?: "one_off" | "annual" | undefined;
  readonly date?: string | undefined;
  readonly localTime?: string | null | undefined;
  readonly leadDays?: number | undefined;
  readonly audience?: OccasionAudienceInput | undefined;
  readonly links?: OccasionLinksInput | undefined;
};

export type OccasionFieldValidationError =
  | { readonly field: "body"; readonly code: "EMPTY_UPDATE" }
  | { readonly field: "title"; readonly code: OccasionTitleError }
  | { readonly field: "message"; readonly code: OptionalOccasionMessageError }
  | { readonly field: "date"; readonly code: PlainDateError }
  | { readonly field: "localTime"; readonly code: LocalTimeError }
  | { readonly field: "leadDays"; readonly code: LeadDaysError }
  | { readonly field: "links.facebookUrl"; readonly code: OptionalSafeHttpUrlError }
  | { readonly field: "links.websiteUrl"; readonly code: OptionalSafeHttpUrlError }
  | { readonly field: "links.googleMapsUrl"; readonly code: OptionalSafeHttpUrlError }
  | { readonly field: "links.externalSignupUrl"; readonly code: OptionalSafeHttpUrlError }
  | {
      readonly field: "audience.inviteeIds";
      readonly code: SelectedFriendsAudienceError | MemberIdError;
    };

export type CreateOccasionError = {
  readonly kind: "VALIDATION_FAILED";
  readonly fields: NonEmptyArray<OccasionFieldValidationError>;
};

export type GetOccasionError =
  | { readonly kind: "INVALID_OCCASION_ID"; readonly code: OccasionIdError }
  | { readonly kind: "OCCASION_NOT_FOUND" };

export type UpdateOccasionError =
  | { readonly kind: "INVALID_OCCASION_ID"; readonly code: OccasionIdError }
  | {
      readonly kind: "VALIDATION_FAILED";
      readonly fields: NonEmptyArray<OccasionFieldValidationError>;
    }
  | { readonly kind: "OCCASION_NOT_FOUND" }
  | { readonly kind: "OCCASION_CANCELLED" }
  | { readonly kind: "DEFAULT_BIRTHDAY_MUST_BE_ANNUAL" }
  | { readonly kind: "DEFAULT_BIRTHDAY_DATE_MANAGED_BY_PROFILE" }
  | { readonly kind: "PAUSED_OCCASION_MUST_BE_ANNUAL" };

export type PauseOccasionServiceError =
  | { readonly kind: "INVALID_OCCASION_ID"; readonly code: OccasionIdError }
  | { readonly kind: "OCCASION_NOT_FOUND" }
  | { readonly kind: "ONLY_ANNUAL_CAN_BE_PAUSED" }
  | { readonly kind: "ALREADY_PAUSED" }
  | { readonly kind: "OCCASION_CANCELLED" };

export type ResumeOccasionServiceError =
  | { readonly kind: "INVALID_OCCASION_ID"; readonly code: OccasionIdError }
  | { readonly kind: "OCCASION_NOT_FOUND" }
  | { readonly kind: "ONLY_ANNUAL_CAN_BE_RESUMED" }
  | { readonly kind: "NOT_PAUSED" }
  | { readonly kind: "OCCASION_CANCELLED" };

export type CancelOccasionServiceError =
  | { readonly kind: "INVALID_OCCASION_ID"; readonly code: OccasionIdError }
  | { readonly kind: "OCCASION_NOT_FOUND" }
  | { readonly kind: "DEFAULT_BIRTHDAY_CANNOT_BE_CANCELLED" }
  | { readonly kind: "ALREADY_CANCELLED" };

export type DeleteOccasionServiceError =
  | { readonly kind: "INVALID_OCCASION_ID"; readonly code: OccasionIdError }
  | { readonly kind: "OCCASION_NOT_FOUND" }
  | { readonly kind: "DEFAULT_BIRTHDAY_CANNOT_BE_DELETED" }
  | { readonly kind: "OCCASION_HAS_SENT_REMINDERS" };

export type OccasionServiceDeps = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
};

export type OccasionService = {
  readonly createOccasion: (
    hostId: MemberId,
    input: CreateOccasionCommand,
  ) => Promise<Result<OccasionView, CreateOccasionError>>;
  readonly listOccasions: (hostId: MemberId) => Promise<readonly OccasionView[]>;
  readonly getOccasion: (
    hostId: MemberId,
    rawOccasionId: string,
  ) => Promise<Result<OccasionView, GetOccasionError>>;
  readonly updateOccasion: (
    hostId: MemberId,
    rawOccasionId: string,
    input: UpdateOccasionCommand,
  ) => Promise<Result<OccasionView, UpdateOccasionError>>;
  readonly pauseOccasion: (
    hostId: MemberId,
    rawOccasionId: string,
  ) => Promise<Result<OccasionView, PauseOccasionServiceError>>;
  readonly resumeOccasion: (
    hostId: MemberId,
    rawOccasionId: string,
  ) => Promise<Result<OccasionView, ResumeOccasionServiceError>>;
  readonly cancelOccasion: (
    hostId: MemberId,
    rawOccasionId: string,
  ) => Promise<Result<OccasionView, CancelOccasionServiceError>>;
  readonly deleteOccasion: (
    hostId: MemberId,
    rawOccasionId: string,
  ) => Promise<Result<OccasionId, DeleteOccasionServiceError>>;
};

type OccasionRow = typeof occasions.$inferSelect;

type ParsedAudienceInput =
  | { readonly kind: "all_friends" }
  | { readonly kind: "selected_friends"; readonly inviteeIds: readonly MemberId[] };

type LinksPatch = {
  readonly facebookUrl?: OptionalFieldPatch<SafeHttpUrl>;
  readonly websiteUrl?: OptionalFieldPatch<SafeHttpUrl>;
  readonly googleMapsUrl?: OptionalFieldPatch<SafeHttpUrl>;
  readonly externalSignupUrl?: OptionalFieldPatch<SafeHttpUrl>;
};

type ParsedCreateInput = {
  readonly title: OccasionTitle;
  readonly message: OccasionMessage | undefined;
  readonly recurrence: "one_off" | "annual";
  readonly date: PlainDate;
  readonly localTime: LocalTime | undefined;
  readonly leadDays: LeadDays;
  readonly audience: ParsedAudienceInput;
  readonly links: OccasionLinks;
};

type ParsedUpdateInput = {
  readonly title: OccasionTitle | undefined;
  readonly message: OptionalFieldPatch<OccasionMessage> | undefined;
  readonly recurrence: "one_off" | "annual" | undefined;
  readonly date: PlainDate | undefined;
  readonly localTime: OptionalFieldPatch<LocalTime> | undefined;
  readonly leadDays: LeadDays | undefined;
  readonly audience: ParsedAudienceInput | undefined;
  readonly links: LinksPatch | undefined;
};

function dateToUtcTimestamp(date: Date, columnName: string): UtcTimestamp {
  const parsed = utcTimestampFromEpochMs(date.getTime());
  if (!parsed.ok) {
    throw new Error(`Corrupt timestamp in occasions.${columnName}`);
  }
  return parsed.value;
}

function parsePersistedUrl(
  raw: string | null,
  column: string,
  rowId: string,
): SafeHttpUrl | undefined {
  if (raw === null) {
    return undefined;
  }
  const parsed = createSafeHttpUrl(raw);
  if (!parsed.ok) {
    throw new Error(`Corrupt persisted URL in occasions.${column}: ${rowId}`);
  }
  return parsed.value;
}

function hydrateOccasionLifecycle(row: OccasionRow): OccasionLifecycle {
  switch (row.status) {
    case "active":
      return createActiveOccasionState();
    case "paused":
      if (row.pausedAt === null) {
        throw new Error(`Corrupt paused occasion missing paused_at: ${row.id}`);
      }
      return createPausedOccasionState(dateToUtcTimestamp(row.pausedAt, "paused_at"));
    case "cancelled":
      if (row.cancelledAt === null) {
        throw new Error(`Corrupt cancelled occasion missing cancelled_at: ${row.id}`);
      }
      return createCancelledOccasionState(dateToUtcTimestamp(row.cancelledAt, "cancelled_at"));
    default:
      throw new Error(`Corrupt persisted occasion status: ${row.id} (${row.status})`);
  }
}

function hydrateOccasionRecurrence(row: OccasionRow, date: PlainDate): OccasionRecurrence {
  switch (row.recurrenceKind) {
    case "one_off":
      if (row.isDefaultBirthday) {
        throw new Error(`Corrupt default birthday with one_off recurrence: ${row.id}`);
      }
      return createOneOffRecurrence(date);
    case "annual":
      return { kind: "annual", date, isDefaultBirthday: row.isDefaultBirthday };
    default:
      throw new Error(`Corrupt persisted recurrence kind: ${row.id} (${row.recurrenceKind})`);
  }
}

function hydrateOccasionAudience(
  row: OccasionRow,
  inviteeIds: readonly MemberId[],
): OccasionAudience {
  switch (row.audienceKind) {
    case "all_friends":
      return { kind: "all_friends" };
    case "selected_friends": {
      const nonEmptyIds = fromArray(inviteeIds);
      return nonEmptyIds !== undefined
        ? { kind: "selected_friends", inviteeIds: nonEmptyIds }
        : { kind: "selected_friends_depleted" };
    }
    default:
      throw new Error(`Corrupt persisted audience kind: ${row.id} (${row.audienceKind})`);
  }
}

function hydrateOccasion(row: OccasionRow, inviteeIds: readonly MemberId[]): Occasion {
  const id = createOccasionId(row.id);
  const hostId = createMemberId(row.hostId);
  const title = createOccasionTitle(row.title);
  const date = createPlainDate(row.occasionDate);
  const leadDays = createLeadDays(row.leadDays);

  if (!id.ok || !hostId.ok || !title.ok || !date.ok || !leadDays.ok) {
    throw new Error(`Corrupt persisted occasion row: ${row.id}`);
  }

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

  return {
    id: id.value,
    hostId: hostId.value,
    title: title.value,
    message,
    recurrence: hydrateOccasionRecurrence(row, date.value),
    localTime,
    leadDays: leadDays.value,
    audience: hydrateOccasionAudience(row, inviteeIds),
    links: {
      facebookUrl: parsePersistedUrl(row.facebookUrl, "facebook_url", row.id),
      websiteUrl: parsePersistedUrl(row.websiteUrl, "website_url", row.id),
      googleMapsUrl: parsePersistedUrl(row.googleMapsUrl, "google_maps_url", row.id),
      externalSignupUrl: parsePersistedUrl(row.externalSignupUrl, "external_signup_url", row.id),
    },
    lifecycle: hydrateOccasionLifecycle(row),
    createdAt: dateToUtcTimestamp(row.createdAt, "created_at"),
    updatedAt: dateToUtcTimestamp(row.updatedAt, "updated_at"),
  };
}

function collectField<TValue, TCode>(
  result: Result<TValue, TCode>,
  toError: (code: TCode) => OccasionFieldValidationError,
  errors: OccasionFieldValidationError[],
): TValue | undefined {
  if (!result.ok) {
    errors.push(toError(result.error));
    return undefined;
  }
  return result.value;
}

function parseOptionalLocalTime(
  raw: string | null | undefined,
): Result<LocalTime | undefined, LocalTimeError> {
  if (raw === undefined || raw === null) {
    return ok(undefined);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return ok(undefined);
  }
  return createLocalTime(trimmed);
}

function parseAudienceInput(
  raw: OccasionAudienceInput,
  errors: OccasionFieldValidationError[],
): ParsedAudienceInput | undefined {
  switch (raw.kind) {
    case "all_friends":
      return { kind: "all_friends" };
    case "selected_friends": {
      if (raw.inviteeIds.length === 0) {
        errors.push({ field: "audience.inviteeIds", code: "EMPTY_INVITEES" });
        return undefined;
      }
      const parsedIds: MemberId[] = [];
      for (const rawId of raw.inviteeIds) {
        const parsed = createMemberId(rawId);
        if (!parsed.ok) {
          errors.push({ field: "audience.inviteeIds", code: parsed.error });
          return undefined;
        }
        parsedIds.push(parsed.value);
      }
      return { kind: "selected_friends", inviteeIds: parsedIds };
    }
  }
}

function parseCreateLinks(
  raw: OccasionLinksInput | undefined,
  errors: OccasionFieldValidationError[],
): OccasionLinks {
  return {
    facebookUrl: collectField(
      parseOptionalSafeHttpUrl(raw?.facebookUrl),
      (code) => ({ field: "links.facebookUrl", code }),
      errors,
    ),
    websiteUrl: collectField(
      parseOptionalSafeHttpUrl(raw?.websiteUrl),
      (code) => ({ field: "links.websiteUrl", code }),
      errors,
    ),
    googleMapsUrl: collectField(
      parseOptionalSafeHttpUrl(raw?.googleMapsUrl),
      (code) => ({ field: "links.googleMapsUrl", code }),
      errors,
    ),
    externalSignupUrl: collectField(
      parseOptionalSafeHttpUrl(raw?.externalSignupUrl),
      (code) => ({ field: "links.externalSignupUrl", code }),
      errors,
    ),
  };
}

function parseCreateInput(
  input: CreateOccasionCommand,
): Result<ParsedCreateInput, CreateOccasionError> {
  const errors: OccasionFieldValidationError[] = [];

  const title = collectField(
    createOccasionTitle(input.title),
    (code) => ({ field: "title", code }),
    errors,
  );
  const message = collectField(
    parseOptionalOccasionMessage(input.message),
    (code) => ({ field: "message", code }),
    errors,
  );
  const date = collectField(
    createPlainDate(input.date),
    (code) => ({ field: "date", code }),
    errors,
  );
  const localTime = collectField(
    parseOptionalLocalTime(input.localTime),
    (code) => ({ field: "localTime", code }),
    errors,
  );
  const leadDays = collectField(
    createLeadDays(input.leadDays),
    (code) => ({ field: "leadDays", code }),
    errors,
  );
  const audience = parseAudienceInput(input.audience, errors);
  const links = parseCreateLinks(input.links, errors);

  const nonEmptyErrors = fromArray(errors);
  if (nonEmptyErrors !== undefined) {
    return err({ kind: "VALIDATION_FAILED", fields: nonEmptyErrors });
  }

  if (
    title === undefined ||
    date === undefined ||
    leadDays === undefined ||
    audience === undefined
  ) {
    throw new Error("Occasion validation failed without recording a field error");
  }

  return ok({
    title,
    message,
    recurrence: input.recurrence,
    date,
    localTime,
    leadDays,
    audience,
    links,
  });
}

function toOptionalFieldPatch<T>(value: T | undefined): OptionalFieldPatch<T> {
  return value === undefined ? { kind: "clear" } : { kind: "set", value };
}

function hasAnyLinkKey(links: OccasionLinksInput | undefined): boolean {
  if (links === undefined) {
    return false;
  }
  return (
    links.facebookUrl !== undefined ||
    links.websiteUrl !== undefined ||
    links.googleMapsUrl !== undefined ||
    links.externalSignupUrl !== undefined
  );
}

function parseLinkPatchField(
  raw: string | null | undefined,
  field:
    "links.facebookUrl" | "links.websiteUrl" | "links.googleMapsUrl" | "links.externalSignupUrl",
  errors: OccasionFieldValidationError[],
): OptionalFieldPatch<SafeHttpUrl> | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parsed = parseOptionalSafeHttpUrl(raw);
  if (!parsed.ok) {
    errors.push({ field, code: parsed.error });
    return undefined;
  }
  return toOptionalFieldPatch(parsed.value);
}

function parseLinksPatch(
  raw: OccasionLinksInput | undefined,
  errors: OccasionFieldValidationError[],
): LinksPatch | undefined {
  if (!hasAnyLinkKey(raw)) {
    return undefined;
  }

  const facebookUrl = parseLinkPatchField(raw?.facebookUrl, "links.facebookUrl", errors);
  const websiteUrl = parseLinkPatchField(raw?.websiteUrl, "links.websiteUrl", errors);
  const googleMapsUrl = parseLinkPatchField(raw?.googleMapsUrl, "links.googleMapsUrl", errors);
  const externalSignupUrl = parseLinkPatchField(
    raw?.externalSignupUrl,
    "links.externalSignupUrl",
    errors,
  );

  return {
    ...(facebookUrl !== undefined ? { facebookUrl } : {}),
    ...(websiteUrl !== undefined ? { websiteUrl } : {}),
    ...(googleMapsUrl !== undefined ? { googleMapsUrl } : {}),
    ...(externalSignupUrl !== undefined ? { externalSignupUrl } : {}),
  };
}

function isUpdateCommandEmpty(input: UpdateOccasionCommand): boolean {
  return (
    input.title === undefined &&
    input.message === undefined &&
    input.recurrence === undefined &&
    input.date === undefined &&
    input.localTime === undefined &&
    input.leadDays === undefined &&
    input.audience === undefined &&
    !hasAnyLinkKey(input.links)
  );
}

function parseUpdateInput(input: UpdateOccasionCommand): Result<
  ParsedUpdateInput,
  {
    readonly kind: "VALIDATION_FAILED";
    readonly fields: NonEmptyArray<OccasionFieldValidationError>;
  }
> {
  if (isUpdateCommandEmpty(input)) {
    return err({
      kind: "VALIDATION_FAILED",
      fields: [{ field: "body", code: "EMPTY_UPDATE" }],
    });
  }

  const errors: OccasionFieldValidationError[] = [];

  const title =
    input.title === undefined
      ? undefined
      : collectField(
          createOccasionTitle(input.title),
          (code) => ({ field: "title", code }),
          errors,
        );

  let message: OptionalFieldPatch<OccasionMessage> | undefined;
  if (input.message !== undefined) {
    const parsedMessage = parseOptionalOccasionMessage(input.message);
    if (!parsedMessage.ok) {
      errors.push({ field: "message", code: parsedMessage.error });
    } else {
      message = toOptionalFieldPatch(parsedMessage.value);
    }
  }

  const date =
    input.date === undefined
      ? undefined
      : collectField(createPlainDate(input.date), (code) => ({ field: "date", code }), errors);

  let localTime: OptionalFieldPatch<LocalTime> | undefined;
  if (input.localTime !== undefined) {
    const parsedTime = parseOptionalLocalTime(input.localTime);
    if (!parsedTime.ok) {
      errors.push({ field: "localTime", code: parsedTime.error });
    } else {
      localTime = toOptionalFieldPatch(parsedTime.value);
    }
  }

  const leadDays =
    input.leadDays === undefined
      ? undefined
      : collectField(
          createLeadDays(input.leadDays),
          (code) => ({ field: "leadDays", code }),
          errors,
        );

  const audience =
    input.audience === undefined ? undefined : parseAudienceInput(input.audience, errors);
  const links = parseLinksPatch(input.links, errors);

  const nonEmptyErrors = fromArray(errors);
  if (nonEmptyErrors !== undefined) {
    return err({ kind: "VALIDATION_FAILED", fields: nonEmptyErrors });
  }

  return ok({
    title,
    message,
    recurrence: input.recurrence,
    date,
    localTime,
    leadDays,
    audience,
    links,
  });
}

function applyOptionalPatch<T>(
  current: T | undefined,
  patch: OptionalFieldPatch<T> | undefined,
): T | undefined {
  if (patch === undefined) {
    return current;
  }
  switch (patch.kind) {
    case "set":
      return patch.value;
    case "clear":
      return undefined;
  }
}

function mergeOccasionLinks(current: OccasionLinks, patch: LinksPatch | undefined): OccasionLinks {
  if (patch === undefined) {
    return current;
  }
  return {
    facebookUrl: applyOptionalPatch(current.facebookUrl, patch.facebookUrl),
    websiteUrl: applyOptionalPatch(current.websiteUrl, patch.websiteUrl),
    googleMapsUrl: applyOptionalPatch(current.googleMapsUrl, patch.googleMapsUrl),
    externalSignupUrl: applyOptionalPatch(current.externalSignupUrl, patch.externalSignupUrl),
  };
}

async function loadAcceptedFriendIdsInTx(
  tx: DatabaseTransaction,
  hostId: MemberId,
  candidateIds: readonly MemberId[],
): Promise<ReadonlySet<MemberId>> {
  if (candidateIds.length === 0) {
    return new Set();
  }

  const rows = await tx
    .select({
      memberLowId: friendships.memberLowId,
      memberHighId: friendships.memberHighId,
    })
    .from(friendships)
    .where(
      and(
        eq(friendships.status, "accepted"),
        or(
          and(
            eq(friendships.memberLowId, hostId),
            inArray(friendships.memberHighId, [...candidateIds]),
          ),
          and(
            eq(friendships.memberHighId, hostId),
            inArray(friendships.memberLowId, [...candidateIds]),
          ),
        ),
      ),
    )
    .for("share");

  const accepted = new Set<MemberId>();
  for (const row of rows) {
    const friendRawId = row.memberLowId === hostId ? row.memberHighId : row.memberLowId;
    const friendId = createMemberId(friendRawId);
    if (friendId.ok) {
      accepted.add(friendId.value);
    }
  }
  return accepted;
}

async function resolveConfigurableAudienceInTx(
  tx: DatabaseTransaction,
  hostId: MemberId,
  parsedAudience: ParsedAudienceInput,
): Promise<
  Result<
    ConfigurableOccasionAudience,
    {
      readonly kind: "VALIDATION_FAILED";
      readonly fields: NonEmptyArray<OccasionFieldValidationError>;
    }
  >
> {
  switch (parsedAudience.kind) {
    case "all_friends":
      return ok({ kind: "all_friends" });
    case "selected_friends": {
      const acceptedFriends = await loadAcceptedFriendIdsInTx(
        tx,
        hostId,
        parsedAudience.inviteeIds,
      );
      const audience = createSelectedFriendsAudience(
        parsedAudience.inviteeIds,
        hostId,
        acceptedFriends,
      );
      if (!audience.ok) {
        return err({
          kind: "VALIDATION_FAILED",
          fields: [{ field: "audience.inviteeIds", code: audience.error }],
        });
      }
      return audience;
    }
  }
}

async function fetchInviteesByOccasionId(
  queryable: DatabaseClient["db"] | DatabaseTransaction,
  occasionIds: readonly OccasionId[],
): Promise<ReadonlyMap<OccasionId, readonly MemberSummary[]>> {
  const result = new Map<OccasionId, MemberSummary[]>();
  if (occasionIds.length === 0) {
    return result;
  }

  const rows = await queryable
    .select({
      occasionId: occasionInvitees.occasionId,
      id: members.id,
      handle: members.handle,
      displayName: members.displayName,
    })
    .from(occasionInvitees)
    .innerJoin(members, eq(occasionInvitees.memberId, members.id))
    .where(inArray(occasionInvitees.occasionId, [...occasionIds]))
    .orderBy(asc(members.handle), asc(members.id));

  for (const row of rows) {
    const occasionId = createOccasionId(row.occasionId);
    if (!occasionId.ok) {
      throw new Error(`Corrupt occasion_id in occasion_invitees: ${row.occasionId}`);
    }
    const existing = result.get(occasionId.value) ?? [];
    existing.push(hydrateMemberSummary(row));
    result.set(occasionId.value, existing);
  }

  return result;
}

function buildOccasionView(occasion: Occasion, invitees: readonly MemberSummary[]): OccasionView {
  switch (occasion.audience.kind) {
    case "all_friends":
      return { occasion, audienceView: { kind: "all_friends" } };
    case "selected_friends":
    case "selected_friends_depleted":
      return { occasion, audienceView: { kind: "selected_friends", invitees } };
  }
}

function lifecycleColumns(lifecycle: OccasionLifecycle): {
  readonly status: OccasionLifecycle["status"];
  readonly pausedAt: Date | null;
  readonly cancelledAt: Date | null;
} {
  switch (lifecycle.status) {
    case "active":
      return { status: "active", pausedAt: null, cancelledAt: null };
    case "paused":
      return {
        status: "paused",
        pausedAt: new Date(toEpochMs(lifecycle.pausedAt)),
        cancelledAt: null,
      };
    case "cancelled":
      return {
        status: "cancelled",
        pausedAt: null,
        cancelledAt: new Date(toEpochMs(lifecycle.cancelledAt)),
      };
  }
}

function audienceKindColumn(audience: OccasionAudience): "all_friends" | "selected_friends" {
  switch (audience.kind) {
    case "all_friends":
      return "all_friends";
    case "selected_friends":
    case "selected_friends_depleted":
      return "selected_friends";
  }
}

async function createOccasion(
  deps: OccasionServiceDeps,
  hostId: MemberId,
  input: CreateOccasionCommand,
): Promise<Result<OccasionView, CreateOccasionError>> {
  const parsed = parseCreateInput(input);
  if (!parsed.ok) {
    return parsed;
  }

  const now = deps.clock.now();
  const nowDate = new Date(toEpochMs(now));
  const data = parsed.value;

  return deps.db.db.transaction(async (tx) => {
    const audience = await resolveConfigurableAudienceInTx(tx, hostId, data.audience);
    if (!audience.ok) {
      return audience;
    }

    const recurrence =
      data.recurrence === "one_off"
        ? createOneOffRecurrence(data.date)
        : createAnnualRecurrence(data.date);

    const occasion = createOccasionDomain({
      id: generateOccasionId(),
      hostId,
      title: data.title,
      message: data.message,
      recurrence,
      localTime: data.localTime,
      leadDays: data.leadDays,
      audience: audience.value,
      links: data.links,
      now,
    });

    await tx.insert(occasions).values({
      id: occasion.id,
      hostId: occasion.hostId,
      title: occasion.title,
      message: occasion.message ?? null,
      recurrenceKind: occasion.recurrence.kind,
      occasionDate: occasion.recurrence.date,
      localTime: occasion.localTime ?? null,
      leadDays: occasion.leadDays,
      isDefaultBirthday: false,
      audienceKind: audienceKindColumn(occasion.audience),
      facebookUrl: occasion.links.facebookUrl ?? null,
      websiteUrl: occasion.links.websiteUrl ?? null,
      googleMapsUrl: occasion.links.googleMapsUrl ?? null,
      externalSignupUrl: occasion.links.externalSignupUrl ?? null,
      ...lifecycleColumns(occasion.lifecycle),
      createdAt: nowDate,
      updatedAt: nowDate,
    });

    if (audience.value.kind === "selected_friends") {
      await tx.insert(occasionInvitees).values(
        audience.value.inviteeIds.map((memberId) => ({
          occasionId: occasion.id,
          memberId,
          createdAt: nowDate,
        })),
      );
    }

    const inviteesMap = await fetchInviteesByOccasionId(tx, [occasion.id]);
    return ok(buildOccasionView(occasion, inviteesMap.get(occasion.id) ?? []));
  });
}

function lifecycleSortRank(status: OccasionLifecycle["status"]): number {
  switch (status) {
    case "active":
      return 0;
    case "paused":
      return 1;
    case "cancelled":
      return 2;
  }
}

async function listOccasions(
  deps: OccasionServiceDeps,
  hostId: MemberId,
): Promise<readonly OccasionView[]> {
  const rows = await deps.db.db
    .select()
    .from(occasions)
    .where(eq(occasions.hostId, hostId))
    .orderBy(
      desc(occasions.isDefaultBirthday),
      asc(occasions.occasionDate),
      asc(occasions.createdAt),
      asc(occasions.id),
    );

  if (rows.length === 0) {
    return [];
  }

  const occasionIds: OccasionId[] = [];
  for (const row of rows) {
    const id = createOccasionId(row.id);
    if (!id.ok) {
      throw new Error(`Corrupt occasion row id: ${row.id}`);
    }
    occasionIds.push(id.value);
  }

  const inviteesByOccasion = await fetchInviteesByOccasionId(deps.db.db, occasionIds);

  const views = rows.map((row) => {
    const id = createOccasionId(row.id);
    if (!id.ok) {
      throw new Error(`Corrupt occasion row id: ${row.id}`);
    }
    const invitees = inviteesByOccasion.get(id.value) ?? [];
    const occasion = hydrateOccasion(
      row,
      invitees.map((member) => member.id),
    );
    return buildOccasionView(occasion, invitees);
  });

  return [...views].sort((left, right) => {
    const leftDefault =
      left.occasion.recurrence.kind === "annual" && left.occasion.recurrence.isDefaultBirthday
        ? 0
        : 1;
    const rightDefault =
      right.occasion.recurrence.kind === "annual" && right.occasion.recurrence.isDefaultBirthday
        ? 0
        : 1;
    if (leftDefault !== rightDefault) {
      return leftDefault - rightDefault;
    }
    const leftRank = lifecycleSortRank(left.occasion.lifecycle.status);
    const rightRank = lifecycleSortRank(right.occasion.lifecycle.status);
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }
    return 0;
  });
}

async function getOccasion(
  deps: OccasionServiceDeps,
  hostId: MemberId,
  rawOccasionId: string,
): Promise<Result<OccasionView, GetOccasionError>> {
  const idResult = createOccasionId(rawOccasionId);
  if (!idResult.ok) {
    return err({ kind: "INVALID_OCCASION_ID", code: idResult.error });
  }

  const rows = await deps.db.db
    .select()
    .from(occasions)
    .where(and(eq(occasions.id, idResult.value), eq(occasions.hostId, hostId)))
    .limit(1);

  const row = rows[0];
  if (row === undefined) {
    return err({ kind: "OCCASION_NOT_FOUND" });
  }

  const inviteesMap = await fetchInviteesByOccasionId(deps.db.db, [idResult.value]);
  const invitees = inviteesMap.get(idResult.value) ?? [];
  const occasion = hydrateOccasion(
    row,
    invitees.map((member) => member.id),
  );
  return ok(buildOccasionView(occasion, invitees));
}

function resolvePatchRecurrence(
  existing: OccasionRecurrence,
  recurrence: "one_off" | "annual" | undefined,
  date: PlainDate | undefined,
): OccasionRecurrence | undefined {
  if (recurrence === undefined && date === undefined) {
    return undefined;
  }
  const nextKind = recurrence ?? existing.kind;
  const nextDate = date ?? existing.date;
  return nextKind === "one_off"
    ? createOneOffRecurrence(nextDate)
    : createAnnualRecurrence(nextDate);
}

function buildDomainOccasionPatch(
  existing: Occasion,
  parsed: ParsedUpdateInput,
  resolvedAudience: ConfigurableOccasionAudience | undefined,
): OccasionPatch {
  const nextRecurrence = resolvePatchRecurrence(
    existing.recurrence,
    parsed.recurrence,
    parsed.date,
  );

  return {
    ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    ...(parsed.message !== undefined ? { message: parsed.message } : {}),
    ...(nextRecurrence !== undefined ? { recurrence: nextRecurrence } : {}),
    ...(parsed.localTime !== undefined ? { localTime: parsed.localTime } : {}),
    ...(parsed.leadDays !== undefined ? { leadDays: parsed.leadDays } : {}),
    ...(resolvedAudience !== undefined ? { audience: resolvedAudience } : {}),
    ...(parsed.links !== undefined
      ? { links: mergeOccasionLinks(existing.links, parsed.links) }
      : {}),
  };
}

function mapDomainUpdateError(
  error:
    | "NOT_HOST"
    | "OCCASION_CANCELLED"
    | "DEFAULT_BIRTHDAY_MUST_BE_ANNUAL"
    | "DEFAULT_BIRTHDAY_DATE_MANAGED_BY_PROFILE"
    | "PAUSED_OCCASION_MUST_BE_ANNUAL",
): UpdateOccasionError {
  switch (error) {
    case "NOT_HOST":
      return { kind: "OCCASION_NOT_FOUND" };
    case "OCCASION_CANCELLED":
      return { kind: "OCCASION_CANCELLED" };
    case "DEFAULT_BIRTHDAY_MUST_BE_ANNUAL":
      return { kind: "DEFAULT_BIRTHDAY_MUST_BE_ANNUAL" };
    case "DEFAULT_BIRTHDAY_DATE_MANAGED_BY_PROFILE":
      return { kind: "DEFAULT_BIRTHDAY_DATE_MANAGED_BY_PROFILE" };
    case "PAUSED_OCCASION_MUST_BE_ANNUAL":
      return { kind: "PAUSED_OCCASION_MUST_BE_ANNUAL" };
  }
}

async function persistUpdatedOccasionInTx(
  tx: DatabaseTransaction,
  updated: Occasion,
  audienceUpdated: boolean,
  nowDate: Date,
): Promise<void> {
  await tx
    .update(occasions)
    .set({
      title: updated.title,
      message: updated.message ?? null,
      recurrenceKind: updated.recurrence.kind,
      occasionDate: updated.recurrence.date,
      localTime: updated.localTime ?? null,
      leadDays: updated.leadDays,
      audienceKind: audienceKindColumn(updated.audience),
      facebookUrl: updated.links.facebookUrl ?? null,
      websiteUrl: updated.links.websiteUrl ?? null,
      googleMapsUrl: updated.links.googleMapsUrl ?? null,
      externalSignupUrl: updated.links.externalSignupUrl ?? null,
      updatedAt: nowDate,
    })
    .where(eq(occasions.id, updated.id));

  if (!audienceUpdated) {
    return;
  }

  await tx.delete(occasionInvitees).where(eq(occasionInvitees.occasionId, updated.id));
  if (updated.audience.kind === "selected_friends") {
    await tx.insert(occasionInvitees).values(
      updated.audience.inviteeIds.map((memberId) => ({
        occasionId: updated.id,
        memberId,
        createdAt: nowDate,
      })),
    );
  }
}

async function updateOccasion(
  deps: OccasionServiceDeps,
  hostId: MemberId,
  rawOccasionId: string,
  input: UpdateOccasionCommand,
): Promise<Result<OccasionView, UpdateOccasionError>> {
  const idResult = createOccasionId(rawOccasionId);
  if (!idResult.ok) {
    return err({ kind: "INVALID_OCCASION_ID", code: idResult.error });
  }

  const parsed = parseUpdateInput(input);
  if (!parsed.ok) {
    return parsed;
  }

  const now = deps.clock.now();
  const nowDate = new Date(toEpochMs(now));

  return deps.db.db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(occasions)
      .where(and(eq(occasions.id, idResult.value), eq(occasions.hostId, hostId)))
      .for("update")
      .limit(1);

    const row = rows[0];
    if (row === undefined) {
      return err({ kind: "OCCASION_NOT_FOUND" as const });
    }

    const existingInviteesMap = await fetchInviteesByOccasionId(tx, [idResult.value]);
    const existingInvitees = existingInviteesMap.get(idResult.value) ?? [];
    const existing = hydrateOccasion(
      row,
      existingInvitees.map((member) => member.id),
    );

    let resolvedAudience: ConfigurableOccasionAudience | undefined;
    if (parsed.value.audience !== undefined) {
      const audienceResult = await resolveConfigurableAudienceInTx(
        tx,
        hostId,
        parsed.value.audience,
      );
      if (!audienceResult.ok) {
        return audienceResult;
      }
      resolvedAudience = audienceResult.value;
    }

    const domainPatch = buildDomainOccasionPatch(existing, parsed.value, resolvedAudience);
    const updated = updateOccasionDomain(existing, hostId, domainPatch, now);
    if (!updated.ok) {
      return err(mapDomainUpdateError(updated.error));
    }

    await persistUpdatedOccasionInTx(tx, updated.value, resolvedAudience !== undefined, nowDate);

    const nextInviteesMap = await fetchInviteesByOccasionId(tx, [updated.value.id]);
    return ok(buildOccasionView(updated.value, nextInviteesMap.get(updated.value.id) ?? []));
  });
}

async function runLifecycleTransition<TError>(
  deps: OccasionServiceDeps,
  params: {
    readonly hostId: MemberId;
    readonly rawOccasionId: string;
    readonly invalidIdError: (code: OccasionIdError) => TError;
    readonly notFoundError: () => TError;
    readonly apply: (existing: Occasion, now: UtcTimestamp) => Result<Occasion, TError>;
  },
): Promise<Result<OccasionView, TError>> {
  const idResult = createOccasionId(params.rawOccasionId);
  if (!idResult.ok) {
    return err(params.invalidIdError(idResult.error));
  }

  const now = deps.clock.now();
  const nowDate = new Date(toEpochMs(now));

  return deps.db.db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(occasions)
      .where(and(eq(occasions.id, idResult.value), eq(occasions.hostId, params.hostId)))
      .for("update")
      .limit(1);

    const row = rows[0];
    if (row === undefined) {
      return err(params.notFoundError());
    }

    const inviteesMap = await fetchInviteesByOccasionId(tx, [idResult.value]);
    const invitees = inviteesMap.get(idResult.value) ?? [];
    const existing = hydrateOccasion(
      row,
      invitees.map((member) => member.id),
    );

    const transitioned = params.apply(existing, now);
    if (!transitioned.ok) {
      return transitioned;
    }

    await tx
      .update(occasions)
      .set({
        ...lifecycleColumns(transitioned.value.lifecycle),
        updatedAt: nowDate,
      })
      .where(eq(occasions.id, transitioned.value.id));

    return ok(buildOccasionView(transitioned.value, invitees));
  });
}

function pauseOccasion(
  deps: OccasionServiceDeps,
  hostId: MemberId,
  rawOccasionId: string,
): Promise<Result<OccasionView, PauseOccasionServiceError>> {
  return runLifecycleTransition<PauseOccasionServiceError>(deps, {
    hostId,
    rawOccasionId,
    invalidIdError: (code) => ({ kind: "INVALID_OCCASION_ID", code }),
    notFoundError: () => ({ kind: "OCCASION_NOT_FOUND" }),
    apply: (existing, now) => {
      const result = pauseOccasionDomain(existing, hostId, now);
      if (!result.ok) {
        switch (result.error) {
          case "NOT_HOST":
            return err({ kind: "OCCASION_NOT_FOUND" });
          case "ONLY_ANNUAL_CAN_BE_PAUSED":
            return err({ kind: "ONLY_ANNUAL_CAN_BE_PAUSED" });
          case "ALREADY_PAUSED":
            return err({ kind: "ALREADY_PAUSED" });
          case "OCCASION_CANCELLED":
            return err({ kind: "OCCASION_CANCELLED" });
        }
      }
      return result;
    },
  });
}

function resumeOccasion(
  deps: OccasionServiceDeps,
  hostId: MemberId,
  rawOccasionId: string,
): Promise<Result<OccasionView, ResumeOccasionServiceError>> {
  return runLifecycleTransition<ResumeOccasionServiceError>(deps, {
    hostId,
    rawOccasionId,
    invalidIdError: (code) => ({ kind: "INVALID_OCCASION_ID", code }),
    notFoundError: () => ({ kind: "OCCASION_NOT_FOUND" }),
    apply: (existing, now) => {
      const result = resumeOccasionDomain(existing, hostId, now);
      if (!result.ok) {
        switch (result.error) {
          case "NOT_HOST":
            return err({ kind: "OCCASION_NOT_FOUND" });
          case "ONLY_ANNUAL_CAN_BE_RESUMED":
            return err({ kind: "ONLY_ANNUAL_CAN_BE_RESUMED" });
          case "NOT_PAUSED":
            return err({ kind: "NOT_PAUSED" });
          case "OCCASION_CANCELLED":
            return err({ kind: "OCCASION_CANCELLED" });
        }
      }
      return result;
    },
  });
}

function cancelOccasion(
  deps: OccasionServiceDeps,
  hostId: MemberId,
  rawOccasionId: string,
): Promise<Result<OccasionView, CancelOccasionServiceError>> {
  return runLifecycleTransition<CancelOccasionServiceError>(deps, {
    hostId,
    rawOccasionId,
    invalidIdError: (code) => ({ kind: "INVALID_OCCASION_ID", code }),
    notFoundError: () => ({ kind: "OCCASION_NOT_FOUND" }),
    apply: (existing, now) => {
      const result = cancelOccasionDomain(existing, hostId, now);
      if (!result.ok) {
        switch (result.error) {
          case "NOT_HOST":
            return err({ kind: "OCCASION_NOT_FOUND" });
          case "DEFAULT_BIRTHDAY_CANNOT_BE_CANCELLED":
            return err({ kind: "DEFAULT_BIRTHDAY_CANNOT_BE_CANCELLED" });
          case "ALREADY_CANCELLED":
            return err({ kind: "ALREADY_CANCELLED" });
        }
      }
      return result;
    },
  });
}

async function deleteOccasion(
  deps: OccasionServiceDeps,
  hostId: MemberId,
  rawOccasionId: string,
): Promise<Result<OccasionId, DeleteOccasionServiceError>> {
  const idResult = createOccasionId(rawOccasionId);
  if (!idResult.ok) {
    return err({ kind: "INVALID_OCCASION_ID", code: idResult.error });
  }

  return deps.db.db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(occasions)
      .where(and(eq(occasions.id, idResult.value), eq(occasions.hostId, hostId)))
      .for("update")
      .limit(1);

    const row = rows[0];
    if (row === undefined) {
      return err({ kind: "OCCASION_NOT_FOUND" as const });
    }

    const sentDispatches = await tx
      .select({ id: occasionReminderDispatches.id })
      .from(occasionReminderDispatches)
      .where(
        and(
          eq(occasionReminderDispatches.occasionId, idResult.value),
          eq(occasionReminderDispatches.status, "sent"),
        ),
      )
      .limit(1);

    const occasion = hydrateOccasion(row, []);
    const validated = validateDeleteOccasion(occasion, hostId, sentDispatches.length > 0);
    if (!validated.ok) {
      switch (validated.error) {
        case "NOT_HOST":
          return err({ kind: "OCCASION_NOT_FOUND" as const });
        case "DEFAULT_BIRTHDAY_CANNOT_BE_DELETED":
          return err({ kind: "DEFAULT_BIRTHDAY_CANNOT_BE_DELETED" as const });
        case "OCCASION_HAS_SENT_REMINDERS":
          return err({ kind: "OCCASION_HAS_SENT_REMINDERS" as const });
      }
    }

    await tx.delete(occasions).where(eq(occasions.id, validated.value));
    return ok(validated.value);
  });
}

async function removeInviteeFromUpcomingOccasionsInTx(
  tx: DatabaseTransaction,
  hostId: MemberId,
  inviteeId: MemberId,
  todayInHostTimezone: PlainDate,
): Promise<void> {
  const upcomingRows = await tx
    .select({ id: occasions.id })
    .from(occasions)
    .where(
      and(
        eq(occasions.hostId, hostId),
        eq(occasions.audienceKind, "selected_friends"),
        ne(occasions.status, "cancelled"),
        or(
          eq(occasions.recurrenceKind, "annual"),
          gte(occasions.occasionDate, todayInHostTimezone),
        ),
      ),
    )
    .for("update");

  if (upcomingRows.length === 0) {
    return;
  }

  await tx.delete(occasionInvitees).where(
    and(
      inArray(
        occasionInvitees.occasionId,
        upcomingRows.map((row) => row.id),
      ),
      eq(occasionInvitees.memberId, inviteeId),
    ),
  );
}

function parseMemberTimezoneOrThrow(rawTimezone: string, memberId: string): IanaTimezone {
  const parsed = createIanaTimezone(rawTimezone);
  if (!parsed.ok) {
    throw new Error(`Corrupt persisted member timezone for ${memberId}: ${rawTimezone}`);
  }
  return parsed.value;
}

export function createOccasionUnfriendCleanupHook(deps: {
  readonly clock: Clock;
}): UnfriendCleanupHook {
  return async (tx, friendship) => {
    const { memberLowId, memberHighId } = friendship.pair;
    const now = deps.clock.now();

    const memberRows = await tx
      .select({ id: members.id, timezone: members.timezone })
      .from(members)
      .where(inArray(members.id, [memberLowId, memberHighId]));

    const timezonesById = new Map<string, IanaTimezone>();
    for (const row of memberRows) {
      timezonesById.set(row.id, parseMemberTimezoneOrThrow(row.timezone, row.id));
    }

    const lowTimezone = timezonesById.get(memberLowId);
    const highTimezone = timezonesById.get(memberHighId);
    if (lowTimezone === undefined || highTimezone === undefined) {
      throw new Error(
        `Missing member timezone while cleaning up Occasion audiences for ${friendship.id}`,
      );
    }

    await removeInviteeFromUpcomingOccasionsInTx(
      tx,
      memberLowId,
      memberHighId,
      toPlainDateInTimezone(now, lowTimezone),
    );
    await removeInviteeFromUpcomingOccasionsInTx(
      tx,
      memberHighId,
      memberLowId,
      toPlainDateInTimezone(now, highTimezone),
    );

    return undefined;
  };
}

export function createOccasionService(deps: OccasionServiceDeps): OccasionService {
  return {
    createOccasion: (hostId, input) => createOccasion(deps, hostId, input),
    listOccasions: (hostId) => listOccasions(deps, hostId),
    getOccasion: (hostId, rawOccasionId) => getOccasion(deps, hostId, rawOccasionId),
    updateOccasion: (hostId, rawOccasionId, input) =>
      updateOccasion(deps, hostId, rawOccasionId, input),
    pauseOccasion: (hostId, rawOccasionId) => pauseOccasion(deps, hostId, rawOccasionId),
    resumeOccasion: (hostId, rawOccasionId) => resumeOccasion(deps, hostId, rawOccasionId),
    cancelOccasion: (hostId, rawOccasionId) => cancelOccasion(deps, hostId, rawOccasionId),
    deleteOccasion: (hostId, rawOccasionId) => deleteOccasion(deps, hostId, rawOccasionId),
  };
}
