CREATE TYPE "public"."audience_broadcast_status" AS ENUM('draft', 'scheduled', 'sending', 'done', 'cancelled', 'failed');--> statement-breakpoint
CREATE TYPE "public"."audience_delivery_status" AS ENUM('pending', 'sent', 'failed', 'blocked', 'unreachable');--> statement-breakpoint
CREATE TYPE "public"."audience_subscriber_source" AS ENUM('join_request', 'chat_member');--> statement-breakpoint
CREATE TYPE "public"."audience_subscriber_status" AS ENUM('requested', 'member', 'left', 'declined');--> statement-breakpoint
CREATE TABLE "broadcast_deliveries" (
	"broadcast_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"telegram_user_id" bigint NOT NULL,
	"status" "audience_delivery_status" DEFAULT 'pending' NOT NULL,
	"error_code" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "broadcast_deliveries_broadcast_id_telegram_user_id_pk" PRIMARY KEY("broadcast_id","telegram_user_id")
);
--> statement-breakpoint
CREATE TABLE "broadcasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"channel_ids" uuid[] NOT NULL,
	"content" jsonb NOT NULL,
	"send_at" timestamp with time zone,
	"status" "audience_broadcast_status" DEFAULT 'draft' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"blocked" integer DEFAULT 0 NOT NULL,
	"unreachable" integer DEFAULT 0 NOT NULL,
	"cursor_user_id" bigint DEFAULT 0 NOT NULL,
	"progress_chat_id" bigint,
	"progress_message_id" integer,
	"created_by" bigint NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "join_settings" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"auto_approve" boolean DEFAULT false NOT NULL,
	"approve_delay_seconds" integer DEFAULT 0 NOT NULL,
	"welcome_enabled" boolean DEFAULT false NOT NULL,
	"start_button_enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "join_settings_approve_delay_seconds_check" CHECK ("join_settings"."approve_delay_seconds" >= 0 and "join_settings"."approve_delay_seconds" <= 86400)
);
--> statement-breakpoint
CREATE TABLE "subscribers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"telegram_user_id" bigint NOT NULL,
	"user_chat_id" bigint,
	"status" "audience_subscriber_status" NOT NULL,
	"source" "audience_subscriber_source" NOT NULL,
	"invite_link_name" text,
	"language_code" text,
	"requested_at" timestamp with time zone,
	"joined_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"reachable" boolean DEFAULT false NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"last_dm_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "welcome_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"content" jsonb NOT NULL,
	"delay_seconds" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "welcome_messages_position_check" CHECK ("welcome_messages"."position" between 1 and 5),
	CONSTRAINT "welcome_messages_delay_seconds_check" CHECK ("welcome_messages"."delay_seconds" >= 0 and "welcome_messages"."delay_seconds" <= 180)
);
--> statement-breakpoint
ALTER TABLE "broadcast_deliveries" ADD CONSTRAINT "broadcast_deliveries_broadcast_id_broadcasts_id_fk" FOREIGN KEY ("broadcast_id") REFERENCES "public"."broadcasts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "welcome_messages" ADD CONSTRAINT "welcome_messages_channel_id_join_settings_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."join_settings"("channel_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "broadcast_deliveries_tenant_id_idx" ON "broadcast_deliveries" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "broadcasts_tenant_number_uq" ON "broadcasts" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "broadcasts_tenant_status_idx" ON "broadcasts" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "join_settings_tenant_id_idx" ON "join_settings" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscribers_channel_user_uq" ON "subscribers" USING btree ("channel_id","telegram_user_id");--> statement-breakpoint
CREATE INDEX "subscribers_tenant_id_idx" ON "subscribers" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "subscribers_channel_status_idx" ON "subscribers" USING btree ("channel_id","status");--> statement-breakpoint
CREATE INDEX "subscribers_tenant_user_idx" ON "subscribers" USING btree ("tenant_id","telegram_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "welcome_messages_channel_position_uq" ON "welcome_messages" USING btree ("channel_id","position");--> statement-breakpoint
CREATE INDEX "welcome_messages_tenant_id_idx" ON "welcome_messages" USING btree ("tenant_id");