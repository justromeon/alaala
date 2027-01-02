import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const members = pgTable("members", {
  id: uuid("id").primaryKey(),
  email: text("email").notNull().unique(),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true, mode: "date" }),
  passwordHash: text("password_hash").notNull(),
  handle: text("handle").notNull().unique(),
  displayName: text("display_name").notNull(),
  birthdate: date("birthdate", { mode: "string" }).notNull(),
  timezone: text("timezone").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey(),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("sessions_member_id_idx").on(table.memberId)],
);

export const emailVerificationTokens = pgTable(
  "email_verification_tokens",
  {
    id: uuid("id").primaryKey(),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("email_verification_tokens_member_id_idx").on(table.memberId)],
);

export const friendships = pgTable(
  "friendships",
  {
    id: uuid("id").primaryKey(),
    memberLowId: uuid("member_low_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    memberHighId: uuid("member_high_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true, mode: "date" }),
    declinedAt: timestamp("declined_at", { withTimezone: true, mode: "date" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    unique("friendships_member_pair_unique").on(table.memberLowId, table.memberHighId),
    index("friendships_member_high_id_idx").on(table.memberHighId),
    index("friendships_status_idx").on(table.status),
    check("friendships_canonical_pair_check", sql`${table.memberLowId} < ${table.memberHighId}`),
    check(
      "friendships_requester_in_pair_check",
      sql`${table.requesterId} = ${table.memberLowId} OR ${table.requesterId} = ${table.memberHighId}`,
    ),
    check(
      "friendships_status_check",
      sql`${table.status} IN ('pending', 'accepted', 'declined', 'cancelled')`,
    ),
    check(
      "friendships_status_timestamps_check",
      sql`(${table.status} = 'pending' AND ${table.acceptedAt} IS NULL AND ${table.declinedAt} IS NULL AND ${table.cancelledAt} IS NULL) OR (${table.status} = 'accepted' AND ${table.acceptedAt} IS NOT NULL AND ${table.declinedAt} IS NULL AND ${table.cancelledAt} IS NULL) OR (${table.status} = 'declined' AND ${table.acceptedAt} IS NULL AND ${table.declinedAt} IS NOT NULL AND ${table.cancelledAt} IS NULL) OR (${table.status} = 'cancelled' AND ${table.acceptedAt} IS NULL AND ${table.declinedAt} IS NULL AND ${table.cancelledAt} IS NOT NULL)`,
    ),
  ],
);

export const memories = pgTable(
  "memories",
  {
    id: uuid("id").primaryKey(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    imageKey: text("image_key").notNull(),
    caption: text("caption"),
    hiddenAt: timestamp("hidden_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    unique("memories_author_recipient_unique").on(table.authorId, table.recipientId),
    index("memories_recipient_id_idx").on(table.recipientId),
    check("memories_distinct_members_check", sql`${table.authorId} <> ${table.recipientId}`),
    check("memories_image_key_non_empty_check", sql`char_length(${table.imageKey}) > 0`),
    check(
      "memories_caption_length_check",
      sql`${table.caption} IS NULL OR (char_length(${table.caption}) >= 1 AND char_length(${table.caption}) <= 200)`,
    ),
  ],
);

export const occasions = pgTable(
  "occasions",
  {
    id: uuid("id").primaryKey(),
    hostId: uuid("host_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    message: text("message"),
    recurrenceKind: text("recurrence_kind").notNull(),
    occasionDate: date("occasion_date", { mode: "string" }).notNull(),
    localTime: text("local_time"),
    leadDays: integer("lead_days").notNull(),
    isDefaultBirthday: boolean("is_default_birthday").notNull().default(false),
    audienceKind: text("audience_kind").notNull(),
    facebookUrl: text("facebook_url"),
    websiteUrl: text("website_url"),
    googleMapsUrl: text("google_maps_url"),
    externalSignupUrl: text("external_signup_url"),
    status: text("status").notNull(),
    pausedAt: timestamp("paused_at", { withTimezone: true, mode: "date" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    index("occasions_host_id_idx").on(table.hostId),
    uniqueIndex("occasions_one_default_birthday_per_host_idx")
      .on(table.hostId)
      .where(sql`${table.isDefaultBirthday} = true`),
    check(
      "occasions_title_length_check",
      sql`char_length(${table.title}) >= 1 AND char_length(${table.title}) <= 100`,
    ),
    check(
      "occasions_message_length_check",
      sql`${table.message} IS NULL OR (char_length(${table.message}) >= 1 AND char_length(${table.message}) <= 1000)`,
    ),
    check("occasions_recurrence_kind_check", sql`${table.recurrenceKind} IN ('one_off', 'annual')`),
    check(
      "occasions_default_birthday_annual_check",
      sql`NOT ${table.isDefaultBirthday} OR ${table.recurrenceKind} = 'annual'`,
    ),
    check(
      "occasions_default_birthday_not_cancelled_check",
      sql`NOT ${table.isDefaultBirthday} OR ${table.status} <> 'cancelled'`,
    ),
    check(
      "occasions_audience_kind_check",
      sql`${table.audienceKind} IN ('all_friends', 'selected_friends')`,
    ),
    check(
      "occasions_lead_days_range_check",
      sql`${table.leadDays} >= 0 AND ${table.leadDays} <= 90`,
    ),
    check(
      "occasions_local_time_format_check",
      sql`${table.localTime} IS NULL OR ${table.localTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
    ),
    check("occasions_status_check", sql`${table.status} IN ('active', 'paused', 'cancelled')`),
    check(
      "occasions_paused_requires_annual_check",
      sql`${table.status} <> 'paused' OR ${table.recurrenceKind} = 'annual'`,
    ),
    check(
      "occasions_status_timestamps_check",
      sql`(${table.status} = 'active' AND ${table.pausedAt} IS NULL AND ${table.cancelledAt} IS NULL) OR (${table.status} = 'paused' AND ${table.pausedAt} IS NOT NULL AND ${table.cancelledAt} IS NULL) OR (${table.status} = 'cancelled' AND ${table.pausedAt} IS NULL AND ${table.cancelledAt} IS NOT NULL)`,
    ),
  ],
);

export const occasionInvitees = pgTable(
  "occasion_invitees",
  {
    occasionId: uuid("occasion_id")
      .notNull()
      .references(() => occasions.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "occasion_invitees_pk",
      columns: [table.occasionId, table.memberId],
    }),
    index("occasion_invitees_member_id_idx").on(table.memberId),
  ],
);

export const occasionReminderDispatches = pgTable(
  "occasion_reminder_dispatches",
  {
    id: uuid("id").primaryKey(),
    occasionId: uuid("occasion_id")
      .notNull()
      .references(() => occasions.id, { onDelete: "cascade" }),
    occurrenceYear: integer("occurrence_year").notNull(),
    recipientMemberId: uuid("recipient_member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true, mode: "date" }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
    failedAt: timestamp("failed_at", { withTimezone: true, mode: "date" }),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    unique("occasion_reminder_dispatches_unique_recipient_occurrence").on(
      table.occasionId,
      table.occurrenceYear,
      table.recipientMemberId,
    ),
    index("occasion_reminder_dispatches_occasion_status_idx").on(table.occasionId, table.status),
    check(
      "occasion_reminder_dispatches_status_check",
      sql`${table.status} IN ('pending', 'sent', 'failed')`,
    ),
    check(
      "occasion_reminder_dispatches_status_timestamps_check",
      sql`(${table.status} = 'pending' AND ${table.sentAt} IS NULL AND ${table.failedAt} IS NULL) OR (${table.status} = 'sent' AND ${table.sentAt} IS NOT NULL AND ${table.failedAt} IS NULL) OR (${table.status} = 'failed' AND ${table.sentAt} IS NULL AND ${table.failedAt} IS NOT NULL)`,
    ),
    check(
      "occasion_reminder_dispatches_year_check",
      sql`${table.occurrenceYear} >= 1 AND ${table.occurrenceYear} <= 9999`,
    ),
  ],
);

export const rsvps = pgTable(
  "rsvps",
  {
    id: uuid("id").primaryKey(),
    occasionId: uuid("occasion_id")
      .notNull()
      .references(() => occasions.id, { onDelete: "cascade" }),
    occurrenceYear: integer("occurrence_year").notNull(),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    response: text("response").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    unique("rsvps_unique_member_occurrence").on(
      table.occasionId,
      table.occurrenceYear,
      table.memberId,
    ),
    index("rsvps_occasion_year_idx").on(table.occasionId, table.occurrenceYear),
    index("rsvps_member_id_idx").on(table.memberId),
    check("rsvps_response_check", sql`${table.response} IN ('going', 'not_going')`),
    check(
      "rsvps_occurrence_year_check",
      sql`${table.occurrenceYear} >= 1 AND ${table.occurrenceYear} <= 9999`,
    ),
  ],
);
