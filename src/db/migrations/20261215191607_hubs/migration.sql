CREATE TABLE "bot"."hubs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bot"."hubs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"version" integer DEFAULT 1 NOT NULL,
	"channel_id" text NOT NULL UNIQUE,
	"base_string" text NOT NULL,
	"permission_source" text DEFAULT 'category' NOT NULL,
	"moderator_role_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"user_limit" integer DEFAULT 0 NOT NULL,
	"bitrate" integer DEFAULT 64000 NOT NULL,
	"delete_delay_minutes" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"renaming_allowed" boolean DEFAULT true NOT NULL,
	"locking_allowed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "hubs_permission_source" CHECK ("permission_source" in ('category', 'hub_channel'))
);
--> statement-breakpoint
CREATE TABLE "bot"."spawned_channels" (
	"channel_id" text PRIMARY KEY,
	"hub_id" integer,
	"number" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bot"."spawned_channels" ADD CONSTRAINT "spawned_channels_hub_id_hubs_id_fkey" FOREIGN KEY ("hub_id") REFERENCES "bot"."hubs"("id") ON DELETE SET NULL;