CREATE TABLE "bot"."paged_lists" (
	"key" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"runner_id" text NOT NULL,
	"ran_at" timestamp with time zone NOT NULL,
	"pages" jsonb NOT NULL
);
