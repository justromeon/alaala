CREATE TABLE "occasion_invitees" (
	"occasion_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "occasion_invitees_pk" PRIMARY KEY("occasion_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "occasion_reminder_dispatches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"occasion_id" uuid NOT NULL,
	"occurrence_year" integer NOT NULL,
	"recipient_member_id" uuid NOT NULL,
	"status" text NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"failure_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "occasion_reminder_dispatches_unique_recipient_occurrence" UNIQUE("occasion_id","occurrence_year","recipient_member_id"),
	CONSTRAINT "occasion_reminder_dispatches_status_check" CHECK ("occasion_reminder_dispatches"."status" IN ('pending', 'sent', 'failed')),
	CONSTRAINT "occasion_reminder_dispatches_status_timestamps_check" CHECK (("occasion_reminder_dispatches"."status" = 'pending' AND "occasion_reminder_dispatches"."sent_at" IS NULL AND "occasion_reminder_dispatches"."failed_at" IS NULL) OR ("occasion_reminder_dispatches"."status" = 'sent' AND "occasion_reminder_dispatches"."sent_at" IS NOT NULL AND "occasion_reminder_dispatches"."failed_at" IS NULL) OR ("occasion_reminder_dispatches"."status" = 'failed' AND "occasion_reminder_dispatches"."sent_at" IS NULL AND "occasion_reminder_dispatches"."failed_at" IS NOT NULL)),
	CONSTRAINT "occasion_reminder_dispatches_year_check" CHECK ("occasion_reminder_dispatches"."occurrence_year" >= 1 AND "occasion_reminder_dispatches"."occurrence_year" <= 9999)
);
--> statement-breakpoint
CREATE TABLE "occasions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"host_id" uuid NOT NULL,
	"title" text NOT NULL,
	"message" text,
	"recurrence_kind" text NOT NULL,
	"occasion_date" date NOT NULL,
	"local_time" text,
	"lead_days" integer NOT NULL,
	"is_default_birthday" boolean DEFAULT false NOT NULL,
	"audience_kind" text NOT NULL,
	"facebook_url" text,
	"website_url" text,
	"google_maps_url" text,
	"external_signup_url" text,
	"status" text NOT NULL,
	"paused_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "occasions_title_length_check" CHECK (char_length("occasions"."title") >= 1 AND char_length("occasions"."title") <= 100),
	CONSTRAINT "occasions_message_length_check" CHECK ("occasions"."message" IS NULL OR (char_length("occasions"."message") >= 1 AND char_length("occasions"."message") <= 1000)),
	CONSTRAINT "occasions_recurrence_kind_check" CHECK ("occasions"."recurrence_kind" IN ('one_off', 'annual')),
	CONSTRAINT "occasions_default_birthday_annual_check" CHECK (NOT "occasions"."is_default_birthday" OR "occasions"."recurrence_kind" = 'annual'),
	CONSTRAINT "occasions_default_birthday_not_cancelled_check" CHECK (NOT "occasions"."is_default_birthday" OR "occasions"."status" <> 'cancelled'),
	CONSTRAINT "occasions_audience_kind_check" CHECK ("occasions"."audience_kind" IN ('all_friends', 'selected_friends')),
	CONSTRAINT "occasions_lead_days_range_check" CHECK ("occasions"."lead_days" >= 0 AND "occasions"."lead_days" <= 90),
	CONSTRAINT "occasions_local_time_format_check" CHECK ("occasions"."local_time" IS NULL OR "occasions"."local_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "occasions_status_check" CHECK ("occasions"."status" IN ('active', 'paused', 'cancelled')),
	CONSTRAINT "occasions_paused_requires_annual_check" CHECK ("occasions"."status" <> 'paused' OR "occasions"."recurrence_kind" = 'annual'),
	CONSTRAINT "occasions_status_timestamps_check" CHECK (("occasions"."status" = 'active' AND "occasions"."paused_at" IS NULL AND "occasions"."cancelled_at" IS NULL) OR ("occasions"."status" = 'paused' AND "occasions"."paused_at" IS NOT NULL AND "occasions"."cancelled_at" IS NULL) OR ("occasions"."status" = 'cancelled' AND "occasions"."paused_at" IS NULL AND "occasions"."cancelled_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "occasion_invitees" ADD CONSTRAINT "occasion_invitees_occasion_id_occasions_id_fk" FOREIGN KEY ("occasion_id") REFERENCES "public"."occasions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "occasion_invitees" ADD CONSTRAINT "occasion_invitees_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "occasion_reminder_dispatches" ADD CONSTRAINT "occasion_reminder_dispatches_occasion_id_occasions_id_fk" FOREIGN KEY ("occasion_id") REFERENCES "public"."occasions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "occasion_reminder_dispatches" ADD CONSTRAINT "occasion_reminder_dispatches_recipient_member_id_members_id_fk" FOREIGN KEY ("recipient_member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "occasions" ADD CONSTRAINT "occasions_host_id_members_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "occasion_invitees_member_id_idx" ON "occasion_invitees" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "occasion_reminder_dispatches_occasion_status_idx" ON "occasion_reminder_dispatches" USING btree ("occasion_id","status");--> statement-breakpoint
CREATE INDEX "occasions_host_id_idx" ON "occasions" USING btree ("host_id");--> statement-breakpoint
CREATE UNIQUE INDEX "occasions_one_default_birthday_per_host_idx" ON "occasions" USING btree ("host_id") WHERE "occasions"."is_default_birthday" = true;