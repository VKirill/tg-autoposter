CREATE TABLE "channel_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel_id" uuid,
	"bot_id" uuid NOT NULL,
	"role" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"max_uses" integer DEFAULT 1 NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"telegram_user_id" bigint NOT NULL,
	"role" text NOT NULL,
	"permissions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"invited_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_topics" (
	"channel_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"thread_id" integer NOT NULL,
	"name" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_topics_channel_id_thread_id_pk" PRIMARY KEY("channel_id","thread_id")
);
--> statement-breakpoint
CREATE TABLE "channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"telegram_chat_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"username" text,
	"timezone" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"deactivated_reason" text,
	"bot_rights" jsonb NOT NULL,
	"rights_checked_at" timestamp with time zone NOT NULL,
	"discussion_chat_id" bigint,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_invites" ADD CONSTRAINT "channel_invites_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_topics" ADD CONSTRAINT "channel_topics_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_invites_tenant_id_idx" ON "channel_invites" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_invites_token_hash_uq" ON "channel_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "channel_members_tenant_id_idx" ON "channel_members" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "channel_members_user_idx" ON "channel_members" USING btree ("tenant_id","telegram_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_members_channel_user_uq" ON "channel_members" USING btree ("channel_id","telegram_user_id");--> statement-breakpoint
CREATE INDEX "channel_topics_tenant_id_idx" ON "channel_topics" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "channels_tenant_id_idx" ON "channels" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channels_tenant_number_uq" ON "channels" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "channels_bot_chat_uq" ON "channels" USING btree ("bot_id","telegram_chat_id");--> statement-breakpoint
CREATE INDEX "channels_active_idx" ON "channels" USING btree ("is_active","id");