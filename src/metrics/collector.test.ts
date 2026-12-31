import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
	ChannelType,
	DiscordAPIError,
	MessageType,
	RESTJSONErrorCodes,
} from "discord.js";
import { asc, isNull } from "drizzle-orm";
import {
	metricMemberEvents,
	metricMessages,
	metricState,
	metricVoiceSessions,
	metricWeeks,
} from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { log } from "../log.ts";
import { dayMs } from "../time.ts";
import {
	type Archive,
	createMetrics,
	type HistoryThread,
	historyPage,
	type MetricsDiscord,
} from "./collector.ts";
import type { MetricsGuild, MetricsMessage } from "./core.ts";
import { channel, fakeGuild, guildChannels } from "./testing.ts";

// A Wednesday.
const now = Date.UTC(2026, 10, 11, 15, 30);
const iso = (ms: number) => new Date(ms).toISOString();

const message = (
	id: string,
	sentAt = now,
	author: MetricsMessage["author"] = { id: "human" },
): MetricsMessage => ({
	id,
	type: MessageType.Default,
	author,
	timestamp: iso(sentAt),
	mentions: [],
});

const voiceState = (
	user_id: string,
	channel_id: string | null,
	{ self_deaf = false, bot = false, roles = ["role-member", "role-a"] } = {},
) => ({ user_id, channel_id, self_deaf, member: { user: { bot }, roles } });

// What Discord holds, newest first. fail throws for a channel's messages.
type History = {
	messages?: Record<string, MetricsMessage[]>;
	active?: HistoryThread[];
	archived?: Partial<Record<Archive, Record<string, HistoryThread[]>>>;
	fail?: Record<string, Error>;
	onRead?: () => void;
};

// The collector over a fake Discord at `now`. passed() waits for a pass of
// the hourly job to end, and answers how long the job then sleeps. The next
// pass never starts.
async function scene(
	t: TestContext,
	{
		db,
		guild = fakeGuild(),
		history = {},
	}: {
		db?: Awaited<ReturnType<typeof testDatabase>>;
		guild?: MetricsGuild;
		history?: History;
	} = {},
) {
	db ??= await testDatabase();
	t.mock.timers.enable({ apis: ["Date"], now });
	const lines: string[] = [];
	t.mock.method(log, "info", () => {});
	for (const level of ["warn", "error"] as const)
		t.mock.method(log, level, (msg: string, fields?: { channel_id?: string }) =>
			lines.push([level, msg, fields?.channel_id].filter(Boolean).join(" ")),
		);
	const reads: string[] = [];
	const pass = Promise.withResolvers<number>();
	const discord: MetricsDiscord = {
		guild: () => guild,
		async messages(id, before) {
			reads.push(id);
			history.onRead?.();
			if (history.fail?.[id]) throw history.fail[id];
			const all = history.messages?.[id] ?? [];
			const from = before ? all.findIndex((m) => m.id === before) + 1 : 0;
			return all.slice(from, from + historyPage);
		},
		activeThreads: async () => history.active ?? [],
		async archivedThreads(id, archive, before) {
			const all = (history.archived?.[archive]?.[id] ?? []).filter(
				(thread) =>
					!before || (thread.thread_metadata?.archive_timestamp ?? "") < before,
			);
			return {
				threads: all.slice(0, historyPage),
				has_more: all.length > historyPage,
			};
		},
		sleep: (ms) => {
			pass.resolve(ms);
			return new Promise<void>(() => {});
		},
	};
	const metrics = createMetrics(db, discord);
	return { db, metrics, lines, reads, passed: () => pass.promise };
}

const stored = async (db: Awaited<ReturnType<typeof testDatabase>>) =>
	new Map(
		(await db.select().from(metricMessages)).map((m) => [
			m.messageId,
			m.categoryId,
		]),
	);

const open = (db: Awaited<ReturnType<typeof testDatabase>>) =>
	db
		.select({
			userId: metricVoiceSessions.userId,
			channelId: metricVoiceSessions.channelId,
			categoryId: metricVoiceSessions.categoryId,
			roleIds: metricVoiceSessions.roleIds,
		})
		.from(metricVoiceSessions)
		.where(isNull(metricVoiceSessions.endedAt));

