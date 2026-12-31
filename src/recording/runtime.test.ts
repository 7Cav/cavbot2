import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { userMention } from "discord.js";
import { eq, sql } from "drizzle-orm";
import { hubs, recordingRoles, recordings } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { log } from "../log.ts";
import { captureFiles } from "./capture.ts";
import {
	deafened,
	endedWords,
	nothingHeard,
	reconnected,
	reconnecting,
	stopped,
	undeafened,
} from "./notice.ts";
import type { EndReason, RecordingEvent } from "./recorder.ts";
import { createRecordings } from "./runtime.ts";

const minute = 60_000;

// A guild with the channels vc1 to vc3, text and hub, where nco holds the
// recording role and pvt does not. Two recorders are free.
async function scene(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "recordings-"));
	t.after(() => rm(dir, { recursive: true }));
	for (const level of ["info", "warn", "error"] as const)
		t.mock.method(log, level, () => {});
	const db = await testDatabase();
	await db.insert(recordingRoles).values({ roleIds: ["rec"], version: 1 });
	await db.insert(hubs).values({ channelId: "hub", baseString: "Join" });
	t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });

	const roles: Record<string, string[]> = { nco: ["rec"], sgt: ["rec"] };
	// Who is in which channel.
	const voice = new Map<string, string>();
	const recorders = ["r1", "r2"];
	// Each recorder in a channel, and how it tells of what happens there.
	const inside = new Map<string, (event: RecordingEvent) => void>();
	const dirs: string[] = [];
	const built: number[] = [];
	const notices = new Map<string, { text: string; button?: number }>();
	const replies: string[] = [];
	const dms: string[] = [];
	const s = {
		db,
		dir,
		built,
		voice,
		recorders: recorders as string[] | undefined,
		dirs,
		notices,
		replies,
		dms,
		full: false,
		// The recorder and channel of each access given and not taken back.
		letIn: new Set<string>(),
		letInRefused: false,
		// What each take back waits for.
		lettingOut: undefined as Promise<void> | undefined,
		dmsClosed: false,
		chatClosed: false,
		joinFails: false,
		// What each join and each edit of a notice waits for.
		joining: undefined as Promise<void> | undefined,
		editing: undefined as Promise<void> | undefined,
		edits: 0,
		available: true,
		freeBytes: 2 ** 40,
		// What the recorder of a channel tells, once the runtime has heard it.
		async tell(channelId: string, event: RecordingEvent) {
			const hear = inside.get(channelId);
			assert.ok(hear, `no recorder in ${channelId}`);
			if (event.type === "ended") inside.delete(channelId);
			hear(event);
			await settled();
		},
		fault: (channelId: string, reason: EndReason) =>
			s.tell(channelId, { type: "ended", reason }),
		async go(userId: string, to?: string) {
			const from = voice.get(userId);
			if (to) voice.set(userId, to);
			else voice.delete(userId);
			if (from) await runtime.left(from);
		},
		async tick(ms: number) {
			t.mock.timers.tick(ms);
			await settled();
		},
		recorded: () => [...inside.keys()],
		rows: () => db.select().from(recordings).orderBy(recordings.id),
		async ended() {
			return (await s.rows()).map((row) => row.ended);
		},
		lastNotice() {
			const last = [...notices.values()].at(-1);
			assert.ok(last);
			return last;
		},
	};
	// Everything the runtime does on its own ends in a write or a call here.
	async function settled() {
		for (let i = 0; i < 5; i++) {
			await db.select().from(recordings);
			await new Promise(setImmediate);
		}
	}

	const inUse = new Map<string, string>();
	const runtime = createRecordings(
		db,
		{
			recorders: () =>
				s.recorders
					?.filter((id) => !inUse.has(id))
					.map((id) => ({
						id,
						async record(channelId, dir, hear) {
							assert.ok(!inUse.has(id), `${id} is not free`);
							assert.ok(s.letIn.has(`${id} ${channelId}`), "not let in");
							inUse.set(id, channelId);
							if (s.joinFails) {
								inUse.delete(id);
								throw new Error("no voice");
							}
							dirs.push(dir);
							inside.set(channelId, (event) => {
								if (event.type === "ended") inUse.delete(id);
								hear(event);
							});
							await s.joining;
							return {
								async stop() {
									inUse.delete(id);
									inside.delete(channelId);
								},
							};
						},
					})),
			member: (id) => ({
				name: `Name.${id}`,
				roleIds: roles[id] ?? [],
				channelId: voice.get(id) ?? null,
			}),
			channelName: (id) => (id === "text" ? undefined : `Channel ${id}`),
			sees: (channelId) => channelId !== "private",
			full: () => s.full,
			async letIn(channelId, recorderId) {
				if (s.letInRefused) throw new Error("Missing Permissions");
				const access = `${recorderId} ${channelId}`;
				s.letIn.add(access);
				return async () => {
					assert.ok(!inside.has(channelId), "the recorder is still inside");
					await s.lettingOut;
					s.letIn.delete(access);
				};
			},
			occupied: (channelId) =>
				s.available ? voice.values().some((id) => id === channelId) : undefined,
			async postNotice(channelId, text, button) {
				if (s.chatClosed) throw new Error("Missing Access");
				notices.set(`m${channelId}`, { text, button });
				return `m${channelId}`;
			},
			async editNotice(_, messageId, text, button) {
				s.edits++;
				await s.editing;
				if (!notices.has(messageId)) throw new Error("Unknown Message");
				notices.set(messageId, { text, button });
			},
			async reply(_, messageId, userId, content) {
				if (!notices.has(messageId)) throw new Error("Unknown Message");
				assert.ok(content.includes(userMention(userId)));
				replies.push(content);
			},
			async dm(userId, content) {
				if (s.dmsClosed) throw new Error("Cannot send messages to this user");
				dms.push(`${userId} ${content}`);
			},
			freeBytes: async () => s.freeBytes,
		},
		{
			dir,
			panelUrl: "https://panel.example",
			build: (id) => built.push(id),
		},
	);
	voice.set("nco", "vc1");
	return Object.assign(s, runtime);
}

