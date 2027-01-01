CREATE TABLE "memories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"author_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"image_key" text NOT NULL,
	"caption" text,
	"hidden_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "memories_author_recipient_unique" UNIQUE("author_id","recipient_id"),
	CONSTRAINT "memories_distinct_members_check" CHECK ("memories"."author_id" <> "memories"."recipient_id"),
	CONSTRAINT "memories_image_key_non_empty_check" CHECK (char_length("memories"."image_key") > 0),
	CONSTRAINT "memories_caption_length_check" CHECK ("memories"."caption" IS NULL OR (char_length("memories"."caption") >= 1 AND char_length("memories"."caption") <= 200))
);
--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_author_id_members_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_recipient_id_members_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memories_recipient_id_idx" ON "memories" USING btree ("recipient_id");