describe("voice", () => {
	const human = {
		userId: "human",
		channelId: "vc-ops",
		categoryId: "cat-ops",
		roleIds: ["role-a"],
	};

	it("counts a member in a channel, with their section roles alone", async (t) => {
		const { db, metrics } = await scene(t);
		await metrics.voiceChanged(voiceState("human", "vc-ops"));
		await metrics.voiceChanged(voiceState("bot", "vc-ops", { bot: true }));
		assert.deepEqual(await open(db), [human]);
	});

	for (const [what, state] of [
		["leaves", voiceState("human", null)],
		["self-deafens", voiceState("human", "vc-ops", { self_deaf: true })],
		["goes to the AFK channel", voiceState("human", "afk")],
	] as const)
		it(`stops counting a member who ${what}`, async (t) => {
			const { db, metrics } = await scene(t);
			await metrics.voiceChanged(voiceState("human", "vc-ops"));
			await metrics.voiceChanged(state);
			assert.deepEqual(await open(db), []);
		});

	it("matches the guild when it arrives, as events may be lost before", async (t) => {
		const guild = fakeGuild({
			members: [
				{ id: "human", roles: ["role-member", "role-a"] },
				{ id: "bot", bot: true },
			],
			voice: [
				{ id: "human", channelId: "vc-ops" },
				{ id: "bot", channelId: "vc-ops" },
				{ id: "deaf", channelId: "vc-ops", selfDeaf: true },
				{ id: "idle", channelId: "afk" },
			],
		});
		const { db, metrics, passed } = await scene(t, { guild });
		await metrics.voiceChanged(voiceState("gone", "vc-a"));
		await metrics.guildAvailable();
		await passed();
		assert.deepEqual(await open(db), [human]);
	});
});

it("records a message for its channel's category", async (t) => {
	const { db, metrics } = await scene(t);
	await metrics.messageCreated({ ...message("m1"), channel_id: "thread" });
	await metrics.messageCreated({ ...message("m2"), channel_id: "unknown" });
	assert.deepEqual(
		[...(await stored(db))],
		[
			["m1", "cat-a"],
			["m2", ""],
		],
	);
});

it("records joins and leaves, but no bot's", async (t) => {
	const { db, metrics } = await scene(t);
	await metrics.memberMoved({ id: "human" }, "join", new Date(now));
	await metrics.memberMoved({ id: "bot", bot: true }, "join", new Date(now));
	await metrics.memberMoved({ id: "human" }, "leave", new Date(now + 1));
	const events = await db
		.select()
		.from(metricMemberEvents)
		.orderBy(asc(metricMemberEvents.at));
	assert.deepEqual(
		events.map((e) => [e.userId, e.kind]),
		[
			["human", "join"],
			["human", "leave"],
		],
	);
});

it("ends every voice session at a stop, and records nothing after", async (t) => {
	const { db, metrics } = await scene(t);
	await metrics.voiceChanged(voiceState("human", "vc-a"));
	await metrics.stop();
	await metrics.voiceChanged(voiceState("human", "vc-ops"));
	await metrics.messageCreated({ ...message("m1"), channel_id: "general" });
	await metrics.memberMoved({ id: "human" }, "join", new Date(now));
	assert.deepEqual(await open(db), []);
	assert.equal(await db.$count(metricMessages), 0);
	assert.equal(await db.$count(metricMemberEvents), 0);
});

it("pages on a write that fails, by its kind", async (t) => {
	const { db, metrics, lines } = await scene(t);
	await db.$client.close();
	await metrics.messageCreated({ ...message("m1"), channel_id: "general" });
	await metrics.voiceChanged(voiceState("human", "vc-a"));
	await metrics.memberMoved({ id: "human" }, "join", new Date(now));
	assert.deepEqual(lines, [
		"error metrics_message_unrecorded",
		"error metrics_voice_unrecorded",
		"error metrics_member_unrecorded",
	]);
});

