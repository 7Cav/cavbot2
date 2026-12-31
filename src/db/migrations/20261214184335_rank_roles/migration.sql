CREATE TABLE "bot"."rank_roles" (
	"one" boolean PRIMARY KEY DEFAULT true,
	"ranks" jsonb NOT NULL,
	"discharged_role_id" text,
	"version" integer NOT NULL,
	CONSTRAINT "rank_roles_one_row" CHECK ("one")
);