describe("a start", () => {
	it("records the member's channel, posts the notice and sends the link", async (t) => {
		const s = await scene(t);
		const url = "https://panel.example/recordings/1";
		assert.deepEqual(await s.start("nco"), {
			channelId: "vc1",
			url,
			noticePosted: true,
		});
		assert.deepEqual(s.dirs, [join(s.dir, "1")]);
		assert.equal(s.lastNotice().button, 1);
		assert.ok(s.lastNotice().text.includes(userMention("nco")));
		assert.equal(s.dms.length, 1);
		assert.ok(s.dms[0]?.startsWith("nco ") && s.dms[0].includes(url));
		const [row] = await s.rows();
		assert.partialDeepStrictEqual(row, {
			channelId: "vc1",
			channelName: "Channel vc1",
			starterId: "nco",
			starterName: "Name.nco",
			recorderId: "r1",
			noticeId: "mvc1",
			stoppedAt: null,
			ended: null,
			files: "building",
		});
	});

	it("records a channel the member names from anywhere", async (t) => {
		const s = await scene(t);
		await s.start("sgt", "vc2");
		assert.deepEqual(s.recorded(), ["vc2"]);
	});

	it("records a channel the member is in but can't see, as when moved there", async (t) => {
		const s = await scene(t);
		await s.go("nco", "private");
		await s.start("nco");
		assert.deepEqual(s.recorded(), ["private"]);
	});

	it("goes on when the DM is refused or the notice can't be posted", async (t) => {
		const s = await scene(t);
		s.dmsClosed = true;
		s.chatClosed = true;
		const started = await s.start("nco");
		assert.ok("url" in started && started.url && !started.noticePosted);
		assert.deepEqual(s.recorded(), ["vc1"]);
	});

	it("is refused when it can't be recorded or the member may not, and leaves no row", async (t) => {
		const s = await scene(t);
		const refused = async (by: string, channel?: string) => {
			const result = await s.start(by, channel);
			return "refused" in result && result.refused;
		};
		assert.equal(await refused("pvt", "vc1"), "no_role");
		assert.equal(await refused("sgt"), "no_channel");
		assert.equal(await refused("nco", "text"), "not_voice");
		assert.equal(await refused("nco", "hub"), "hub");
		assert.equal(await refused("nco", "private"), "hidden");
		s.letInRefused = true;
		assert.equal(await refused("nco"), "no_access");
		s.letInRefused = false;
		s.full = true;
		assert.equal(await refused("nco"), "full");
		s.recorders = undefined;
		assert.equal(await refused("nco"), "off");
		await s.db.delete(recordingRoles);
		s.recorders = ["r1"];
		s.full = false;
		assert.equal(await refused("nco"), "no_role");
		assert.deepEqual(await s.rows(), []);
	});

	it("is refused in a channel being recorded, and when no recorder is free", async (t) => {
		const s = await scene(t);
		await s.start("nco", "vc1");
		assert.deepEqual(await s.start("sgt", "vc1"), {
			refused: "already",
			channelId: "vc1",
		});
		await s.start("nco", "vc2");
		assert.deepEqual(await s.start("nco", "vc3"), {
			refused: "no_recorder",
			channelIds: ["vc1", "vc2"],
		});
	});

	it("takes its own channel and recorder when others start at the same time", async (t) => {
		const s = await scene(t);
		const results = await Promise.all(
			["vc1", "vc1", "vc2"].map((id) => s.start("nco", id)),
		);
		assert.deepEqual(
			results.map((r) => ("refused" in r ? r.refused : r.channelId)),
			["vc1", "already", "vc2"],
		);
	});

	it("leaves nothing behind when the recorder can't join", async (t) => {
		const s = await scene(t);
		s.joinFails = true;
		assert.deepEqual(await s.start("nco"), {
			refused: "failed",
			channelId: "vc1",
		});
		assert.deepEqual(await s.rows(), []);
		assert.equal(s.letIn.size, 0);
		s.joinFails = false;
		assert.ok(!("refused" in (await s.start("nco"))));
	});

	it("that ends before it is in leaves nothing running", async (t) => {
		const s = await scene(t);
		const join = Promise.withResolvers<void>();
		s.joining = join.promise;
		const start = s.start("nco");
		await s.tick(0);
		await s.fault("vc1", "server_not_found");
		join.resolve();
		assert.deepEqual(await start, { refused: "failed", channelId: "vc1" });
		assert.deepEqual(await s.ended(), ["server_not_found"]);
		assert.equal(s.letIn.size, 0);
		assert.deepEqual(await s.stop("nco"), { refused: "none_running" });
	});
});

