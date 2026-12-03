CREATE TABLE "notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"kind" text NOT NULL,
	"title" text,
	"content" jsonb NOT NULL,
	"source" text NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"actor" bigint,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"note_id" uuid,
	"channel_id" uuid,
	"kind" text DEFAULT 'regular' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"publish_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"message_ids" bigint[] DEFAULT '{}' NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"editor_telegram_user_id" bigint NOT NULL,
	"parent_post_id" uuid,
	"last_error_code" text,
	"last_error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"minute_of_day" smallint NOT NULL,
	"profile" text DEFAULT 'regular' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "post_events" ADD CONSTRAINT "post_events_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notes_tenant_number_uq" ON "notes" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "notes_tenant_kind_idx" ON "notes" USING btree ("tenant_id","kind","updated_at");--> statement-breakpoint
CREATE INDEX "post_events_tenant_id_idx" ON "post_events" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "post_events_post_at_idx" ON "post_events" USING btree ("post_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "posts_tenant_number_uq" ON "posts" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "posts_tenant_status_publish_idx" ON "posts" USING btree ("tenant_id","status","publish_at");--> statement-breakpoint
CREATE INDEX "posts_channel_publish_idx" ON "posts" USING btree ("channel_id","publish_at");--> statement-breakpoint
CREATE INDEX "posts_note_idx" ON "posts" USING btree ("note_id");--> statement-breakpoint
CREATE INDEX "posts_parent_idx" ON "posts" USING btree ("parent_post_id");--> statement-breakpoint
CREATE INDEX "slots_tenant_id_idx" ON "slots" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "slots_channel_time_uq" ON "slots" USING btree ("channel_id","weekday","minute_of_day","profile");