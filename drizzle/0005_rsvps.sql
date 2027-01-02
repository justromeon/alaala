CREATE TABLE "rsvps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"occasion_id" uuid NOT NULL,
	"occurrence_year" integer NOT NULL,
	"member_id" uuid NOT NULL,
	"response" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rsvps_unique_member_occurrence" UNIQUE("occasion_id","occurrence_year","member_id"),
	CONSTRAINT "rsvps_response_check" CHECK ("rsvps"."response" IN ('going', 'not_going')),
	CONSTRAINT "rsvps_occurrence_year_check" CHECK ("rsvps"."occurrence_year" >= 1 AND "rsvps"."occurrence_year" <= 9999)
);
--> statement-breakpoint
ALTER TABLE "rsvps" ADD CONSTRAINT "rsvps_occasion_id_occasions_id_fk" FOREIGN KEY ("occasion_id") REFERENCES "public"."occasions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvps" ADD CONSTRAINT "rsvps_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rsvps_occasion_year_idx" ON "rsvps" USING btree ("occasion_id","occurrence_year");--> statement-breakpoint
CREATE INDEX "rsvps_member_id_idx" ON "rsvps" USING btree ("member_id");