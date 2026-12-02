CREATE TABLE "ad_deals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"advertiser_id" uuid,
	"price_minor" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'RUB' NOT NULL,
	"paid" boolean DEFAULT false NOT NULL,
	"paid_at" timestamp with time zone,
	"erid" text,
	"ad_label" jsonb DEFAULT '{"enabled":true}'::jsonb NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "advertisers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"name" text NOT NULL,
	"legal_name" text,
	"inn" text,
	"contact" text,
	"notes" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_member_snapshots" (
	"channel_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"date" date NOT NULL,
	"members_count" integer NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	CONSTRAINT "channel_member_snapshots_channel_id_date_pk" PRIMARY KEY("channel_id","date")
);
--> statement-breakpoint
CREATE TABLE "finance_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"channel_id" uuid NOT NULL,
	"date" date NOT NULL,
	"kind" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text DEFAULT 'RUB' NOT NULL,
	"category" text NOT NULL,
	"comment" text,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "link_clicks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"telegram_user_id" bigint
);
--> statement-breakpoint
CREATE TABLE "post_stats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"checkpoint" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"views" integer,
	"forwards" integer,
	"reactions" jsonb,
	"clicks" integer
);
--> statement-breakpoint
CREATE TABLE "report_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"telegram_user_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracked_links" (
	"code" text PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"button_index" integer NOT NULL,
	"target_url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_deals" ADD CONSTRAINT "ad_deals_advertiser_id_advertisers_id_fk" FOREIGN KEY ("advertiser_id") REFERENCES "public"."advertisers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_clicks" ADD CONSTRAINT "link_clicks_code_tracked_links_code_fk" FOREIGN KEY ("code") REFERENCES "public"."tracked_links"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_deals_tenant_id_idx" ON "ad_deals" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ad_deals_post_uq" ON "ad_deals" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "ad_deals_advertiser_idx" ON "ad_deals" USING btree ("advertiser_id");--> statement-breakpoint
CREATE INDEX "advertisers_tenant_id_idx" ON "advertisers" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "advertisers_tenant_number_uq" ON "advertisers" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "advertisers_tenant_name_idx" ON "advertisers" USING btree ("tenant_id","name");--> statement-breakpoint
CREATE INDEX "channel_member_snapshots_tenant_id_idx" ON "channel_member_snapshots" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "finance_entries_tenant_id_idx" ON "finance_entries" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_entries_tenant_number_uq" ON "finance_entries" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "finance_entries_tenant_channel_date_idx" ON "finance_entries" USING btree ("tenant_id","channel_id","date");--> statement-breakpoint
CREATE INDEX "link_clicks_tenant_id_idx" ON "link_clicks" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "link_clicks_code_idx" ON "link_clicks" USING btree ("code");--> statement-breakpoint
CREATE INDEX "link_clicks_tenant_at_idx" ON "link_clicks" USING btree ("tenant_id","at");--> statement-breakpoint
CREATE INDEX "post_stats_tenant_id_idx" ON "post_stats" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "post_stats_post_idx" ON "post_stats" USING btree ("post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "post_stats_post_checkpoint_uq" ON "post_stats" USING btree ("post_id","checkpoint") WHERE "post_stats"."checkpoint" <> 'manual';--> statement-breakpoint
CREATE INDEX "report_subscriptions_tenant_id_idx" ON "report_subscriptions" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "report_subscriptions_tenant_user_kind_uq" ON "report_subscriptions" USING btree ("tenant_id","telegram_user_id","kind");--> statement-breakpoint
CREATE INDEX "tracked_links_tenant_id_idx" ON "tracked_links" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tracked_links_post_button_uq" ON "tracked_links" USING btree ("post_id","button_index");