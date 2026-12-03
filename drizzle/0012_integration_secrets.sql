CREATE TYPE "public"."integration_secret_kind" AS ENUM('notion');--> statement-breakpoint
CREATE TABLE "integration_secrets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"telegram_user_id" bigint NOT NULL,
	"kind" "integration_secret_kind" NOT NULL,
	"encrypted_value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "integration_secrets_tenant_idx" ON "integration_secrets" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_secrets_tenant_user_kind_uq" ON "integration_secrets" USING btree ("tenant_id","telegram_user_id","kind");