describe("backfill", () => {
	const cutoff = now - 12 * 7 * dayMs;
	const after = cutoff + dayMs;
	const thread = (
		id: string,
		parent_id: string,
		archivedAt = after,
	): HistoryThread => ({
		id,
		parent_id,
		thread_metadata: { archive_timestamp: iso(archivedAt) },
	});
	const refusal = (status: number, code: number) =>
		new DiscordAPIError({ code, message: "" }, code, status, "GET", "/", {});

	it("stores 12 weeks of every channel and thread, past the ones that fail", async (t) => {
		// 150 messages since the cutoff, then 100 older: the second page reaches
		// the cutoff, so no third is read.
		const general = Array.from({ length: 250 }, (_, i) =>
			message(
				`general-${i}`,
				i < 150 ? after - i : cutoff - i,
				i === 3 ? { id: "bot", bot: true } : undefined,
			),
		);
		// Two pages of archived threads, then one archived before the cutoff.
		const newsThreads = Array.from({ length: 101 }, (_, i) =>
			thread(`news-${i}`, "news", after - i),
		);
		const guild = fakeGuild({
			channels: [
				...guildChannels,
				channel("news", ChannelType.GuildAnnouncement, "cat-ops"),
				channel("forum", ChannelType.GuildForum, "cat-ops"),
			],
		});
		const { db, metrics, lines, reads, passed } = await scene(t, {
			guild,
			history: {
				messages: {
					general,
					"vc-a": [message("voice-chat", after)],
					thread: [message("active", after)],
					archived: [message("archived", after)],
					private: [message("private", after)],
					post: [message("post", after)],
					"news-100": [message("second-page", after)],
				},
				active: [thread("thread", "general"), thread("deleted", "general")],
				archived: {
					public: {
						general: [thread("archived", "general")],
						news: [...newsThreads, thread("news-old", "news", cutoff - 1)],
						forum: [thread("post", "forum")],
					},
					private: { general: [thread("private", "general")] },
				},
				fail: {
					afk: new Error("discord down"),
					loose: refusal(403, RESTJSONErrorCodes.MissingAccess),
					deleted: refusal(404, RESTJSONErrorCodes.UnknownChannel),
				},
			},
		});
		await metrics.guildAvailable();
		await passed();

		const rows = await stored(db);
		const inGeneral = general
			.map((m) => m.id)
			.filter((_, i) => i < 150 && i !== 3);
		assert.deepEqual(
			[...rows.keys()].filter((id) => id.startsWith("general-")).sort(),
			inGeneral.sort(),
		);
		assert.deepEqual(
			Object.fromEntries(
				[...rows].filter(([id]) => !id.startsWith("general-")),
			),
			{
				"voice-chat": "cat-a",
				active: "cat-a",
				archived: "cat-a",
				private: "cat-a",
				post: "cat-ops",
				"second-page": "cat-ops",
			},
		);
		assert.equal(reads.filter((id) => id === "general").length, 2);
		assert.ok(!reads.includes("news-old"));
		// A channel the bot can't read is expected, and only an outage pages.
		assert.deepEqual(lines.sort(), [
			"error metrics_backfill_skipped afk",
			"warn metrics_backfill_unreadable deleted",
			"warn metrics_backfill_unreadable loose",
		]);
	});

	it("runs once, whatever starts follow", async (t) => {
		const first = await scene(t);
		await first.metrics.guildAvailable();
		await first.passed();
		t.mock.timers.reset();
		const second = await scene(t, { db: first.db });
		await second.metrics.guildAvailable();
		await second.passed();
		assert.deepEqual(second.reads, []);
	});

	it("runs again at the next start when a stop cuts it short", async (t) => {
		const stopping = Promise.withResolvers<void>();
		const cut = await scene(t, {
			history: {
				onRead: () => void cut.metrics.stop().then(() => stopping.resolve()),
			},
		});
		await cut.metrics.guildAvailable();
		await stopping.promise;
		assert.equal(cut.reads.length, 1);
		t.mock.timers.reset();
		const next = await scene(t, { db: cut.db });
		await next.metrics.guildAvailable();
		await next.passed();
		assert.ok(next.reads.length > 1);
	});
});

it("rolls up the complete weeks that still have all their rows, then again just past the hour", async (t) => {
	const { db, metrics, passed } = await scene(t);
	await db
		.insert(metricState)
		.values({ startedAt: new Date(now), backfilledAt: new Date(now) });
	// The 180-day cutoff is Friday 2026-05-15, so that week is part pruned.
	const total = { categoryId: "", voiceSeconds: 0, voicePeople: 0, active: 9 };
	await db.insert(metricWeeks).values([
		{ week: "2026-05-11", messages: 9, ...total },
		{ week: "2026-05-18", messages: 9, ...total },
	]);
	const sent = [
		"2026-05-14T12:00:00Z",
		"2026-05-16T12:00:00Z",
		"2026-05-18T12:00:00Z",
		"2026-11-08T12:00:00Z",
		"2026-11-09T12:00:00Z",
	];
	for (const at of sent)
		await metrics.messageCreated({
			...message(at, Date.parse(at)),
			channel_id: "loose",
		});
	await metrics.guildAvailable();
	// The next pass is a second past the hour, from 1530z.
	assert.equal(await passed(), 30 * 60_000 + 1000);

	const weeks = await db
		.select()
		.from(metricWeeks)
		.orderBy(asc(metricWeeks.week));
	assert.deepEqual(
		weeks.map((w) => [w.week, w.messages]),
		[
			["2026-05-11", 9],
			["2026-05-18", 1],
			["2026-11-02", 1],
		],
	);
	assert.deepEqual([...(await stored(db)).keys()].sort(), sent.slice(1));
});
