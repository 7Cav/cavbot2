CREATE TABLE "bot"."metric_member_events" (
	"user_id" text,
	"kind" text,
	"at" timestamp with time zone,
	CONSTRAINT "metric_member_events_pkey" PRIMARY KEY("user_id","kind","at")
);
--> statement-breakpoint
CREATE TABLE "bot"."metric_messages" (
	"message_id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"category_id" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"addressed_ids" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot"."metric_state" (
	"one" boolean PRIMARY KEY DEFAULT true,
	"started_at" timestamp with time zone NOT NULL,
	"backfilled_at" timestamp with time zone,
	CONSTRAINT "metric_state_one_row" CHECK ("one")
);
--> statement-breakpoint
CREATE TABLE "bot"."metric_voice_sessions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bot"."metric_voice_sessions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"user_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"category_id" text NOT NULL,
	"role_ids" text[] NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "bot"."metric_weeks" (
	"week" date,
	"category_id" text,
	"messages" integer NOT NULL,
	"voice_seconds" bigint NOT NULL,
	"voice_people" integer NOT NULL,
	"active" integer NOT NULL,
	CONSTRAINT "metric_weeks_pkey" PRIMARY KEY("week","category_id")
);
--> statement-breakpoint
CREATE INDEX "metric_member_events_at" ON "bot"."metric_member_events" ("at");--> statement-breakpoint
CREATE INDEX "metric_messages_sent_at" ON "bot"."metric_messages" ("sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "metric_voice_sessions_open" ON "bot"."metric_voice_sessions" ("user_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "metric_voice_sessions_started_at" ON "bot"."metric_voice_sessions" ("started_at");