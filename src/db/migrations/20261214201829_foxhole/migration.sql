CREATE TABLE "bot"."foxhole_group" (
	"one" boolean PRIMARY KEY DEFAULT true,
	"group_id" integer NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "foxhole_group_one_row" CHECK ("one")
);
--> statement-breakpoint
CREATE TABLE "bot"."foxhole_log" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bot"."foxhole_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"forum_user_id" integer NOT NULL,
	"forum_username" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"action" text NOT NULL,
	"members" jsonb NOT NULL,
	"note" jsonb
);
--> statement-breakpoint
CREATE TABLE "bot"."foxhole_records" (
	"member_id" text PRIMARY KEY,
	"note" text DEFAULT '' NOT NULL,
	"approved_internal" boolean DEFAULT false NOT NULL,
	"approved_external" boolean DEFAULT false NOT NULL,
	"display_name" text NOT NULL,
	"username" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "foxhole_records_not_empty" CHECK ("note" <> '' or "approved_internal" or "approved_external")
);
--> statement-breakpoint
CREATE TABLE "bot"."foxhole_reports" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bot"."foxhole_reports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"roles" text[] NOT NULL,
	"unit" text,
	"retry_of" integer,
	"forum_user_id" integer NOT NULL,
	"forum_username" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"outcome" text,
	"stopped_by" text,
	"members" jsonb NOT NULL
);
