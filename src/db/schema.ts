import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	date,
	index,
	integer,
	jsonb,
	pgSchema,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import type {
	ActionKind,
	FoxholeRole,
	Names,
	ReportMember,
	Unmatched,
} from "../foxhole/core.ts";
import type { RankRoles } from "../rankLadder.ts";
import type { Speaker } from "../recording/capture.ts";
import type { Ended } from "../recording/notice.ts";

// Every table of the bot is in this Postgres schema. The Go bot's tables stay
// in public until cutover, so the two never share a name.
export const bot = pgSchema("bot");

export type Page = { title: string; description: string; footer: string };

// The pages of a long list reply, one row per run, so its ◀ ▶ buttons can
// show any page later. The key is what the buttons name.
export const pagedLists = bot.table("paged_lists", {
	key: uuid().primaryKey().defaultRandom(),
	runnerId: text("runner_id").notNull(),
	ranAt: timestamp("ran_at", { withTimezone: true }).notNull(),
	pages: jsonb().$type<Page[]>().notNull(),
});

// One row per /warn. The bot serves one guild, so a row names no guild.
export const warnings = bot.table("warnings", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	memberId: text("member_id").notNull(),
	moderatorId: text("moderator_id").notNull(),
	// Where /warn ran, and so where its public notice is.
	channelId: text("channel_id").notNull(),
	// The notice's message, null until the notice is posted and recorded.
	messageId: text("message_id"),
	reason: text().notNull(),
	createdAt: timestamp("created_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});

// A set of roles for the whole server (src/roleSet.ts), in one row that the
// panel's first save writes. No row is no roles at version 0. A save names the
// version its form loaded at, so a save from a stale form changes nothing.
const roleSet = (name: string) =>
	bot.table(
		name,
		{
			one: boolean().primaryKey().default(true),
			roleIds: jsonb("role_ids").$type<string[]>().notNull(),
			version: integer().notNull(),
		},
		(table) => [check(`${name}_one_row`, sql`${table.one}`)],
	);

export const immuneRoles = roleSet("immune_roles");
export const moderatorRoles = roleSet("moderator_roles");
export const aoRoles = roleSet("ao_roles");
export const recordingRoles = roleSet("recording_roles");

// The rank roles and the Discharged role (GLOSSARY.md), in one row that the
// panel's first save writes. No row is the role IDs in code at version 0. A
// null Discharged role is none.
export const rankRoles = bot.table(
	"rank_roles",
	{
		one: boolean().primaryKey().default(true),
		ranks: jsonb().$type<RankRoles>().notNull(),
		dischargedRoleId: text("discharged_role_id"),
		version: integer().notNull(),
	},
	(table) => [check("rank_roles_one_row", sql`${table.one}`)],
);

export type Change = { before: unknown; after: unknown };

// One row per panel save (GLOSSARY.md, Change log), written in the save's
// transaction. The diff is keyed by field, as the Go panel's was.
export const changeLog = bot.table(
	"change_log",
	{
		id: integer().primaryKey().generatedAlwaysAsIdentity(),
		// The hub of a hub's save, its removal included. No foreign key, since a
		// removed hub keeps its change log.
		hubId: integer("hub_id"),
		forumUserId: integer("forum_user_id").notNull(),
		forumUsername: text("forum_username").notNull(),
		at: timestamp({ withTimezone: true }).notNull().defaultNow(),
		action: text()
			.$type<
				| "immune_roles"
				| "moderator_roles"
				| "rank_roles"
				| "ao_roles"
				| "recording_roles"
				| "foxhole_group"
				| "joiners_groups"
				| "create_hub"
				| "register_hub"
				| "update_hub"
				| "remove_hub"
			>()
			.notNull(),
		diff: jsonb().$type<Record<string, Change>>().notNull(),
	},
	(table) => [index("change_log_hub_id_id").on(table.hubId, table.id)],
);

// The Foxhole group (GLOSSARY.md), in one row that the panel's first save
// writes. No row is group 323 at version 0.
export const foxholeGroup = bot.table(
	"foxhole_group",
	{
		one: boolean().primaryKey().default(true),
		groupId: integer("group_id").notNull(),
		version: integer().notNull(),
	},
	(table) => [check("foxhole_group_one_row", sql`${table.one}`)],
);

// The Joiners groups (GLOSSARY.md), in one row that the panel's first save
// writes. No row is no groups at version 0.
export const joinersGroups = bot.table(
	"joiners_groups",
	{
		one: boolean().primaryKey().default(true),
		groupIds: integer("group_ids").array().notNull(),
		version: integer().notNull(),
	},
	(table) => [check("joiners_groups_one_row", sql`${table.one}`)],
);

// A member's note and approvals (GLOSSARY.md), under the names last seen on
// a write. A row exists only while it holds a note or an approval, and
// outlives the member's roles and their leaving the server.
export const foxholeRecords = bot.table(
	"foxhole_records",
	{
		memberId: text("member_id").primaryKey(),
		note: text().notNull().default(""),
		approvedInternal: boolean("approved_internal").notNull().default(false),
		approvedExternal: boolean("approved_external").notNull().default(false),
		displayName: text("display_name").notNull(),
		username: text().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [
		check(
			"foxhole_records_not_empty",
			sql`${table.note} <> '' or ${table.approvedInternal} or ${table.approvedExternal}`,
		),
	],
);

export type LoggedMember = Names & { id: string; roles?: FoxholeRole[] };

// One row per note or approvals save on the Foxhole page. Reports are the
// Foxhole actions' entries, and the page merges the two by time.
export const foxholeLog = bot.table("foxhole_log", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	forumUserId: integer("forum_user_id").notNull(),
	forumUsername: text("forum_username").notNull(),
	at: timestamp({ withTimezone: true }).notNull().defaultNow(),
	action: text().$type<"note" | "approve" | "clear_approval">().notNull(),
	members: jsonb().$type<LoggedMember[]>().notNull(),
	note: jsonb().$type<{ before: string; after: string }>(),
});

// One row per Foxhole action, its report (GLOSSARY.md). A row with no
// ended_at that is not the action running now was cut off by a restart.
export const foxholeReports = bot.table("foxhole_reports", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	kind: text().$type<ActionKind>().notNull(),
	roles: text().$type<FoxholeRole>().array().notNull(),
	unit: text(),
	retryOf: integer("retry_of"),
	forumUserId: integer("forum_user_id").notNull(),
	forumUsername: text("forum_username").notNull(),
	startedAt: timestamp("started_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
	endedAt: timestamp("ended_at", { withTimezone: true }),
	outcome: text().$type<"done" | "stopped">(),
	// The forum username of who pressed Stop.
	stoppedBy: text("stopped_by"),
	members: jsonb().$type<ReportMember[]>().notNull(),
	unmatched: jsonb().$type<Unmatched[]>().notNull().default([]),
});

// The winged aviators (GLOSSARY.md), one row per member and Winged Aviator
// role. The bot serves one guild, so a row names no guild.
export const wingedAviators = bot.table(
	"winged_aviators",
	{
		roleId: text("role_id").notNull(),
		memberId: text("member_id").notNull(),
	},
	(table) => [primaryKey({ columns: [table.roleId, table.memberId] })],
);

// The hubs (GLOSSARY.md) and the settings each one gives the channels it
// spawns. A hub's category is its channel's in Discord, so it is not stored.
export const hubs = bot.table(
	"hubs",
	{
		id: integer().primaryKey().generatedAlwaysAsIdentity(),
		// Each save adds one, and names the version its form loaded at.
		version: integer().notNull().default(1),
		channelId: text("channel_id").notNull().unique(),
		baseString: text("base_string").notNull(),
		permissionSource: text("permission_source")
			.$type<"category" | "hub_channel">()
			.notNull()
			.default("category"),
		moderatorRoleIds: text("moderator_role_ids")
			.array()
			.notNull()
			.default(sql`'{}'`),
		// 0 is no limit.
		userLimit: integer("user_limit").notNull().default(0),
		bitrate: integer().notNull().default(64000),
		deleteDelayMinutes: integer("delete_delay_minutes").notNull().default(0),
		enabled: boolean().notNull().default(true),
		renamingAllowed: boolean("renaming_allowed").notNull().default(true),
		lockingAllowed: boolean("locking_allowed").notNull().default(false),
	},
	(table) => [
		check(
			"hubs_permission_source",
			sql`${table.permissionSource} in ('category', 'hub_channel')`,
		),
	],
);

// One row per spawned channel (GLOSSARY.md), deleted with the channel. It
// outlives its hub's row, and then names no hub.
export const spawnedChannels = bot.table("spawned_channels", {
	channelId: text("channel_id").primaryKey(),
	hubId: integer("hub_id").references(() => hubs.id, { onDelete: "set null" }),
	number: integer().notNull(),
	// Null for a channel with no owner.
	ownerId: text("owner_id"),
	// Who locked it. Null for a channel that is not locked.
	lockedBy: text("locked_by"),
	// The lock notice's message. Null when it could not be posted.
	lockNoticeId: text("lock_notice_id"),
});

// One row per recording (GLOSSARY.md), whose files are in the folder named by
// its ID. A row with no stopped_at that is not running now was cut short by a
// restart.
export const recordings = bot.table("recordings", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	channelId: text("channel_id").notNull(),
	channelName: text("channel_name").notNull(),
	starterId: text("starter_id").notNull(),
	starterName: text("starter_name").notNull(),
	recorderId: text("recorder_id").notNull(),
	// Null when the notice could not be posted.
	noticeId: text("notice_id"),
	startedAt: timestamp("started_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
	stoppedAt: timestamp("stopped_at", { withTimezone: true }),
	ended: text().$type<Ended>(),
	// The member who stopped it. Null for any other end.
	stoppedByName: text("stopped_by_name"),
	speakers: jsonb().$type<Speaker[]>().notNull().default([]),
	files: text()
		// With mix_failed the tracks and the info file are there, and only the
		// mix is missing. With failed nothing is but the capture, and setting
		// "building" by hand builds it again at the next start.
		.$type<"building" | "ready" | "mix_failed" | "failed">()
		.notNull()
		.default("building"),
	// Null when the recording has no share link.
	shareKey: text("share_key").unique(),
});

// Discord activity for the Metrics page (GLOSSARY.md): IDs and times only,
// never message text. The rows last 180 days, and metric_weeks forever. An
// empty category_id is none, and in metric_weeks the whole server.

// When collection started, in one row. backfilled_at is null until the
// message history from before the start is stored.
export const metricState = bot.table(
	"metric_state",
	{
		one: boolean().primaryKey().default(true),
		startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
		backfilledAt: timestamp("backfilled_at", { withTimezone: true }),
	},
	(table) => [check("metric_state_one_row", sql`${table.one}`)],
);

export const metricMessages = bot.table(
	"metric_messages",
	{
		messageId: text("message_id").primaryKey(),
		userId: text("user_id").notNull(),
		// The channel's when sent, and for a thread its parent channel's.
		categoryId: text("category_id").notNull(),
		sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
		// The reply's target and the mentioned members, without the author.
		addressedIds: text("addressed_ids").array().notNull(),
	},
	(table) => [index("metric_messages_sent_at").on(table.sentAt)],
);

export const metricVoiceSessions = bot.table(
	"metric_voice_sessions",
	{
		id: integer().primaryKey().generatedAlwaysAsIdentity(),
		userId: text("user_id").notNull(),
		channelId: text("channel_id").notNull(),
		categoryId: text("category_id").notNull(),
		// The section roles the member held when the session started.
		roleIds: text("role_ids").array().notNull(),
		startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
		// Null while the member is in voice.
		endedAt: timestamp("ended_at", { withTimezone: true }),
	},
	(table) => [
		uniqueIndex("metric_voice_sessions_open")
			.on(table.userId)
			.where(sql`${table.endedAt} is null`),
		index("metric_voice_sessions_started_at").on(table.startedAt),
	],
);

export const metricMemberEvents = bot.table(
	"metric_member_events",
	{
		userId: text("user_id").notNull(),
		kind: text().$type<"join" | "leave">().notNull(),
		at: timestamp({ withTimezone: true }).notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.userId, table.kind, table.at] }),
		index("metric_member_events_at").on(table.at),
	],
);

export const metricWeeks = bot.table(
	"metric_weeks",
	{
		// The week's Monday, in UTC.
		week: date().notNull(),
		categoryId: text("category_id").notNull(),
		messages: integer().notNull(),
		voiceSeconds: bigint("voice_seconds", { mode: "number" }).notNull(),
		voicePeople: integer("voice_people").notNull(),
		active: integer().notNull(),
	},
	(table) => [primaryKey({ columns: [table.week, table.categoryId] })],
);
