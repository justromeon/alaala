import { createBrandedValidator, type Brand } from "../shared/brand";
import {
  createConstrainedTextValidator,
  type ConstrainedTextError,
} from "../shared/constrained-text";
import { fromArray, type NonEmptyArray } from "../shared/non-empty";
import { err, ok, type Result } from "../shared/result";
import {
  createLocalTime,
  createPlainDate,
  type LocalTime,
  type LocalTimeError,
  type PlainDate,
  type UtcTimestamp,
} from "../shared/time";
import { createUuidIdFactory } from "../shared/uuid-id";
import type { Birthdate, DisplayName, MemberId } from "./member";

export const MAX_OCCASION_TITLE_LENGTH = 100;
export const MAX_OCCASION_MESSAGE_LENGTH = 1000;
export const MAX_SAFE_HTTP_URL_LENGTH = 2048;
export const MIN_LEAD_DAYS = 0;
export const MAX_LEAD_DAYS = 90;
export const DEFAULT_BIRTHDAY_LEAD_DAYS = 7;

export type OccasionId = Brand<string, "OccasionId">;
export type OccasionIdError = "INVALID_OCCASION_ID";

const occasionIdFactory = createUuidIdFactory<"OccasionId", OccasionIdError>("INVALID_OCCASION_ID");

export const createOccasionId = occasionIdFactory.parse;
export const generateOccasionId = occasionIdFactory.generate;

export type OccasionTitle = Brand<string, "OccasionTitle">;
export type OccasionTitleError = ConstrainedTextError;

export const createOccasionTitle = createConstrainedTextValidator<"OccasionTitle">({
  maxLength: MAX_OCCASION_TITLE_LENGTH,
  allowMultiline: false,
});

export function createDefaultBirthdayTitle(displayName: DisplayName): OccasionTitle {
  const result = createOccasionTitle(`${displayName}'s Birthday`);
  if (!result.ok) {
    throw new Error(`DisplayName produced invalid default Birthday title: ${result.error}`);
  }
  return result.value;
}

export type OccasionMessage = Brand<string, "OccasionMessage">;
export type OccasionMessageError = ConstrainedTextError;
export type OptionalOccasionMessageError = Exclude<OccasionMessageError, "EMPTY">;

export const createOccasionMessage = createConstrainedTextValidator<"OccasionMessage">({
  maxLength: MAX_OCCASION_MESSAGE_LENGTH,
  allowMultiline: true,
});

export function parseOptionalOccasionMessage(
  raw: string | null | undefined,
): Result<OccasionMessage | undefined, OptionalOccasionMessageError> {
  if (raw === undefined || raw === null) {
    return ok(undefined);
  }

  const parsed = createOccasionMessage(raw);
  if (!parsed.ok) {
    switch (parsed.error) {
      case "EMPTY":
        return ok(undefined);
      case "TOO_LONG":
        return err("TOO_LONG");
      case "INVALID_CHARACTERS":
        return err("INVALID_CHARACTERS");
    }
  }

  return parsed;
}

