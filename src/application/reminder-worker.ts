import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { normalizeAppBaseUrl } from "../config/env";
import { createMemberPair } from "../domain/friendship";
import {
  createDisplayName,
  createEmailAddress,
  createHandle,
  createMemberId,
  type DisplayName,
  type EmailAddress,
  type Handle,
  type MemberId,
} from "../domain/member";
import {
  createActiveOccasionState,
  createLeadDays,
  createOccasionId,
  createOccasionMessage,
  createOccasionTitle,
  createSafeHttpUrl,
  type LeadDays,
  type OccasionId,
  type OccasionLinks,
  type OccasionMessage,
  type OccasionTitle,
  type SafeHttpUrl,
} from "../domain/occasion";
import {
  evaluateOccasionReminderSchedule,
  type SchedulableOccasion,
  type ScheduledOccurrence,
} from "../domain/occasion-reminder";
import type { DatabaseClient, DatabaseTransaction } from "../infrastructure/db/client";
import {
  friendships,
  members,
  occasionInvitees,
  occasionReminderDispatches,
  occasions,
} from "../infrastructure/db/schema";
import {
  buildRsvpUrl,
  signRsvpToken,
  type RsvpSigningSecret,
} from "../infrastructure/security/rsvp-token";
import { escapeHtml } from "../shared/html";
import {
  createIanaTimezone,
  createLocalTime,
  createPlainDate,
  toEpochMs,
  type IanaTimezone,
  type LocalTime,
  type Milliseconds,
  type PlainDate,
  type UtcTimestamp,
} from "../shared/time";
import type { Clock, EmailMessage, EmailSender } from "./ports";

export type ReminderWorkerDeps = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
  readonly emailSender: EmailSender;
  readonly appBaseUrl: string;
  readonly rsvpSigningSecret: RsvpSigningSecret;
};

export type ReminderTickSummary = {
  readonly evaluatedAt: UtcTimestamp;
  readonly activeOccasionsChecked: number;
  readonly dueOccasions: number;
  readonly sent: number;
  readonly failed: number;
  readonly skippedAlreadyDispatched: number;
};

export type ReminderWorkerLoopOptions = ReminderWorkerDeps & {
  readonly pollIntervalMs: Milliseconds;
  readonly runImmediately?: boolean;
  readonly onTickComplete?: (summary: ReminderTickSummary) => void;
  readonly onTickError?: (error: unknown) => void;
};

export type ReminderWorkerLoop = {
  readonly stop: () => Promise<void>;
};

type VerifiedHost = {
  readonly id: MemberId;
  readonly displayName: DisplayName;
  readonly handle: Handle;
  readonly timezone: IanaTimezone;
};

type ActiveOccasionWithHost = {
  readonly id: OccasionId;
  readonly host: VerifiedHost;
  readonly kind: "one_off" | "annual" | "default_birthday";
  readonly title: OccasionTitle;
  readonly message: OccasionMessage | undefined;
  readonly date: PlainDate;
  readonly localTime: LocalTime | undefined;
  readonly leadDays: LeadDays;
  readonly audienceKind: "all_friends" | "selected_friends";
  readonly links: OccasionLinks;
};

type VerifiedRecipient = {
  readonly id: MemberId;
  readonly email: EmailAddress;
  readonly displayName: DisplayName;
};

type ActiveOccasionQueryRow = {
  readonly id: string;
  readonly hostId: string;
  readonly hostDisplayName: string;
  readonly hostHandle: string;
  readonly hostTimezone: string;
  readonly title: string;
  readonly message: string | null;
  readonly recurrenceKind: string;
  readonly isDefaultBirthday: boolean;
  readonly occasionDate: string;
  readonly localTime: string | null;
  readonly leadDays: number;
  readonly audienceKind: string;
  readonly facebookUrl: string | null;
  readonly websiteUrl: string | null;
  readonly googleMapsUrl: string | null;
  readonly externalSignupUrl: string | null;
};

type RecipientRow = {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
};

type ClaimDispatchOutcome =
  | {
      readonly kind: "claimed";
      readonly dispatchId: string;
      readonly occasion: ActiveOccasionWithHost;
      readonly occurrence: ScheduledOccurrence;
    }
  | { readonly kind: "already_dispatched" }
  | { readonly kind: "ineligible" };

type DispatchOutcome = "sent" | "failed" | "skipped_already_dispatched" | "ineligible";

