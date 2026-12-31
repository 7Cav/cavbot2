import { ChannelType, DiscordAPIError, RESTJSONErrorCodes } from "discord.js";
import type { Database } from "../db/index.ts";
import { log } from "../log.ts";
import {
	backfillSpan,
	categoryOf,
	inVoice,
	type MetricsGuild,
	type MetricsMessage,
	messageRow,
	type Presence,
	presences,
	retentionMs,
	sections,
	weekMs,
	weekStart,
} from "./core.ts";
import {
	markBackfilled,
	pruneMetrics,
	recordMemberEvent,
	recordMessages,
	rollUpWeeks,
	startMetrics,
	syncVoice,
} from "./store.ts";

// The collector of the Metrics page's rows. Gateway packets and one backfill
// of the message history become IDs and times in the database, and each hour
// the complete weeks become totals.

const jobEvery = 60 * 60_000;
// The most messages or threads Discord gives in one page.
export const historyPage = 100;

export type Archive = "public" | "private";
export type HistoryThread = {
	id: string;
	parent_id?: string | null;
	thread_metadata?: { archive_timestamp: string };
};

export type MetricsDiscord = {
	// Undefined while the guild is unavailable.
	guild(): MetricsGuild | undefined;
	// One page, newest first, as are archived threads by archive time.
	messages(channelId: string, before?: string): Promise<MetricsMessage[]>;
	activeThreads(): Promise<HistoryThread[]>;
	archivedThreads(
		channelId: string,
		archive: Archive,
		before?: string,
	): Promise<{ threads: HistoryThread[]; has_more?: boolean }>;
	sleep(ms: number): Promise<unknown>;
};

// Whether a channel type holds messages, and which thread archives it has.
const history: {
	[Type in ChannelType]?: { messages: boolean; archives: Archive[] };
} = {
	[ChannelType.GuildText]: { messages: true, archives: ["public", "private"] },
	[ChannelType.GuildAnnouncement]: { messages: true, archives: ["public"] },
	[ChannelType.GuildVoice]: { messages: true, archives: [] },
	[ChannelType.GuildStageVoice]: { messages: true, archives: [] },
	[ChannelType.GuildForum]: { messages: false, archives: ["public"] },
	[ChannelType.GuildMedia]: { messages: false, archives: ["public"] },
};

// A channel the bot may not read, or one deleted since it was listed.
const unreadable = (err: unknown) =>
	err instanceof DiscordAPIError &&
	(err.status === 403 || err.code === RESTJSONErrorCodes.UnknownChannel);

// Each msg is its own Sentry issue, so an outage files a few and not one per
// event.
const record = (msg: string, run: () => unknown) =>
	Promise.try(run).catch((err: unknown) => log.error(msg, { err }));

