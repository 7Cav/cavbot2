CREATE TABLE "bot"."ao_roles" (
	"one" boolean PRIMARY KEY DEFAULT true,
	"role_ids" jsonb NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "ao_roles_one_row" CHECK ("one")
);
--> statement-breakpoint
CREATE TABLE "bot"."joiners_groups" (
	"one" boolean PRIMARY KEY DEFAULT true,
	"group_ids" integer[] NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "joiners_groups_one_row" CHECK ("one")
);