describe("the recorder's access to its channel", () => {
	it("lasts until the recording ends, by a stop or a fault", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		assert.deepEqual([...s.letIn], ["r1 vc1"]);
		await s.stop("nco");
		assert.equal(s.letIn.size, 0);
		await s.start("nco");
		await s.fault("vc1", "connection_lost");
		assert.equal(s.letIn.size, 0);
	});

	it("is not taken from the next recording there by the last one's end", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		const out = Promise.withResolvers<void>();
		s.lettingOut = out.promise;
		await s.stop("nco");
		const next = s.start("nco");
		await s.tick(0);
		out.resolve();
		assert.ok(!("refused" in (await next)));
		assert.deepEqual([...s.letIn], ["r1 vc1"]);
	});
});

describe("a member's stop", () => {
	it("closes the row, and the notice says who stopped it and loses its button", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		await s.tick(65 * minute + 9000);
		assert.deepEqual(await s.stop("sgt", "vc1"), { channelId: "vc1" });
		const [row] = await s.rows();
		assert.equal(+(row?.stoppedAt ?? 0), Date.now());
		assert.equal(row?.ended, "member");
		assert.equal(row?.stoppedByName, "Name.sgt");
		assert.deepEqual(s.built, [1]);
		const { text, button } = s.lastNotice();
		assert.ok(text.includes(`\`1:05:09\` ${stopped} by ${userMention("sgt")}`));
		assert.equal(button, undefined);
		assert.deepEqual(s.replies, []);
		assert.deepEqual(s.recorded(), []);
	});

	it("picks the channel named, else the member's, else the only one", async (t) => {
		const s = await scene(t);
		assert.deepEqual(await s.stop("nco"), { refused: "none_running" });
		await s.start("nco", "vc1");
		assert.deepEqual(await s.stop("sgt", "vc2"), {
			refused: "not_recorded",
			channelId: "vc2",
		});
		await s.start("nco", "vc2");
		assert.deepEqual(await s.stop("sgt"), {
			refused: "which",
			channelIds: ["vc1", "vc2"],
		});
		assert.deepEqual(await s.stop("nco"), { channelId: "vc1" });
		assert.deepEqual(await s.stop("sgt"), { channelId: "vc2" });
	});

	it("takes a recording role, or to be the starter", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		assert.deepEqual(await s.stop("pvt"), { refused: "no_role" });
		assert.deepEqual(await s.press("pvt", 1), { refused: "no_role" });
		assert.deepEqual(s.recorded(), ["vc1"]);
		await s.db
			.update(recordingRoles)
			.set({ roleIds: [] })
			.where(eq(recordingRoles.one, true));
		assert.deepEqual(await s.stop("nco"), { channelId: "vc1" });
	});

	it("from a button reaches only the recording the notice is of", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		assert.deepEqual(await s.press("sgt", 1), { channelId: "vc1" });
		await s.start("nco");
		assert.deepEqual(await s.press("sgt", 1), { refused: "over" });
		assert.deepEqual(s.recorded(), ["vc1"]);
	});
});

