ALTER TABLE "bot"."spawned_channels" ADD COLUMN "locked_by" text;--> statement-breakpoint
ALTER TABLE "bot"."spawned_channels" ADD COLUMN "lock_notice_id" text;