function parsePersistedUrl(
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

function resolveOccasionKind(
  row: Pick<ActiveOccasionQueryRow, "id" | "isDefaultBirthday" | "recurrenceKind">,
): "one_off" | "annual" | "default_birthday" {
  if (row.isDefaultBirthday) {
    if (row.recurrenceKind !== "annual") {
      throw new Error(`Corrupt default birthday occasion row: ${row.id}`);
    }
    return "default_birthday";
  }
  if (row.recurrenceKind === "one_off" || row.recurrenceKind === "annual") {
    return row.recurrenceKind;
  }
  throw new Error(`Corrupt recurrence_kind for occasion ${row.id}: ${row.recurrenceKind}`);
}

function resolveAudienceKind(
  row: Pick<ActiveOccasionQueryRow, "id" | "audienceKind">,
): "all_friends" | "selected_friends" {
  if (row.audienceKind === "all_friends" || row.audienceKind === "selected_friends") {
    return row.audienceKind;
  }
  throw new Error(`Corrupt audience_kind for occasion ${row.id}: ${row.audienceKind}`);
}

function hydrateOptionalOccasionDetails(
  row: Pick<ActiveOccasionQueryRow, "id" | "message" | "localTime">,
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

function hydrateActiveOccasionWithHost(row: ActiveOccasionQueryRow): ActiveOccasionWithHost {
  const id = createOccasionId(row.id);
  const hostId = createMemberId(row.hostId);
  const hostDisplayName = createDisplayName(row.hostDisplayName);
  const hostHandle = createHandle(row.hostHandle);
  const hostTimezone = createIanaTimezone(row.hostTimezone);
  const title = createOccasionTitle(row.title);
  const date = createPlainDate(row.occasionDate);
  const leadDays = createLeadDays(row.leadDays);

  if (
    !id.ok ||
    !hostId.ok ||
    !hostDisplayName.ok ||
    !hostHandle.ok ||
    !hostTimezone.ok ||
    !title.ok ||
    !date.ok ||
    !leadDays.ok
  ) {
    throw new Error(`Corrupt persisted occasion/host row: ${row.id}`);
  }

  const optionalDetails = hydrateOptionalOccasionDetails(row);
  return {
    id: id.value,
    host: {
      id: hostId.value,
      displayName: hostDisplayName.value,
      handle: hostHandle.value,
      timezone: hostTimezone.value,
    },
    kind: resolveOccasionKind(row),
    title: title.value,
    message: optionalDetails.message,
    date: date.value,
    localTime: optionalDetails.localTime,
    leadDays: leadDays.value,
    audienceKind: resolveAudienceKind(row),
    links: {
      facebookUrl: parsePersistedUrl(row.facebookUrl, "facebook_url", row.id),
      websiteUrl: parsePersistedUrl(row.websiteUrl, "website_url", row.id),
      googleMapsUrl: parsePersistedUrl(row.googleMapsUrl, "google_maps_url", row.id),
      externalSignupUrl: parsePersistedUrl(row.externalSignupUrl, "external_signup_url", row.id),
    },
  };
}

function hydrateRecipient(row: RecipientRow): VerifiedRecipient {
  const id = createMemberId(row.id);
  const email = createEmailAddress(row.email);
  const displayName = createDisplayName(row.displayName);
  if (!id.ok || !email.ok || !displayName.ok) {
    throw new Error(`Corrupt persisted recipient member row: ${row.id}`);
  }
  return {
    id: id.value,
    email: email.value,
    displayName: displayName.value,
  };
}

function toSchedulableActiveOccasion(occasion: ActiveOccasionWithHost): SchedulableOccasion {
  const lifecycle = createActiveOccasionState();
  switch (occasion.kind) {
    case "one_off":
      return { kind: "one_off", date: occasion.date, leadDays: occasion.leadDays, lifecycle };
    case "annual":
      return { kind: "annual", date: occasion.date, leadDays: occasion.leadDays, lifecycle };
    case "default_birthday":
      return {
        kind: "default_birthday",
        date: occasion.date,
        leadDays: occasion.leadDays,
        lifecycle,
      };
  }
}

async function loadActiveOccasionsForVerifiedHosts(
  db: DatabaseClient,
): Promise<readonly ActiveOccasionWithHost[]> {
  const rows = await db.db
    .select({
      id: occasions.id,
      hostId: occasions.hostId,
      hostDisplayName: members.displayName,
      hostHandle: members.handle,
      hostTimezone: members.timezone,
      title: occasions.title,
      message: occasions.message,
      recurrenceKind: occasions.recurrenceKind,
      isDefaultBirthday: occasions.isDefaultBirthday,
      occasionDate: occasions.occasionDate,
      localTime: occasions.localTime,
      leadDays: occasions.leadDays,
      audienceKind: occasions.audienceKind,
      facebookUrl: occasions.facebookUrl,
      websiteUrl: occasions.websiteUrl,
      googleMapsUrl: occasions.googleMapsUrl,
      externalSignupUrl: occasions.externalSignupUrl,
    })
    .from(occasions)
    .innerJoin(members, eq(occasions.hostId, members.id))
    .where(and(eq(occasions.status, "active"), isNotNull(members.emailVerifiedAt)))
    .orderBy(asc(occasions.occasionDate), asc(occasions.id));

  return rows.map(hydrateActiveOccasionWithHost);
}

async function loadAcceptedFriendIds(
  db: DatabaseClient,
  hostId: MemberId,
): Promise<readonly MemberId[]> {
  const rows = await db.db
    .select({
      id: friendships.id,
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
    const rawFriendId = row.memberLowId === hostId ? row.memberHighId : row.memberLowId;
    const parsed = createMemberId(rawFriendId);
    if (!parsed.ok) {
      throw new Error(`Corrupt member id in friendships row ${row.id}: ${rawFriendId}`);
    }
    friendIds.push(parsed.value);
  }
  return friendIds;
}

async function loadVerifiedRecipientsForOccasion(
  db: DatabaseClient,
  occasion: ActiveOccasionWithHost,
): Promise<readonly VerifiedRecipient[]> {
  const acceptedFriendIds = await loadAcceptedFriendIds(db, occasion.host.id);
  if (acceptedFriendIds.length === 0) {
    return [];
  }

  let candidateIds = acceptedFriendIds;
  if (occasion.audienceKind === "selected_friends") {
    const inviteeRows = await db.db
      .select({ memberId: occasionInvitees.memberId })
      .from(occasionInvitees)
      .where(
        and(
          eq(occasionInvitees.occasionId, occasion.id),
          inArray(occasionInvitees.memberId, [...acceptedFriendIds]),
        ),
      );
    candidateIds = inviteeRows.map((row) => {
      const parsed = createMemberId(row.memberId);
      if (!parsed.ok) {
        throw new Error(`Corrupt member_id in occasion_invitees: ${row.memberId}`);
      }
      return parsed.value;
    });
  }

  if (candidateIds.length === 0) {
    return [];
  }

  const recipientRows = await db.db
    .select({
      id: members.id,
      email: members.email,
      displayName: members.displayName,
    })
    .from(members)
    .where(and(inArray(members.id, [...candidateIds]), isNotNull(members.emailVerifiedAt)))
    .orderBy(asc(members.id));

  return recipientRows.map(hydrateRecipient);
}

type HostProfileRow = {
  readonly id: string;
  readonly displayName: string;
  readonly handle: string;
  readonly timezone: string;
};

async function lockAcceptedFriendshipInTx(
  tx: DatabaseTransaction,
  hostId: MemberId,
  recipientId: MemberId,
): Promise<boolean> {
  const pair = createMemberPair(hostId, recipientId);
  if (!pair.ok) {
    return false;
  }

  // Lock friendships FOR SHARE before occasions FOR SHARE to match updateOccasion/unfriend lock order.
  const friendshipRows = await tx
    .select({ id: friendships.id })
    .from(friendships)
    .where(
      and(
        eq(friendships.memberLowId, pair.value.memberLowId),
        eq(friendships.memberHighId, pair.value.memberHighId),
        eq(friendships.status, "accepted"),
      ),
    )
    .for("share")
    .limit(1);
  return friendshipRows.length > 0;
}

async function loadVerifiedHostIfPairVerifiedInTx(
  tx: DatabaseTransaction,
  hostId: MemberId,
  recipientId: MemberId,
): Promise<HostProfileRow | undefined> {
  const verifiedMembers = await tx
    .select({
      id: members.id,
      displayName: members.displayName,
      handle: members.handle,
      timezone: members.timezone,
    })
    .from(members)
    .where(and(inArray(members.id, [hostId, recipientId]), isNotNull(members.emailVerifiedAt)));
  if (verifiedMembers.length !== 2) {
    return undefined;
  }
  return verifiedMembers.find((member) => member.id === hostId);
}

async function isSelectedInviteeInTx(
  tx: DatabaseTransaction,
  occasionId: OccasionId,
  recipientId: MemberId,
): Promise<boolean> {
  const inviteeRows = await tx
    .select({ memberId: occasionInvitees.memberId })
    .from(occasionInvitees)
    .where(
      and(eq(occasionInvitees.occasionId, occasionId), eq(occasionInvitees.memberId, recipientId)),
    )
    .limit(1);
  return inviteeRows.length > 0;
}

async function lockEligibleDueOccasionInTx(
  tx: DatabaseTransaction,
  params: {
    readonly occasionId: OccasionId;
    readonly hostId: MemberId;
    readonly recipientId: MemberId;
    readonly claimedAt: UtcTimestamp;
  },
): Promise<
  | { readonly occasion: ActiveOccasionWithHost; readonly occurrence: ScheduledOccurrence }
  | undefined
> {
  if (!(await lockAcceptedFriendshipInTx(tx, params.hostId, params.recipientId))) {
    return undefined;
  }

  const occasionRows = await tx
    .select()
    .from(occasions)
    .where(and(eq(occasions.id, params.occasionId), eq(occasions.hostId, params.hostId)))
    .for("share")
    .limit(1);
  const occasionRow = occasionRows[0];
  if (occasionRow?.status !== "active") {
    return undefined;
  }

  const hostRow = await loadVerifiedHostIfPairVerifiedInTx(tx, params.hostId, params.recipientId);
  if (hostRow === undefined) {
    return undefined;
  }

  if (
    occasionRow.audienceKind === "selected_friends" &&
    !(await isSelectedInviteeInTx(tx, params.occasionId, params.recipientId))
  ) {
    return undefined;
  }

  const freshOccasion = hydrateActiveOccasionWithHost({
    ...occasionRow,
    hostDisplayName: hostRow.displayName,
    hostHandle: hostRow.handle,
    hostTimezone: hostRow.timezone,
  });

  const evaluation = evaluateOccasionReminderSchedule(
    toSchedulableActiveOccasion(freshOccasion),
    freshOccasion.host.timezone,
    params.claimedAt,
  );
  if (evaluation.kind !== "due") {
    return undefined;
  }

  return {
    occasion: freshOccasion,
    occurrence: evaluation.occurrence,
  };
}

async function claimDispatchInTx(
  db: DatabaseClient,
  params: {
    readonly occasionId: OccasionId;
    readonly hostId: MemberId;
    readonly recipientId: MemberId;
    readonly claimedAt: UtcTimestamp;
  },
): Promise<ClaimDispatchOutcome> {
  const claimedAtDate = new Date(toEpochMs(params.claimedAt));

  return db.db.transaction(async (tx) => {
    const verifiedDue = await lockEligibleDueOccasionInTx(tx, params);
    if (verifiedDue === undefined) {
      return { kind: "ineligible" };
    }

    const dispatchId = randomUUID();
    const inserted = await tx
      .insert(occasionReminderDispatches)
      .values({
        id: dispatchId,
        occasionId: verifiedDue.occasion.id,
        occurrenceYear: verifiedDue.occurrence.occurrenceYear,
        recipientMemberId: params.recipientId,
        status: "pending",
        scheduledFor: new Date(toEpochMs(verifiedDue.occurrence.scheduledFor)),
        sentAt: null,
        failedAt: null,
        failureReason: null,
        createdAt: claimedAtDate,
        updatedAt: claimedAtDate,
      })
      .onConflictDoNothing({
        target: [
          occasionReminderDispatches.occasionId,
          occasionReminderDispatches.occurrenceYear,
          occasionReminderDispatches.recipientMemberId,
        ],
      })
      .returning({ id: occasionReminderDispatches.id });

    const row = inserted[0];
    if (row === undefined) {
      return { kind: "already_dispatched" };
    }
    return {
      kind: "claimed",
      dispatchId: row.id,
      occasion: verifiedDue.occasion,
      occurrence: verifiedDue.occurrence,
    };
  });
}

function collectLinkEntries(
  links: OccasionLinks,
): readonly { readonly label: string; readonly url: SafeHttpUrl }[] {
  const entries: { readonly label: string; readonly url: SafeHttpUrl }[] = [];
  if (links.facebookUrl !== undefined) {
    entries.push({ label: "Facebook", url: links.facebookUrl });
  }
  if (links.websiteUrl !== undefined) {
    entries.push({ label: "Website", url: links.websiteUrl });
  }
  if (links.googleMapsUrl !== undefined) {
    entries.push({ label: "Google Maps", url: links.googleMapsUrl });
  }
  if (links.externalSignupUrl !== undefined) {
    entries.push({ label: "External signup", url: links.externalSignupUrl });
  }
  return entries;
}

function buildReminderEmail(params: {
  readonly occasion: ActiveOccasionWithHost;
  readonly occurrence: ScheduledOccurrence;
  readonly recipient: VerifiedRecipient;
  readonly rsvpUrl: string;
}): EmailMessage {
  const { occasion, occurrence, recipient, rsvpUrl } = params;
  const dateDisplay =
    occasion.localTime !== undefined
      ? `${occurrence.occurrenceDate} at ${occasion.localTime} (${occasion.host.timezone})`
      : `${occurrence.occurrenceDate} (${occasion.host.timezone})`;
  const links = collectLinkEntries(occasion.links);

  const textLines: string[] = [
    `Hi ${recipient.displayName},`,
    "",
    `Reminder from ${occasion.host.displayName} (@${occasion.host.handle}):`,
    occasion.title,
    `Date: ${dateDisplay}`,
  ];
  if (occasion.message !== undefined) {
    textLines.push("", occasion.message);
  }
  if (links.length > 0) {
    textLines.push("", "Links:");
    for (const entry of links) {
      textLines.push(`- ${entry.label}: ${entry.url}`);
    }
  }
  textLines.push("", "Let them know if you can make it:", rsvpUrl);

  const htmlParts: string[] = [
    `<p>Hi ${escapeHtml(recipient.displayName)},</p>`,
    `<p>Reminder from <strong>${escapeHtml(occasion.host.displayName)}</strong> (@${escapeHtml(occasion.host.handle)}):</p>`,
    `<h2>${escapeHtml(occasion.title)}</h2>`,
    `<p><strong>Date:</strong> ${escapeHtml(dateDisplay)}</p>`,
  ];
  if (occasion.message !== undefined) {
    htmlParts.push(`<p>${escapeHtml(occasion.message).replaceAll("\n", "<br>")}</p>`);
  }
  if (links.length > 0) {
    const items = links
      .map(
        (entry) =>
          `<li>${escapeHtml(entry.label)}: <a href="${escapeHtml(entry.url)}">${escapeHtml(entry.url)}</a></li>`,
      )
      .join("");
    htmlParts.push(`<ul>${items}</ul>`);
  }
  htmlParts.push(`<p><a href="${escapeHtml(rsvpUrl)}">Confirm your RSVP</a></p>`);

  return {
    to: recipient.email,
    subject: `Reminder: ${occasion.title} (${occurrence.occurrenceDate})`,
    text: textLines.join("\n"),
    html: htmlParts.join(""),
  };
}

async function markDispatchSent(
  db: DatabaseClient,
  dispatchId: string,
  sentAt: UtcTimestamp,
): Promise<void> {
  const sentAtDate = new Date(toEpochMs(sentAt));
  await db.db
    .update(occasionReminderDispatches)
    .set({
      status: "sent",
      sentAt: sentAtDate,
      failedAt: null,
      failureReason: null,
      updatedAt: sentAtDate,
    })
    .where(eq(occasionReminderDispatches.id, dispatchId));
}

async function markDispatchFailed(
  db: DatabaseClient,
  dispatchId: string,
  failedAt: UtcTimestamp,
  failureReason: string,
): Promise<void> {
  const failedAtDate = new Date(toEpochMs(failedAt));
  await db.db
    .update(occasionReminderDispatches)
    .set({
      status: "failed",
      sentAt: null,
      failedAt: failedAtDate,
      failureReason,
      updatedAt: failedAtDate,
    })
    .where(eq(occasionReminderDispatches.id, dispatchId));
}

async function dispatchSingleReminder(
  deps: ReminderWorkerDeps,
  normalizedAppBaseUrl: string,
  occasionId: OccasionId,
  hostId: MemberId,
  recipient: VerifiedRecipient,
): Promise<DispatchOutcome> {
  const claim = await claimDispatchInTx(deps.db, {
    occasionId,
    hostId,
    recipientId: recipient.id,
    claimedAt: deps.clock.now(),
  });

  switch (claim.kind) {
    case "ineligible":
      return "ineligible";
    case "already_dispatched":
      return "skipped_already_dispatched";
    case "claimed":
      break;
  }

  const token = signRsvpToken(
    {
      occasionId: claim.occasion.id,
      occurrenceYear: claim.occurrence.occurrenceYear,
      memberId: recipient.id,
    },
    deps.rsvpSigningSecret,
  );
  const email = buildReminderEmail({
    occasion: claim.occasion,
    occurrence: claim.occurrence,
    recipient,
    rsvpUrl: buildRsvpUrl(normalizedAppBaseUrl, token),
  });

  let failureReason: string | undefined;
  try {
    const sendResult = await deps.emailSender.send(email);
    if (!sendResult.ok) {
      failureReason = sendResult.error.message;
    }
  } catch (error) {
    failureReason = error instanceof Error ? error.message : String(error);
  }

  if (failureReason === undefined) {
    await markDispatchSent(deps.db, claim.dispatchId, deps.clock.now());
    return "sent";
  }

  await markDispatchFailed(deps.db, claim.dispatchId, deps.clock.now(), failureReason);
  return "failed";
}

async function runReminderTickWithNormalizedBase(
  deps: ReminderWorkerDeps,
  normalizedAppBaseUrl: string,
): Promise<ReminderTickSummary> {
  const evaluatedAt = deps.clock.now();
  const activeOccasions = await loadActiveOccasionsForVerifiedHosts(deps.db);
  let dueOccasions = 0;
  let sent = 0;
  let failed = 0;
  let skippedAlreadyDispatched = 0;

  for (const occasion of activeOccasions) {
    const evaluation = evaluateOccasionReminderSchedule(
      toSchedulableActiveOccasion(occasion),
      occasion.host.timezone,
      evaluatedAt,
    );
    if (evaluation.kind !== "due") {
      continue;
    }

    dueOccasions += 1;
    const recipients = await loadVerifiedRecipientsForOccasion(deps.db, occasion);
    for (const recipient of recipients) {
      const outcome = await dispatchSingleReminder(
        deps,
        normalizedAppBaseUrl,
        occasion.id,
        occasion.host.id,
        recipient,
      );
      switch (outcome) {
        case "sent":
          sent += 1;
          break;
        case "failed":
          failed += 1;
          break;
        case "skipped_already_dispatched":
          skippedAlreadyDispatched += 1;
          break;
        case "ineligible":
          break;
      }
    }
  }

  return {
    evaluatedAt,
    activeOccasionsChecked: activeOccasions.length,
    dueOccasions,
    sent,
    failed,
    skippedAlreadyDispatched,
  };
}

export async function runReminderTick(deps: ReminderWorkerDeps): Promise<ReminderTickSummary> {
  const normalizedBase = normalizeAppBaseUrl(deps.appBaseUrl);
  if (!normalizedBase.ok) {
    throw new Error(`Invalid appBaseUrl for reminder worker: ${deps.appBaseUrl}`);
  }
  return runReminderTickWithNormalizedBase(deps, normalizedBase.value);
}

function scheduleAfter(delayMs: Milliseconds, callback: () => void): ReturnType<typeof setTimeout> {
  return setTimeout(callback, delayMs);
}

export function startReminderWorkerLoop(options: ReminderWorkerLoopOptions): ReminderWorkerLoop {
  const normalizedBase = normalizeAppBaseUrl(options.appBaseUrl);
  if (!normalizedBase.ok) {
    throw new Error(`Invalid appBaseUrl for reminder worker loop: ${options.appBaseUrl}`);
  }
  const normalizedAppBaseUrl = normalizedBase.value;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlightTick: Promise<void> | undefined;

  const scheduleNext = (): void => {
    if (stopped) {
      return;
    }
    timer = scheduleAfter(options.pollIntervalMs, () => {
      timer = undefined;
      triggerTick();
    });
  };

  const triggerTick = (): void => {
    if (stopped || inFlightTick !== undefined) {
      return;
    }

    inFlightTick = runReminderTickWithNormalizedBase(options, normalizedAppBaseUrl)
      .then((summary) => {
        options.onTickComplete?.(summary);
      })
      .catch((error: unknown) => {
        options.onTickError?.(error);
      })
      .finally(() => {
        inFlightTick = undefined;
        scheduleNext();
      });
  };

  if (options.runImmediately ?? true) {
    triggerTick();
  } else {
    scheduleNext();
  }

  return {
    async stop(): Promise<void> {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (inFlightTick !== undefined) {
        await inFlightTick;
      }
    },
  };
}
