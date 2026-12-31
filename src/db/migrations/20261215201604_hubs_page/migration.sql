CREATE TABLE "bot"."moderator_roles" (
	"one" boolean PRIMARY KEY DEFAULT true,
	"role_ids" jsonb NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "moderator_roles_one_row" CHECK ("one")
);
--> statement-breakpoint
ALTER TABLE "bot"."change_log" ADD COLUMN "hub_id" integer;--> statement-breakpoint
CREATE INDEX "change_log_hub_id_id" ON "bot"."change_log" ("hub_id","id");