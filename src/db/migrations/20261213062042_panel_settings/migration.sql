CREATE TABLE "bot"."change_log" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bot"."change_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"forum_user_id" integer NOT NULL,
	"forum_username" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"action" text NOT NULL,
	"diff" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot"."immune_roles" (
	"one" boolean PRIMARY KEY DEFAULT true,
	"role_ids" jsonb NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "immune_roles_one_row" CHECK ("one")
);
