CREATE TABLE "friendships" (
	"id" uuid PRIMARY KEY NOT NULL,
	"member_low_id" uuid NOT NULL,
	"member_high_id" uuid NOT NULL,
	"requester_id" uuid NOT NULL,
	"status" text NOT NULL,
	"accepted_at" timestamp with time zone,
	"declined_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "friendships_member_pair_unique" UNIQUE("member_low_id","member_high_id"),
	CONSTRAINT "friendships_canonical_pair_check" CHECK ("friendships"."member_low_id" < "friendships"."member_high_id"),
	CONSTRAINT "friendships_requester_in_pair_check" CHECK ("friendships"."requester_id" = "friendships"."member_low_id" OR "friendships"."requester_id" = "friendships"."member_high_id"),
	CONSTRAINT "friendships_status_check" CHECK ("friendships"."status" IN ('pending', 'accepted', 'declined', 'cancelled')),
	CONSTRAINT "friendships_status_timestamps_check" CHECK (("friendships"."status" = 'pending' AND "friendships"."accepted_at" IS NULL AND "friendships"."declined_at" IS NULL AND "friendships"."cancelled_at" IS NULL) OR ("friendships"."status" = 'accepted' AND "friendships"."accepted_at" IS NOT NULL AND "friendships"."declined_at" IS NULL AND "friendships"."cancelled_at" IS NULL) OR ("friendships"."status" = 'declined' AND "friendships"."accepted_at" IS NULL AND "friendships"."declined_at" IS NOT NULL AND "friendships"."cancelled_at" IS NULL) OR ("friendships"."status" = 'cancelled' AND "friendships"."accepted_at" IS NULL AND "friendships"."declined_at" IS NULL AND "friendships"."cancelled_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_member_low_id_members_id_fk" FOREIGN KEY ("member_low_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_member_high_id_members_id_fk" FOREIGN KEY ("member_high_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_requester_id_members_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "friendships_member_high_id_idx" ON "friendships" USING btree ("member_high_id");--> statement-breakpoint
CREATE INDEX "friendships_status_idx" ON "friendships" USING btree ("status");