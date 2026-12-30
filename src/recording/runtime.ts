import { stat } from "node:fs/promises";
import { join } from "node:path";
import { escapeMarkdown, userMention } from "discord.js";
import { eq, isNull } from "drizzle-orm";
import type { Database } from "../db/index.ts";
import { hubs, recordings } from "../db/schema.ts";
import { log } from "../log.ts";
import { readRoleSet, recordingRoles } from "../roleSet.ts";
import { captureFiles } from "./capture.ts";
import {
	deafened,
	type Ended,
	endedWords,
	nothingHeard,
	noticeText,
	reconnected,
	reconnecting,
	stopped,
	timemark,
	undeafened,
} from "./notice.ts";
import type { Recording, RecordingEvent } from "./recorder.ts";

// The recordings (GLOSSARY.md) that run now: who may start and stop one, what
// stops it by itself, and its notice. The bot shutting down closes a running
// one's capture and leaves its row open, and the next start closes that.

export type RecordingDiscord = {
	// The recorders that are free, or undefined when the bot has none set up.
	recorders():
		| {
				id: string;
				record(
					channelId: string,
					dir: string,
					hear: (event: RecordingEvent) => void,
				): Promise<Recording>;
		  }[]
		| undefined;
	member(userId: string):
		| {
				name: string;
				roleIds: readonly string[];
				// The channel they are in.
				channelId: string | null;
		  }
		| undefined;
	// Undefined for anything but a voice or stage channel.
	channelName(channelId: string): string | undefined;
	sees(channelId: string, memberId: string): boolean;
	// Whether a channel has no room for a recorder.
	full(channelId: string, recorderId: string): boolean;
	// Lets a recorder into a channel its roles may not reach. Returns what puts
	// the channel's permissions back. Rejects if Discord refuses.
	letIn(channelId: string, recorderId: string): Promise<() => Promise<unknown>>;
	// Whether a human is in a channel. Undefined while the guild is unavailable.
	occupied(channelId: string): boolean | undefined;
	// Posts in a channel's text chat, pinging nobody, with the Stop button of
	// the recording. Returns the message's ID.
	postNotice(
		channelId: string,
		content: string,
		recordingId: number,
	): Promise<string>;
	// Takes the Stop button away when it gets no recording.
	editNotice(
		channelId: string,
		messageId: string,
		content: string,
		recordingId?: number,
	): Promise<unknown>;
	// Replies to a message and pings this member alone.
	reply(
		channelId: string,
		messageId: string,
		userId: string,
		content: string,
	): Promise<unknown>;
	dm(userId: string, content: string): Promise<unknown>;
	freeBytes(): Promise<number>;
};

const minute = 60_000;
const timeLimit = 6 * 60 * minute;
const leastFree = 2 ** 30;

// The stops that ping the starter: the faults and the limits.
const unexpected: ReadonlySet<Ended> = new Set<Ended>([
	"time_limit",
	"disk_full",
	"restart",
	"connection_lost",
	"server_not_found",
	"encryption_failed",
	"no_audio",
	"write_failed",
]);

type Running = Pick<
	typeof recordings.$inferSelect,
	"id" | "channelId" | "channelName" | "starterId" | "startedAt" | "noticeId"
> & {
	capture?: Recording;
	// Takes back the access the recorder got. Never rejects.
	letOut?: () => Promise<unknown>;
	activity: string[];
	reconnecting: boolean;
	deafened: boolean;
	ended: boolean;
	// Settles once the notice is in the chat, or could not be posted.
	posted: Promise<void>;
	// The last edit of the notice. They run in turn, and each one shows the
	// recording as it is then, so one waiting is enough.
	shown: Promise<void>;
	editWaits: boolean;
	timeLimit?: NodeJS.Timeout;
	diskCheck?: NodeJS.Timeout;
	ending?: Promise<void>;
};

const asRunning = (row: typeof recordings.$inferSelect): Running => ({
	...row,
	activity: [],
	reconnecting: false,
	deafened: false,
	ended: false,
	posted: Promise.resolve(),
	shown: Promise.resolve(),
	editWaits: false,
});

