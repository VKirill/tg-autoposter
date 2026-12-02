CREATE TABLE "media_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"media_key" text NOT NULL,
	"settings_hash" text,
	"error_code" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"details" jsonb,
	"requested_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "processed_media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"original_file_unique_id" text NOT NULL,
	"settings_hash" text NOT NULL,
	"media_type" text NOT NULL,
	"processed_file_id" text NOT NULL,
	"processed_file_unique_id" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"duration_sec" integer,
	"size_bytes" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "media_jobs_post_kind_uq" ON "media_jobs" USING btree ("post_id","kind");--> statement-breakpoint
CREATE INDEX "media_jobs_tenant_idx" ON "media_jobs" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "processed_media_item_uq" ON "processed_media" USING btree ("post_id","kind","original_file_unique_id","settings_hash");--> statement-breakpoint
CREATE INDEX "processed_media_tenant_idx" ON "processed_media" USING btree ("tenant_id");