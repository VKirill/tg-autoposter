CREATE TYPE "public"."template_profile" AS ENUM('regular', 'ad');--> statement-breakpoint
CREATE TABLE "channel_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"profile" "template_profile" NOT NULL,
	"signature" jsonb,
	"buttons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"comments_button" boolean DEFAULT false NOT NULL,
	"reactions" text[] DEFAULT '{}' NOT NULL,
	"track_clicks" boolean DEFAULT false NOT NULL,
	"watermark" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hidden_reveals" (
	"post_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"telegram_user_id" bigint NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hidden_texts" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"button_text" text NOT NULL,
	"content" jsonb NOT NULL,
	"reveal_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_defaults" (
	"channel_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"profile" "template_profile" NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"template_enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_defaults_channel_id_profile_pk" PRIMARY KEY("channel_id","profile")
);
--> statement-breakpoint
CREATE TABLE "post_keyboards" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"chat_id" bigint NOT NULL,
	"message_id" bigint NOT NULL,
	"rows" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quiz_answers" (
	"post_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"telegram_user_id" bigint NOT NULL,
	"option_index" smallint NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quizzes" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"question" text,
	"options" text[] NOT NULL,
	"correct_index" smallint NOT NULL,
	"explanation" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reaction_counters" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"emojis" text[] NOT NULL,
	"counts" integer[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reaction_votes" (
	"post_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"telegram_user_id" bigint NOT NULL,
	"emoji_index" smallint NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "channel_templates_channel_profile_uq" ON "channel_templates" USING btree ("channel_id","profile");--> statement-breakpoint
CREATE INDEX "channel_templates_tenant_idx" ON "channel_templates" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hidden_reveals_post_user_uq" ON "hidden_reveals" USING btree ("post_id","telegram_user_id");--> statement-breakpoint
CREATE INDEX "hidden_reveals_tenant_idx" ON "hidden_reveals" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "hidden_texts_tenant_idx" ON "hidden_texts" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "post_defaults_tenant_idx" ON "post_defaults" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "post_keyboards_tenant_idx" ON "post_keyboards" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quiz_answers_post_user_uq" ON "quiz_answers" USING btree ("post_id","telegram_user_id");--> statement-breakpoint
CREATE INDEX "quiz_answers_post_option_idx" ON "quiz_answers" USING btree ("post_id","option_index");--> statement-breakpoint
CREATE INDEX "quiz_answers_tenant_idx" ON "quiz_answers" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "quizzes_tenant_idx" ON "quizzes" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "reaction_counters_tenant_idx" ON "reaction_counters" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reaction_votes_post_user_uq" ON "reaction_votes" USING btree ("post_id","telegram_user_id");--> statement-breakpoint
CREATE INDEX "reaction_votes_tenant_idx" ON "reaction_votes" USING btree ("tenant_id");