describe("a recording stops by itself", () => {
	it("once the last human has left", async (t) => {
		const s = await scene(t);
		s.voice.set("pvt", "vc1");
		await s.start("nco");
		await s.go("nco", "vc2");
		assert.deepEqual(s.recorded(), ["vc1"]);
		// The cache empties in an outage, and nobody has left.
		s.available = false;
		await s.left("vc1");
		assert.deepEqual(s.recorded(), ["vc1"]);
		s.available = true;
		await s.go("pvt");
		assert.deepEqual(await s.ended(), ["empty"]);
		assert.ok(s.lastNotice().text.includes(endedWords.empty));
		assert.deepEqual(s.replies, []);
	});

	it("when the last human left while the recorder was joining", async (t) => {
		const s = await scene(t);
		const join = Promise.withResolvers<void>();
		s.joining = join.promise;
		const start = s.start("nco");
		await s.tick(0);
		await s.tick(5000);
		assert.deepEqual(await s.stop("nco"), {
			refused: "starting",
			channelId: "vc1",
		});
		assert.deepEqual(await s.stop("sgt"), {
			refused: "starting",
			channelId: "vc1",
		});
		await s.go("nco");
		join.resolve();
		await start;
		const [row] = await s.rows();
		assert.equal(row?.ended, "empty");
		assert.equal(+row.startedAt, Date.now());
		const { text, button } = s.lastNotice();
		assert.ok(text.includes(`\`0:00:00\` ${stopped}: ${endedWords.empty}`));
		assert.equal(button, undefined);
	});

	it("when the last human left during an outage", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		s.voice.clear();
		await s.guildAvailable();
		assert.deepEqual(await s.ended(), ["empty"]);
	});

	it("at 6 hours", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		await s.tick(6 * 60 * minute - 1);
		assert.deepEqual(await s.ended(), [null]);
		await s.tick(1);
		assert.deepEqual(await s.ended(), ["time_limit"]);
		assert.equal(s.replies.length, 1);
	});

	it("within a minute of the disk going under 1 GiB free", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		s.freeBytes = 2 ** 30;
		await s.tick(minute);
		assert.deepEqual(await s.ended(), [null]);
		s.freeBytes--;
		await s.tick(minute);
		assert.deepEqual(await s.ended(), ["disk_full"]);
		assert.equal(s.replies.length, 1);
	});

	it("on a fault, which pings the starter, or when the recorder is moved or disconnected", async (t) => {
		const s = await scene(t);
		for (const [reason, pings] of [
			["moved", 0],
			["disconnected", 0],
			["connection_lost", 1],
			["server_not_found", 1],
			["encryption_failed", 1],
			["no_audio", 1],
			["write_failed", 1],
		] as const) {
			await s.start("nco");
			s.replies.length = 0;
			await s.fault("vc1", reason);
			assert.equal((await s.ended()).at(-1), reason);
			assert.ok(s.lastNotice().text.includes(endedWords[reason]));
			assert.equal(s.lastNotice().button, undefined);
			assert.equal(s.replies.length, pings, reason);
			assert.deepEqual(await s.stop("nco"), { refused: "none_running" });
		}
	});

	it("and says so when Postgres can't close its row", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		await s.db.execute(
			sql`alter table bot.recordings add check (ended is null)`,
		);
		await s.fault("vc1", "connection_lost");
		assert.deepEqual(await s.ended(), [null]);
		assert.ok(s.lastNotice().text.includes(endedWords.connection_lost));
		assert.equal(s.replies.length, 1);
	});
});

