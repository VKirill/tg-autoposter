CREATE TABLE "calendar_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"calendar_id" text NOT NULL,
	"calendar_summary" text NOT NULL,
	"locale" text NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone
);
--> statement-breakpoint
DROP TABLE "calendar_feeds" CASCADE;--> statement-breakpoint
CREATE INDEX "calendar_links_tenant_idx" ON "calendar_links" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_links_channel_uq" ON "calendar_links" USING btree ("channel_id");