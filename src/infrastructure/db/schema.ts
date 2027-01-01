import { sql } from "drizzle-orm";
import { check, date, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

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