export function parseOptionalLocalTime(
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

export type LeadDays = Brand<number, "LeadDays">;
export type LeadDaysError = "NOT_AN_INTEGER" | "OUT_OF_RANGE";

export const createLeadDays = createBrandedValidator<number, "LeadDays", LeadDaysError>((input) => {
  if (!Number.isInteger(input)) {
    return err("NOT_AN_INTEGER");
  }
  if (input < MIN_LEAD_DAYS || input > MAX_LEAD_DAYS) {
    return err("OUT_OF_RANGE");
  }
  return ok(input === 0 ? 0 : input);
});

const DEFAULT_BIRTHDAY_LEAD_DAYS_VALUE: LeadDays = (() => {
  const parsed = createLeadDays(DEFAULT_BIRTHDAY_LEAD_DAYS);
  if (!parsed.ok) {
    throw new Error("DEFAULT_BIRTHDAY_LEAD_DAYS constant must be valid");
  }
  return parsed.value;
})();

export type SafeHttpUrl = Brand<string, "SafeHttpUrl">;
export type SafeHttpUrlError = "EMPTY" | "TOO_LONG" | "INVALID_URL" | "UNSUPPORTED_SCHEME";
export type OptionalSafeHttpUrlError = Exclude<SafeHttpUrlError, "EMPTY">;

function hasAsciiControlChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export const createSafeHttpUrl = createBrandedValidator<string, "SafeHttpUrl", SafeHttpUrlError>(
  (input) => {
    const trimmed = input.trim();
    if (trimmed.length === 0) {
      return err("EMPTY");
    }
    if (hasAsciiControlChar(trimmed)) {
      return err("INVALID_URL");
    }
    if (trimmed.length > MAX_SAFE_HTTP_URL_LENGTH) {
      return err("TOO_LONG");
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return err("INVALID_URL");
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return err("UNSUPPORTED_SCHEME");
    }

    if (parsed.hostname.length === 0 || parsed.username.length > 0 || parsed.password.length > 0) {
      return err("INVALID_URL");
    }

    const canonical = parsed.href;
    if (canonical.length > MAX_SAFE_HTTP_URL_LENGTH) {
      return err("TOO_LONG");
    }

    return ok(canonical);
  },
);

export function parseOptionalSafeHttpUrl(
  raw: string | null | undefined,
): Result<SafeHttpUrl | undefined, OptionalSafeHttpUrlError> {
  if (raw === undefined || raw === null) {
    return ok(undefined);
  }

  const parsed = createSafeHttpUrl(raw);
  if (!parsed.ok) {
    switch (parsed.error) {
      case "EMPTY":
        return ok(undefined);
      case "TOO_LONG":
        return err("TOO_LONG");
      case "INVALID_URL":
        return err("INVALID_URL");
      case "UNSUPPORTED_SCHEME":
        return err("UNSUPPORTED_SCHEME");
    }
  }

  return parsed;
}

export type OccasionLinks = {
  readonly facebookUrl: SafeHttpUrl | undefined;
  readonly websiteUrl: SafeHttpUrl | undefined;
  readonly googleMapsUrl: SafeHttpUrl | undefined;
  readonly externalSignupUrl: SafeHttpUrl | undefined;
};

export const EMPTY_OCCASION_LINKS: OccasionLinks = {
  facebookUrl: undefined,
  websiteUrl: undefined,
  googleMapsUrl: undefined,
  externalSignupUrl: undefined,
};

export type OptionalFieldPatch<T> =
  { readonly kind: "set"; readonly value: T } | { readonly kind: "clear" };

export type OccasionLinksPatch = {
  readonly facebookUrl?: OptionalFieldPatch<SafeHttpUrl>;
  readonly websiteUrl?: OptionalFieldPatch<SafeHttpUrl>;
  readonly googleMapsUrl?: OptionalFieldPatch<SafeHttpUrl>;
  readonly externalSignupUrl?: OptionalFieldPatch<SafeHttpUrl>;
};

export type OneOffRecurrence = {
  readonly kind: "one_off";
  readonly date: PlainDate;
};

export type CustomAnnualRecurrence = {
  readonly kind: "annual";
  readonly date: PlainDate;
};

export type CustomOccasionRecurrence = OneOffRecurrence | CustomAnnualRecurrence;

export function createOneOffRecurrence(date: PlainDate): OneOffRecurrence {
  return { kind: "one_off", date };
}

export function createAnnualRecurrence(date: PlainDate): CustomAnnualRecurrence {
  return { kind: "annual", date };
}

export type AllFriendsAudience = {
  readonly kind: "all_friends";
};

export type SelectedFriendsAudience = {
  readonly kind: "selected_friends";
  readonly inviteeIds: NonEmptyArray<MemberId>;
};

/**
 * Reached only when unfriending removes the final remaining invitee from a
 * `SelectedFriends` Occasion. Never constructible via creation or update inputs.
 */
export type DepletedSelectedFriendsAudience = {
  readonly kind: "selected_friends_depleted";
};

export type ConfigurableOccasionAudience = AllFriendsAudience | SelectedFriendsAudience;
export type OccasionAudience = ConfigurableOccasionAudience | DepletedSelectedFriendsAudience;

export type SelectedFriendsAudienceError = "EMPTY_INVITEES" | "NON_FRIEND_INVITEE";

export function createSelectedFriendsAudience(
  inviteeIds: readonly MemberId[],
  hostId: MemberId,
  acceptedFriendIds: ReadonlySet<MemberId>,
): Result<SelectedFriendsAudience, SelectedFriendsAudienceError> {
  const uniqueIds: MemberId[] = [];
  const seen = new Set<MemberId>();

  for (const inviteeId of inviteeIds) {
    if (inviteeId === hostId || !acceptedFriendIds.has(inviteeId)) {
      return err("NON_FRIEND_INVITEE");
    }
    if (!seen.has(inviteeId)) {
      seen.add(inviteeId);
      uniqueIds.push(inviteeId);
    }
  }

  const nonEmptyIds = fromArray(uniqueIds);
  if (nonEmptyIds === undefined) {
    return err("EMPTY_INVITEES");
  }

  return ok({
    kind: "selected_friends",
    inviteeIds: nonEmptyIds,
  });
}

export type ActiveOccasionState = {
  readonly status: "active";
};

export type PausedOccasionState = {
  readonly status: "paused";
  readonly pausedAt: UtcTimestamp;
};

export type CancelledOccasionState = {
  readonly status: "cancelled";
  readonly cancelledAt: UtcTimestamp;
};

export type OneOffOccasionLifecycle = ActiveOccasionState | CancelledOccasionState;
export type AnnualOccasionLifecycle =
  ActiveOccasionState | PausedOccasionState | CancelledOccasionState;
export type DefaultBirthdayOccasionLifecycle = ActiveOccasionState | PausedOccasionState;
export type OccasionLifecycle = AnnualOccasionLifecycle;

export function createActiveOccasionState(): ActiveOccasionState {
  return { status: "active" };
}

export function createPausedOccasionState(pausedAt: UtcTimestamp): PausedOccasionState {
  return { status: "paused", pausedAt };
}

export function createCancelledOccasionState(cancelledAt: UtcTimestamp): CancelledOccasionState {
  return { status: "cancelled", cancelledAt };
}

type OccasionBase = {
  readonly id: OccasionId;
  readonly hostId: MemberId;
  readonly title: OccasionTitle;
  readonly message: OccasionMessage | undefined;
  readonly date: PlainDate;
  readonly localTime: LocalTime | undefined;
  readonly leadDays: LeadDays;
  readonly audience: OccasionAudience;
  readonly links: OccasionLinks;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
};

export type OneOffOccasion = OccasionBase & {
  readonly kind: "one_off";
  readonly lifecycle: OneOffOccasionLifecycle;
};

export type CustomAnnualOccasion = OccasionBase & {
  readonly kind: "annual";
  readonly lifecycle: AnnualOccasionLifecycle;
};

export type DefaultBirthdayOccasion = OccasionBase & {
  readonly kind: "default_birthday";
  readonly lifecycle: DefaultBirthdayOccasionLifecycle;
};

export type Occasion = OneOffOccasion | CustomAnnualOccasion | DefaultBirthdayOccasion;

export type PausedAnnualOccasion =
  | (Omit<CustomAnnualOccasion, "lifecycle"> & { readonly lifecycle: PausedOccasionState })
  | (Omit<DefaultBirthdayOccasion, "lifecycle"> & { readonly lifecycle: PausedOccasionState });

export type ActiveAnnualOccasion =
  | (Omit<CustomAnnualOccasion, "lifecycle"> & { readonly lifecycle: ActiveOccasionState })
  | (Omit<DefaultBirthdayOccasion, "lifecycle"> & { readonly lifecycle: ActiveOccasionState });

export type CancelledCustomOccasion =
  | (Omit<OneOffOccasion, "lifecycle"> & { readonly lifecycle: CancelledOccasionState })
  | (Omit<CustomAnnualOccasion, "lifecycle"> & { readonly lifecycle: CancelledOccasionState });

export type CreateDefaultBirthdayOccasionInput = {
  readonly id: OccasionId;
  readonly hostId: MemberId;
  readonly displayName: DisplayName;
  readonly birthdate: Birthdate;
  readonly now: UtcTimestamp;
};

function birthdateToPlainDate(birthdate: Birthdate): PlainDate {
  const parsed = createPlainDate(birthdate);
  if (!parsed.ok) {
    throw new Error(`Invalid Birthdate plain date: ${birthdate}`);
  }
  return parsed.value;
}

export function createDefaultBirthdayOccasion(
  input: CreateDefaultBirthdayOccasionInput,
): DefaultBirthdayOccasion {
  return {
    kind: "default_birthday",
    id: input.id,
    hostId: input.hostId,
    title: createDefaultBirthdayTitle(input.displayName),
    message: undefined,
    date: birthdateToPlainDate(input.birthdate),
    localTime: undefined,
    leadDays: DEFAULT_BIRTHDAY_LEAD_DAYS_VALUE,
    audience: { kind: "all_friends" },
    links: EMPTY_OCCASION_LINKS,
    lifecycle: createActiveOccasionState(),
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function syncDefaultBirthdayDate(
  occasion: DefaultBirthdayOccasion,
  birthdate: Birthdate,
  updatedAt: UtcTimestamp,
): DefaultBirthdayOccasion {
  return {
    ...occasion,
    date: birthdateToPlainDate(birthdate),
    updatedAt,
  };
}

export type CreateOccasionInput = {
  readonly id: OccasionId;
  readonly hostId: MemberId;
  readonly title: OccasionTitle;
  readonly message: OccasionMessage | undefined;
  readonly recurrence: CustomOccasionRecurrence;
  readonly localTime: LocalTime | undefined;
  readonly leadDays: LeadDays;
  readonly audience: ConfigurableOccasionAudience;
  readonly links: OccasionLinks;
  readonly now: UtcTimestamp;
};

export function createOccasion(input: CreateOccasionInput): OneOffOccasion | CustomAnnualOccasion {
  const base: OccasionBase = {
    id: input.id,
    hostId: input.hostId,
    title: input.title,
    message: input.message,
    date: input.recurrence.date,
    localTime: input.localTime,
    leadDays: input.leadDays,
    audience: input.audience,
    links: input.links,
    createdAt: input.now,
    updatedAt: input.now,
  };

  switch (input.recurrence.kind) {
    case "one_off":
      return {
        ...base,
        kind: "one_off",
        lifecycle: createActiveOccasionState(),
      };
    case "annual":
      return {
        ...base,
        kind: "annual",
        lifecycle: createActiveOccasionState(),
      };
  }
}

export type OccasionPatch = {
  readonly title?: OccasionTitle;
  readonly message?: OptionalFieldPatch<OccasionMessage>;
  readonly recurrence?: CustomOccasionRecurrence;
  readonly localTime?: OptionalFieldPatch<LocalTime>;
  readonly leadDays?: LeadDays;
  readonly audience?: ConfigurableOccasionAudience;
  readonly links?: OccasionLinksPatch;
};

function applyOptionalFieldPatch<T>(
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

function mergeOccasionLinks(
  current: OccasionLinks,
  patch: OccasionLinksPatch | undefined,
): OccasionLinks {
  if (patch === undefined) {
    return current;
  }
  return {
    facebookUrl: applyOptionalFieldPatch(current.facebookUrl, patch.facebookUrl),
    websiteUrl: applyOptionalFieldPatch(current.websiteUrl, patch.websiteUrl),
    googleMapsUrl: applyOptionalFieldPatch(current.googleMapsUrl, patch.googleMapsUrl),
    externalSignupUrl: applyOptionalFieldPatch(current.externalSignupUrl, patch.externalSignupUrl),
  };
}

export type UpdateOccasionError =
  | "NOT_HOST"
  | "OCCASION_CANCELLED"
  | "DEFAULT_BIRTHDAY_MUST_BE_ANNUAL"
  | "DEFAULT_BIRTHDAY_DATE_MANAGED_BY_PROFILE"
  | "PAUSED_OCCASION_MUST_BE_ANNUAL";

function applyBaseFields(
  occasion: Occasion,
  patch: OccasionPatch,
  updatedAt: UtcTimestamp,
): OccasionBase {
  return {
    id: occasion.id,
    hostId: occasion.hostId,
    title: patch.title ?? occasion.title,
    message: applyOptionalFieldPatch(occasion.message, patch.message),
    date: patch.recurrence?.date ?? occasion.date,
    localTime: applyOptionalFieldPatch(occasion.localTime, patch.localTime),
    leadDays: patch.leadDays ?? occasion.leadDays,
    audience: patch.audience ?? occasion.audience,
    links: mergeOccasionLinks(occasion.links, patch.links),
    createdAt: occasion.createdAt,
    updatedAt,
  };
}

function updateDefaultBirthday(
  occasion: DefaultBirthdayOccasion,
  patch: OccasionPatch,
  updatedAt: UtcTimestamp,
): Result<DefaultBirthdayOccasion, UpdateOccasionError> {
  if (patch.recurrence !== undefined) {
    if (patch.recurrence.kind !== "annual") {
      return err("DEFAULT_BIRTHDAY_MUST_BE_ANNUAL");
    }
    if (patch.recurrence.date !== occasion.date) {
      return err("DEFAULT_BIRTHDAY_DATE_MANAGED_BY_PROFILE");
    }
  }

  return ok({
    ...applyBaseFields(occasion, patch, updatedAt),
    date: occasion.date,
    kind: "default_birthday",
    lifecycle: occasion.lifecycle,
  });
}

function updateCustomOccasion(
  occasion: OneOffOccasion | CustomAnnualOccasion,
  patch: OccasionPatch,
  updatedAt: UtcTimestamp,
): Result<OneOffOccasion | CustomAnnualOccasion, UpdateOccasionError> {
  if (occasion.lifecycle.status === "cancelled") {
    return err("OCCASION_CANCELLED");
  }

  const nextKind = patch.recurrence?.kind ?? occasion.kind;
  const base = applyBaseFields(occasion, patch, updatedAt);

  if (occasion.lifecycle.status === "paused") {
    if (nextKind !== "annual") {
      return err("PAUSED_OCCASION_MUST_BE_ANNUAL");
    }
    return ok({
      ...base,
      kind: "annual",
      lifecycle: occasion.lifecycle,
    });
  }

  switch (nextKind) {
    case "one_off":
      return ok({ ...base, kind: "one_off", lifecycle: occasion.lifecycle });
    case "annual":
      return ok({ ...base, kind: "annual", lifecycle: occasion.lifecycle });
  }
}

export function updateOccasion(
  occasion: Occasion,
  actorId: MemberId,
  patch: OccasionPatch,
  updatedAt: UtcTimestamp,
): Result<Occasion, UpdateOccasionError> {
  if (occasion.hostId !== actorId) {
    return err("NOT_HOST");
  }

  switch (occasion.kind) {
    case "default_birthday":
      return updateDefaultBirthday(occasion, patch, updatedAt);
    case "one_off":
    case "annual":
      return updateCustomOccasion(occasion, patch, updatedAt);
  }
}

export type PauseOccasionError =
  "NOT_HOST" | "ONLY_ANNUAL_CAN_BE_PAUSED" | "ALREADY_PAUSED" | "OCCASION_CANCELLED";

function pauseDefaultBirthday(
  occasion: DefaultBirthdayOccasion,
  pausedAt: UtcTimestamp,
): Result<PausedAnnualOccasion, PauseOccasionError> {
  switch (occasion.lifecycle.status) {
    case "active":
      return ok({
        ...occasion,
        lifecycle: createPausedOccasionState(pausedAt),
        updatedAt: pausedAt,
      });
    case "paused":
      return err("ALREADY_PAUSED");
  }
}

function pauseCustomAnnual(
  occasion: CustomAnnualOccasion,
  pausedAt: UtcTimestamp,
): Result<PausedAnnualOccasion, PauseOccasionError> {
  switch (occasion.lifecycle.status) {
    case "active":
      return ok({
        ...occasion,
        lifecycle: createPausedOccasionState(pausedAt),
        updatedAt: pausedAt,
      });
    case "paused":
      return err("ALREADY_PAUSED");
    case "cancelled":
      return err("OCCASION_CANCELLED");
  }
}

export function pauseOccasion(
  occasion: Occasion,
  actorId: MemberId,
  pausedAt: UtcTimestamp,
): Result<PausedAnnualOccasion, PauseOccasionError> {
  if (occasion.hostId !== actorId) {
    return err("NOT_HOST");
  }

  switch (occasion.kind) {
    case "one_off":
      return err("ONLY_ANNUAL_CAN_BE_PAUSED");
    case "default_birthday":
      return pauseDefaultBirthday(occasion, pausedAt);
    case "annual":
      return pauseCustomAnnual(occasion, pausedAt);
  }
}

export type ResumeOccasionError =
  "NOT_HOST" | "ONLY_ANNUAL_CAN_BE_RESUMED" | "NOT_PAUSED" | "OCCASION_CANCELLED";

function resumeDefaultBirthday(
  occasion: DefaultBirthdayOccasion,
  resumedAt: UtcTimestamp,
): Result<ActiveAnnualOccasion, ResumeOccasionError> {
  switch (occasion.lifecycle.status) {
    case "paused":
      return ok({
        ...occasion,
        lifecycle: createActiveOccasionState(),
        updatedAt: resumedAt,
      });
    case "active":
      return err("NOT_PAUSED");
  }
}

function resumeCustomAnnual(
  occasion: CustomAnnualOccasion,
  resumedAt: UtcTimestamp,
): Result<ActiveAnnualOccasion, ResumeOccasionError> {
  switch (occasion.lifecycle.status) {
    case "paused":
      return ok({
        ...occasion,
        lifecycle: createActiveOccasionState(),
        updatedAt: resumedAt,
      });
    case "active":
      return err("NOT_PAUSED");
    case "cancelled":
      return err("OCCASION_CANCELLED");
  }
}

export function resumeOccasion(
  occasion: Occasion,
  actorId: MemberId,
  resumedAt: UtcTimestamp,
): Result<ActiveAnnualOccasion, ResumeOccasionError> {
  if (occasion.hostId !== actorId) {
    return err("NOT_HOST");
  }

  switch (occasion.kind) {
    case "one_off":
      return err("ONLY_ANNUAL_CAN_BE_RESUMED");
    case "default_birthday":
      return resumeDefaultBirthday(occasion, resumedAt);
    case "annual":
      return resumeCustomAnnual(occasion, resumedAt);
  }
}

export type CancelOccasionError =
  "NOT_HOST" | "DEFAULT_BIRTHDAY_CANNOT_BE_CANCELLED" | "ALREADY_CANCELLED";

function cancelOneOff(
  occasion: OneOffOccasion,
  cancelledAt: UtcTimestamp,
): Result<CancelledCustomOccasion, CancelOccasionError> {
  switch (occasion.lifecycle.status) {
    case "active":
      return ok({
        ...occasion,
        lifecycle: createCancelledOccasionState(cancelledAt),
        updatedAt: cancelledAt,
      });
    case "cancelled":
      return err("ALREADY_CANCELLED");
  }
}

function cancelCustomAnnual(
  occasion: CustomAnnualOccasion,
  cancelledAt: UtcTimestamp,
): Result<CancelledCustomOccasion, CancelOccasionError> {
  switch (occasion.lifecycle.status) {
    case "active":
    case "paused":
      return ok({
        ...occasion,
        lifecycle: createCancelledOccasionState(cancelledAt),
        updatedAt: cancelledAt,
      });
    case "cancelled":
      return err("ALREADY_CANCELLED");
  }
}

export function cancelOccasion(
  occasion: Occasion,
  actorId: MemberId,
  cancelledAt: UtcTimestamp,
): Result<CancelledCustomOccasion, CancelOccasionError> {
  if (occasion.hostId !== actorId) {
    return err("NOT_HOST");
  }

  switch (occasion.kind) {
    case "default_birthday":
      return err("DEFAULT_BIRTHDAY_CANNOT_BE_CANCELLED");
    case "one_off":
      return cancelOneOff(occasion, cancelledAt);
    case "annual":
      return cancelCustomAnnual(occasion, cancelledAt);
  }
}

export type DeleteOccasionValidationError =
  "NOT_HOST" | "DEFAULT_BIRTHDAY_CANNOT_BE_DELETED" | "OCCASION_HAS_SENT_REMINDERS";

export function validateDeleteOccasion(
  occasion: Occasion,
  actorId: MemberId,
  hasPendingOrSentReminders: boolean,
): Result<OccasionId, DeleteOccasionValidationError> {
  if (occasion.hostId !== actorId) {
    return err("NOT_HOST");
  }

  if (occasion.kind === "default_birthday") {
    return err("DEFAULT_BIRTHDAY_CANNOT_BE_DELETED");
  }

  if (hasPendingOrSentReminders) {
    return err("OCCASION_HAS_SENT_REMINDERS");
  }

  return ok(occasion.id);
}
