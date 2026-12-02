ALTER TABLE "posts" ADD COLUMN "pinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "unpinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "delete_reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "repeat_slot_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "posts_parent_repeat_slot_uq" ON "posts" USING btree ("parent_post_id","repeat_slot_at");