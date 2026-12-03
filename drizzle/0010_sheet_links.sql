CREATE TABLE "sheet_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"bot_id" uuid NOT NULL,
	"channel_id" uuid,
	"spreadsheet_id" text NOT NULL,
	"spreadsheet_title" text NOT NULL,
	"sheet_title" text NOT NULL,
	"detail" "integration_detail" DEFAULT 'busy' NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "sheet_links_tenant_idx" ON "sheet_links" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sheet_links_tenant_number_uq" ON "sheet_links" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "sheet_links_tenant_spreadsheet_uq" ON "sheet_links" USING btree ("tenant_id","spreadsheet_id");