describe("a notice", () => {
	it("shows each reconnect and deafen as it happens", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		for (const [type, line] of [
			["reconnecting", reconnecting],
			["reconnected", reconnected],
			["deafened", deafened],
			["undeafened", undeafened],
		] as const) {
			await s.tick(1000);
			const [title] = s.lastNotice().text.split("\n");
			await s.tell("vc1", { type });
			const lines = s.lastNotice().text.split("\n");
			assert.ok(lines.at(-1)?.endsWith(line));
			assert.notEqual(lines[0], title);
			assert.equal(s.lastNotice().button, 1);
		}
	});

	it("gets one warning under it when nothing is heard, and the recording goes on", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		await s.tell("vc1", { type: "nothing_heard" });
		assert.equal(s.replies.length, 1);
		assert.ok(s.replies[0]?.includes(nothingHeard));
		assert.deepEqual(s.recorded(), ["vc1"]);
	});

	it("has one edit waiting at most, and a warning waits for none", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		const edit = Promise.withResolvers<void>();
		s.editing = edit.promise;
		for (let i = 0; i < 5; i++) {
			await s.tell("vc1", { type: "reconnecting" });
			await s.tell("vc1", { type: "reconnected" });
		}
		await s.tell("vc1", { type: "nothing_heard" });
		assert.equal(s.replies.length, 1);
		edit.resolve();
		await s.tick(0);
		assert.equal(s.edits, 2);
		assert.ok(s.lastNotice().text.endsWith(nothingHeard));
	});

	it("that is gone leaves the recording running and its warnings to a DM", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		s.notices.clear();
		await s.tell("vc1", { type: "nothing_heard" });
		assert.ok(s.dms.at(-1)?.includes(nothingHeard));
		s.dmsClosed = true;
		await s.fault("vc1", "connection_lost");
		assert.deepEqual(await s.ended(), ["connection_lost"]);
	});
});

describe("a restart", () => {
	// A row the last process left open, with its capture last written this many
	// minutes in.
	async function leftOpen(s: Awaited<ReturnType<typeof scene>>, minutes = 90) {
		const [row] = await s.db
			.insert(recordings)
			.values({
				channelId: "vc1",
				channelName: "Channel vc1",
				starterId: "nco",
				starterName: "Name.nco",
				recorderId: "r1",
				noticeId: "mvc1",
				startedAt: new Date(Date.now() - 600 * minute),
			})
			.returning();
		assert.ok(row);
		const stoppedAt = new Date(+row.startedAt + minutes * minute);
		const dir = join(s.dir, String(row.id));
		await mkdir(dir);
		await writeFile(captureFiles(dir).data, "");
		await utimes(captureFiles(dir).data, stoppedAt, stoppedAt);
		return stoppedAt;
	}

	it("closes what it cut short at the capture's end, builds it and tells the starter", async (t) => {
		const s = await scene(t);
		const stoppedAt = await leftOpen(s);
		s.notices.set("mvc1", { text: "", button: 1 });
		await s.load();
		assert.deepEqual(s.built, []);
		await s.guildAvailable();
		const [row] = await s.rows();
		assert.partialDeepStrictEqual(row, { ended: "restart", stoppedAt });
		assert.deepEqual(s.built, [1]);
		const { text, button } = s.lastNotice();
		assert.ok(text.includes(`\`1:30:00\` ${stopped}: ${endedWords.restart}`));
		assert.equal(button, undefined);
		assert.equal(s.replies.length, 1);
		assert.deepEqual(s.dms, []);
	});

	it("tells the starter by DM when the notice is gone, and puts no stop before the start", async (t) => {
		const s = await scene(t);
		// Nobody was heard, so nothing was written since the capture was made.
		await leftOpen(s, -1);
		await s.load();
		await s.guildAvailable();
		assert.equal(s.dms.length, 1);
		assert.ok(s.dms[0]?.includes(endedWords.restart));
		const [row] = await s.rows();
		assert.deepEqual(row?.stoppedAt, row?.startedAt);
	});

	it("leaves alone what had stopped, and what this process records", async (t) => {
		const s = await scene(t);
		await s.start("nco");
		await s.stop("nco");
		await leftOpen(s);
		await s.load();
		await s.start("nco");
		await s.guildAvailable();
		await s.guildAvailable();
		assert.deepEqual(await s.ended(), ["member", "restart", null]);
		assert.deepEqual(s.recorded(), ["vc1"]);
		assert.deepEqual(s.built, [1, 2]);
		assert.deepEqual(await s.stop("nco"), { channelId: "vc1" });
	});
});