export type StartRefusal =
	| { refused: "off" | "no_role" | "no_channel" }
	| {
			refused: "not_voice" | "hidden" | "hub" | "already" | "full" | "failed";
			channelId: string;
	  }
	| { refused: "no_access"; channelId: string; recorderId: string }
	// With the channels being recorded.
	| { refused: "no_recorder"; channelIds: string[] };
export type Started = {
	channelId: string;
	// Undefined when the panel is off.
	url?: string;
	noticePosted: boolean;
};

export type StopRefusal =
	| { refused: "none_running" | "over" | "no_role" }
	| { refused: "not_recorded" | "starting"; channelId: string }
	| { refused: "which"; channelIds: string[] };
export type Stopped = { channelId: string };

export function createRecordings(
	db: Database,
	discord: RecordingDiscord,
	{
		dir,
		panelUrl,
		build,
	}: {
		dir: string;
		panelUrl?: string;
		// Builds a stopped recording's files.
		build(recordingId: number): unknown;
	},
) {
	// By channel ID.
	const running = new Map<string, Running>();
	// The recorder that each start in progress uses, by channel ID.
	const starting = new Map<string, string>();
	// The recorder leaving a channel whose recording ended, by channel ID.
	const leaving = new Map<string, Promise<unknown>>();
	// What the last process left open, until the guild is there to tell.
	let cutShort: Running[] = [];

	function note(r: Running, what: string, at?: Date) {
		// What the recorder tells before start() has it is at the very start.
		const when = at ?? (r.capture ? new Date() : r.startedAt);
		r.activity.push(`\`${timemark(+when - +r.startedAt)}\` ${what}`);
	}

	const textOf = (r: Running) =>
		noticeText({
			...r,
			state: r.ended
				? "stopped"
				: r.reconnecting
					? "reconnecting"
					: r.deafened
						? "deafened"
						: "recording",
		});

	// A notice that someone deleted stays gone, and the recording goes on.
	function show(r: Running) {
		if (r.editWaits) return;
		r.editWaits = true;
		r.shown = r.shown.then(async () => {
			r.editWaits = false;
			if (!r.noticeId) return;
			try {
				await discord.editNotice(
					r.channelId,
					r.noticeId,
					textOf(r),
					r.ended ? undefined : r.id,
				);
			} catch (err) {
				log.warn("recording_notice_not_edited", { recording_id: r.id, err });
			}
		});
	}

	async function post(r: Running) {
		try {
			r.noticeId = await discord.postNotice(r.channelId, textOf(r), r.id);
		} catch (err) {
			log.warn("recording_notice_not_posted", { recording_id: r.id, err });
		}
		await db
			.update(recordings)
			.set({ startedAt: r.startedAt, noticeId: r.noticeId })
			.where(eq(recordings.id, r.id))
			.catch((err: unknown) =>
				log.error("recording_start_not_saved", { recording_id: r.id, err }),
			);
	}

	const dm = (r: Running, content: string) =>
		discord
			.dm(r.starterId, content)
			.catch((err: unknown) =>
				log.info("recording_dm_not_sent", { recording_id: r.id, err }),
			);

	async function warn(r: Running, text: string) {
		await r.posted;
		const content = `⚠️ ${userMention(r.starterId)} ${text}`;
		const told =
			r.noticeId &&
			(await discord.reply(r.channelId, r.noticeId, r.starterId, content).then(
				() => true,
				() => false,
			));
		if (!told) await dm(r, content);
	}

	const name = (r: Running) => `**${escapeMarkdown(r.channelName)}**`;

	// The first end to come is the one that counts.
	function end(r: Running, ended: Ended, by?: string) {
		r.ending ??= close(r, ended, by);
		return r.ending;
	}
	async function close(r: Running, ended: Ended, by?: string) {
		running.delete(r.channelId);
		clearTimeout(r.timeLimit);
		clearInterval(r.diskCheck);
		const stop = Promise.resolve(r.capture?.stop());
		const left = stop.then(r.letOut).finally(() => {
			if (leaving.get(r.channelId) === left) leaving.delete(r.channelId);
		});
		leaving.set(r.channelId, left);
		await stop;
		await finish(r, ended, new Date(), by);
	}
	async function finish(r: Running, ended: Ended, at: Date, by?: string) {
		log.info("recording_finished", {
			recording_id: r.id,
			channel_id: r.channelId,
			ended,
			...(by && { member_id: by }),
		});
		await db
			.update(recordings)
			.set({
				stoppedAt: at,
				ended,
				stoppedByName: by && discord.member(by)?.name,
			})
			.where(eq(recordings.id, r.id))
			.then(
				() => void build(r.id),
				(err: unknown) =>
					log.error("recording_not_closed", { recording_id: r.id, err }),
			);
		r.ended = true;
		note(
			r,
			ended === "member"
				? `${stopped} by ${userMention(by ?? "")}`
				: `${stopped}: ${endedWords[ended]}`,
			at,
		);
		show(r);
		if (unexpected.has(ended))
			await warn(
				r,
				`The recording of ${name(r)} stopped: ${endedWords[ended]}.`,
			);
	}

	// It ran until the last write of its capture, which can be before the start if
	// nobody was heard.
	async function recover(r: Running) {
		const { data } = captureFiles(join(dir, String(r.id)));
		const at = await stat(data).then(
			({ mtime }) => new Date(Math.max(+mtime, +r.startedAt)),
			() => r.startedAt,
		);
		await finish(r, "restart", at);
	}

	function hear(r: Running, event: RecordingEvent) {
		switch (event.type) {
			case "ended":
				return end(r, event.reason);
			case "reconnecting":
				r.reconnecting = true;
				note(r, reconnecting);
				break;
			case "reconnected":
				r.reconnecting = false;
				note(r, reconnected);
				break;
			case "deafened":
				r.deafened = true;
				note(r, deafened);
				break;
			case "undeafened":
				r.deafened = false;
				note(r, undeafened);
				break;
			case "nothing_heard":
				note(r, nothingHeard);
				void warn(r, `${nothingHeard} in ${name(r)}. It is still recording.`);
		}
		show(r);
	}

	async function checkDisk(r: Running) {
		try {
			if ((await discord.freeBytes()) < leastFree) await end(r, "disk_full");
		} catch (err) {
			log.warn("recording_disk_unread", { recording_id: r.id, err });
		}
	}

	const holdsRecordingRole = async (userId: string) => {
		const { roleIds } = await readRoleSet(db, recordingRoles);
		return discord.member(userId)?.roleIds.some((id) => roleIds.includes(id));
	};

	async function stopAs(
		userId: string,
		r: Running,
	): Promise<Stopped | StopRefusal> {
		if (r.starterId !== userId && !(await holdsRecordingRole(userId)))
			return { refused: "no_role" };
		await end(r, "member", userId);
		return { channelId: r.channelId };
	}

	// A human left a channel.
	async function left(channelId: string) {
		const r = running.get(channelId);
		if (r && discord.occupied(channelId) === false) await end(r, "empty");
	}

	return {
		left,

		// Before this process can start a recording of its own.
		async load() {
			const rows = await db
				.select()
				.from(recordings)
				.where(isNull(recordings.stoppedAt));
			cutShort = rows.map(asRunning);
		},

		// Records the channel named, or the one the member is in.
		async start(
			userId: string,
			named?: string,
		): Promise<Started | StartRefusal> {
			if (!discord.recorders()) return { refused: "off" };
			const member = discord.member(userId);
			if (!member || !(await holdsRecordingRole(userId)))
				return { refused: "no_role" };
			const channelId = named ?? member.channelId;
			if (!channelId) return { refused: "no_channel" };
			const channelName = discord.channelName(channelId);
			if (channelName === undefined) return { refused: "not_voice", channelId };
			// Discord's picker hides these, but a hand-made request can name one, and
			// the bot would let the recorder in.
			if (channelId !== member.channelId && !discord.sees(channelId, userId))
				return { refused: "hidden", channelId };
			const [hub] = await db
				.select({ id: hubs.id })
				.from(hubs)
				.where(eq(hubs.channelId, channelId));
			if (hub) return { refused: "hub", channelId };

			// Nothing waits from here until the start is in `starting`, so no two
			// starts take one channel or one recorder.
			const channelIds = [...running.keys(), ...starting.keys()];
			if (channelIds.includes(channelId))
				return { refused: "already", channelId };
			const inUse = new Set(starting.values());
			const recorder = discord.recorders()?.find(({ id }) => !inUse.has(id));
			if (!recorder) return { refused: "no_recorder", channelIds };
			const recorderId = recorder.id;
			if (discord.full(channelId, recorderId))
				return { refused: "full", channelId };
			const peopled = discord.occupied(channelId);
			starting.set(channelId, recorderId);
			let r: Running;
			let letOut: Running["letOut"];
			try {
				// The last recording here may have the same recorder, and would take
				// back the access that this one needs.
				await leaving.get(channelId);
				try {
					const undo = await discord.letIn(channelId, recorderId);
					letOut = () =>
						undo().catch((err: unknown) =>
							log.warn("recorder_access_not_undone", {
								channel_id: channelId,
								err,
							}),
						);
				} catch (err) {
					log.warn("recorder_not_let_in", { channel_id: channelId, err });
					return { refused: "no_access", channelId, recorderId };
				}
				const [row] = await db
					.insert(recordings)
					.values({
						channelId,
						channelName,
						starterId: userId,
						starterName: member.name,
						recorderId,
					})
					.returning();
				if (!row) throw new Error("insert returned no row");
				r = asRunning(row);
				try {
					r.capture = await recorder.record(
						channelId,
						join(dir, String(r.id)),
						(event) => void hear(r, event),
					);
				} catch (err) {
					// A join cut short or out of time fails alone. Anything else, such as
					// a folder that can't be made, may fail every recording.
					const level =
						err instanceof Error && err.name === "AbortError"
							? "warn"
							: "error";
					log[level]("recording_not_started", { channel_id: channelId, err });
					await db.delete(recordings).where(eq(recordings.id, r.id));
					return { refused: "failed", channelId };
				}
				// It ended before it was in.
				if (r.ending) return { refused: "failed", channelId };
				r.startedAt = new Date();
				r.letOut = letOut;
				running.set(channelId, r);
			} finally {
				if (!running.has(channelId)) await letOut?.();
				starting.delete(channelId);
			}
			log.info("recording_started", {
				recording_id: r.id,
				channel_id: channelId,
				member_id: userId,
			});
			r.timeLimit = setTimeout(() => end(r, "time_limit"), timeLimit);
			r.diskCheck = setInterval(() => checkDisk(r), minute);
			const url = panelUrl && `${panelUrl}/recordings/${r.id}`;
			r.posted = post(r);
			r.shown = r.posted;
			await Promise.all([
				r.posted,
				dm(
					r,
					`🔴 Recording ${name(r)}.${url ? ` Once it stops, download it here: <${url}>` : ""}`,
				),
				// Everyone may have left while the recorder joined.
				peopled && left(channelId),
			]);
			return { channelId, url, noticePosted: !!r.noticeId };
		},

		// Stops the recording of the channel named, or of the one the member is
		// in, or the only one. One that is still starting counts, and is refused.
		async stop(userId: string, named?: string): Promise<Stopped | StopRefusal> {
			const channelIds = [...running.keys(), ...starting.keys()];
			const [only, ...others] = channelIds;
			if (!only) return { refused: "none_running" };
			const inside = discord.member(userId)?.channelId;
			const channelId =
				named ??
				channelIds.find((id) => id === inside) ??
				(others.length ? undefined : only);
			if (!channelId) return { refused: "which", channelIds };
			if (starting.has(channelId)) return { refused: "starting", channelId };
			const r = running.get(channelId);
			return r ? stopAs(userId, r) : { refused: "not_recorded", channelId };
		},

		// A press on a notice's Stop.
		async press(userId: string, id: number): Promise<Stopped | StopRefusal> {
			const r = running.values().find((one) => one.id === id);
			return r ? stopAs(userId, r) : { refused: "over" };
		},

		async guildAvailable() {
			const open = cutShort;
			cutShort = [];
			await Promise.all([
				// An outage hides who left.
				...[...running.keys()].map(left),
				...open.map(recover),
			]);
		},
	};
}

export type Recordings = ReturnType<typeof createRecordings>;
