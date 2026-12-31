CREATE TABLE "bot"."recording_roles" (
	"one" boolean PRIMARY KEY DEFAULT true,
	"role_ids" jsonb NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "recording_roles_one_row" CHECK ("one")
);
--> statement-breakpoint
CREATE TABLE "bot"."recordings" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bot"."recordings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"channel_id" text NOT NULL,
	"channel_name" text NOT NULL,
	"starter_id" text NOT NULL,
	"starter_name" text NOT NULL,
	"recorder_id" text NOT NULL,
	"notice_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_at" timestamp with time zone,
	"ended" text,
	"speakers" jsonb DEFAULT '[]' NOT NULL,
	"files" text DEFAULT 'building' NOT NULL,
	"share_key" text UNIQUE
);