export function createMetrics(db: Database, discord: MetricsDiscord) {
	let stopped = false;
	let running = false;
	// Voice writes run one at a time, so the sessions follow the gateway's order.
	let voice: Promise<unknown> = Promise.resolve();

	function queueVoice(present: Presence[], userId?: string) {
		const at = new Date();
		const write = voice.then(() => syncVoice(db, present, at, userId));
		voice = write.catch(() => {});
		return write;
	}

	function skipped(err: unknown, channelId?: string) {
		if (stopped) return;
		const fields = channelId ? { channel_id: channelId, err } : { err };
		if (unreadable(err)) log.warn("metrics_backfill_unreadable", fields);
		else log.error("metrics_backfill_skipped", fields);
	}

	// The threads archived since `since`. One archived earlier holds no later
	// message.
	async function* archivedThreads(
		channelId: string,
		archive: Archive,
		since: number,
	) {
		let before: string | undefined;
		while (!stopped) {
			const page = await discord.archivedThreads(channelId, archive, before);
			for (const thread of page.threads) {
				const archivedAt = thread.thread_metadata?.archive_timestamp;
				if (!archivedAt || Date.parse(archivedAt) < since) return;
				before = archivedAt;
				yield thread;
			}
			if (!page.has_more || !page.threads.length) return;
		}
	}

	// Every channel and thread that can hold a message since `since`, with the
	// category its messages count for. A failed listing leaves its threads out.
	async function historyChannels(guild: MetricsGuild, since: number) {
		// Copied, since discord.js's cache moves during the listings.
		const listed = [...guild.channels.cache.values()].flatMap((channel) => {
			const kind = history[channel.type];
			return kind
				? [{ ...kind, id: channel.id, categoryId: channel.parentId ?? "" }]
				: [];
		});
		const categories = new Map(listed.map((c) => [c.id, c.categoryId]));
		const found = new Map(
			listed.filter((c) => c.messages).map((c) => [c.id, c.categoryId]),
		);
		const add = (thread: HistoryThread) =>
			found.set(thread.id, categories.get(thread.parent_id ?? "") ?? "");

		try {
			for (const thread of await discord.activeThreads()) add(thread);
		} catch (err) {
			skipped(err);
		}
		for (const { id, archives } of listed)
			for (const archive of archives)
				try {
					for await (const thread of archivedThreads(id, archive, since))
						add(thread);
				} catch (err) {
					skipped(err, id);
				}
		return found;
	}

	async function backfillChannel(
		channelId: string,
		categoryId: string,
		since: number,
	) {
		let before: string | undefined;
		while (!stopped) {
			const page = await discord.messages(channelId, before);
			const recent = page.filter((m) => Date.parse(m.timestamp) >= since);
			const rows = recent.flatMap((m) => messageRow(m, categoryId) ?? []);
			if (rows.length) await recordMessages(db, rows);
			if (recent.length < historyPage) return;
			before = recent.at(-1)?.id;
		}
	}

	// Stores the history from before collection started, once. Returns whether
	// it is done. A channel that fails only leaves its messages out.
	async function backfill() {
		const state = await startMetrics(db, new Date());
		if (state.backfilledAt) return true;
		const guild = discord.guild();
		if (!guild) return false;
		const since = +state.startedAt - backfillSpan;
		log.info("metrics_backfill_started", {
			since: new Date(since).toISOString(),
		});
		const channels = await historyChannels(guild, since);
		for (const [id, categoryId] of channels)
			await backfillChannel(id, categoryId, since).catch((err: unknown) =>
				skipped(err, id),
			);
		if (stopped) return false;
		await markBackfilled(db, new Date());
		log.info("metrics_backfill_finished", { channels: channels.size });
		return true;
	}

	// Prunes the old rows, then recomputes each complete week that still has
	// all of its rows. A pruned week keeps its totals.
	async function rollUp() {
		const now = Date.now();
		const cutoff = now - retentionMs;
		await pruneMetrics(db, new Date(cutoff));
		const guild = discord.guild();
		if (!guild) return;
		// The first Monday at or after the cutoff.
		const from = weekStart(cutoff + weekMs - 1);
		await rollUpWeeks(db, from, weekStart(now), sections(guild));
	}

	// A stop closes the database under a pass, so a failure then is no fault.
	const attempt = <T>(msg: string, run: () => Promise<T>) =>
		run().catch((err: unknown) => {
			if (!stopped) log.error(msg, { err });
		});

	async function run() {
		let backfilled = false;
		while (!stopped) {
			if (!backfilled)
				backfilled =
					(await attempt("metrics_backfill_failed", backfill)) ?? false;
			if (stopped) return;
			await attempt("metrics_rollup_failed", rollUp);
			// Just past the hour, so a week that ended has its totals at once. A
			// timer can fire a millisecond early.
			await discord.sleep(jobEvery - (Date.now() % jobEvery) + 1000);
		}
	}

	return {
		// Makes the open voice sessions match the guild, since the events between
		// two gateway sessions are lost. The first call starts the hourly job.
		guildAvailable: () =>
			record("metrics_voice_unrecorded", () => {
				const guild = discord.guild();
				if (stopped || !guild) return;
				if (!running) {
					running = true;
					void run();
				}
				return queueVoice(inVoice(guild));
			}),

		// While the guild is unavailable, guildAvailable's sync follows.
		voiceChanged: (state: {
			user_id: string;
			channel_id: string | null;
			self_deaf: boolean;
			member?: { user: { bot?: boolean }; roles: string[] };
		}) =>
			record("metrics_voice_unrecorded", () => {
				const guild = discord.guild();
				if (stopped || !guild || state.member?.user.bot) return;
				const present = presences(guild)({
					userId: state.user_id,
					channelId: state.channel_id,
					selfDeaf: state.self_deaf,
					roleIds: state.member?.roles ?? [],
				});
				return queueVoice(present ? [present] : [], state.user_id);
			}),

		messageCreated: (message: MetricsMessage & { channel_id: string }) =>
			record("metrics_message_unrecorded", () => {
				if (stopped) return;
				const guild = discord.guild();
				const categoryId = guild && categoryOf(guild, message.channel_id);
				const row = messageRow(message, categoryId ?? "");
				return row && recordMessages(db, [row]);
			}),

		memberMoved: (
			user: { id: string; bot?: boolean },
			kind: "join" | "leave",
			at: Date,
		) =>
			record("metrics_member_unrecorded", () => {
				if (stopped || user.bot) return;
				return recordMemberEvent(db, { userId: user.id, kind, at });
			}),

		// Ends every open voice session and drops later events.
		stop: () =>
			record("metrics_voice_unrecorded", () => {
				stopped = true;
				return queueVoice([]);
			}),
	};
}
