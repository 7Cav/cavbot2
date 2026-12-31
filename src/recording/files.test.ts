import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { recordings } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { log } from "../log.ts";
import { dayMs } from "../time.ts";
import { captureFiles, startCapture } from "./capture.ts";
import { createRecordingFiles, infoPath, mixPath } from "./files.ts";
import { endedWords } from "./notice.ts";
import { trackPath } from "./tracks.ts";

const ann = { id: "11", name: "SGT.Example.A" };
const ben = { id: "12", name: "PFC.Example.B" };
const speech = Buffer.from([0xfc, ...Array<number>(60).fill(7)]);
const startedAt = new Date("2026-10-01T19:00:00Z");
const stoppedAt = new Date("2026-10-01T20:30:05Z");

async function scene(t: TestContext) {
	t.mock.method(log, "info", () => {});
	t.mock.method(log, "warn", () => {});
	const errors = t.mock.method(log, "error", () => {});
	const db = await testDatabase();
	const dir = await mkdtemp(join(tmpdir(), "recording-files-"));
	t.after(() => rm(dir, { recursive: true }));
	const s = {
		db,
		dir,
		mixed: [] as string[][],
		// Stands in for ffmpeg, after it began to write.
		ffmpeg: async () => {},
		errors: () => errors.mock.calls.map((call) => call.arguments[0]),
		folder: (id: number) => join(dir, String(id)),
		rows: () => db.select().from(recordings).orderBy(recordings.id),
		row: async () => (await s.rows())[0],
		// A recording that has stopped, with its capture on disk.
		async record(
			speakers: (typeof ann)[],
			row: Partial<typeof recordings.$inferInsert> = {},
		) {
			const [added] = await db
				.insert(recordings)
				.values({
					channelId: "1001",
					channelName: "Ops",
					starterId: "77",
					starterName: "1LT.Example.S",
					recorderId: "r1",
					startedAt,
					stoppedAt,
					ended: "empty",
					...row,
				})
				.returning();
			assert.ok(added);
			const capture = await startCapture(s.folder(added.id), assert.ifError);
			for (const speaker of speakers)
				capture.packet(speaker, { payload: speech, timestamp: 0 });
			await capture.end();
			return added.id;
		},
	};
	const files = createRecordingFiles(db, {
		dir,
		async mix(tracks, path) {
			s.mixed.push([...tracks]);
			await writeFile(path, "mix");
			await s.ffmpeg();
		},
	});
	return Object.assign(s, files);
}

describe("a build", () => {
	it("leaves the tracks, the info file and the mix, with the speakers on the row", async (t) => {
		const s = await scene(t);
		const id = await s.record([ann, ben]);
		await s.build(id);
		assert.partialDeepStrictEqual(await s.row(), {
			files: "ready",
			speakers: [ann, ben],
		});
		const folder = s.folder(id);
		const tracks = [trackPath(folder, "11"), trackPath(folder, "12")];
		assert.deepEqual(s.mixed, [tracks]);
		for (const path of [...tracks, mixPath(folder)])
			assert.ok((await stat(path)).size > 0);
		const info = await readFile(infoPath(folder), "utf8");
		for (const part of [
			"Ops (1001)",
			"1LT.Example.S (77)",
			"2026-10-01 19:00:00z",
			"2026-10-01 20:30:05z",
			endedWords.empty,
			"SGT.Example.A (11)",
			"PFC.Example.B (12)",
		])
			assert.ok(info.includes(part), part);
	});

	it("with nobody heard is ready, and has no mix", async (t) => {
		const s = await scene(t);
		const id = await s.record([]);
		await s.build(id);
		assert.partialDeepStrictEqual(await s.row(), {
			files: "ready",
			speakers: [],
		});
		assert.deepEqual(s.mixed, []);
		assert.ok(existsSync(infoPath(s.folder(id))));
	});

	it("whose mix fails keeps the tracks, leaves no half of a mix, and pages once", async (t) => {
		const s = await scene(t);
		const id = await s.record([ann]);
		s.ffmpeg = () => Promise.reject(new Error("no room"));
		await s.build(id);
		assert.partialDeepStrictEqual(await s.row(), {
			files: "mix_failed",
			speakers: [ann],
		});
		const left = await readdir(s.folder(id));
		assert.ok(left.includes("11.ogg") && left.includes("info.txt"));
		assert.deepEqual(
			left.filter((name) => name.startsWith("mix")),
			[],
		);
		assert.deepEqual(s.errors(), ["recording_mix_failed"]);
	});

	it("that fails pages once and leaves only the capture, and the next recording is still built", async (t) => {
		const s = await scene(t);
		const lost = await s.record([ann]);
		const next = await s.record([ben]);
		// Built once before, and unreadable since.
		await s.build(lost);
		const { data } = captureFiles(s.folder(lost));
		await rm(data);
		await mkdir(data);
		void s.build(lost);
		await s.build(next);
		assert.deepEqual(
			(await s.rows()).map((row) => row.files),
			["failed", "ready"],
		);
		assert.deepEqual(s.errors(), ["recording_build_failed"]);
		assert.deepEqual((await readdir(s.folder(lost))).sort(), [
			"capture.data",
			"capture.speakers",
		]);
	});

	it("with no capture on disk fails and pages nobody", async (t) => {
		const s = await scene(t);
		const id = await s.record([]);
		await rm(s.folder(id), { recursive: true });
		await s.build(id);
		assert.equal((await s.row())?.files, "failed");
		assert.deepEqual(s.errors(), []);
	});

	it("waits for the one before it", async (t) => {
		const s = await scene(t);
		const first = await s.record([ann]);
		const second = await s.record([ben]);
		const mixing = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		s.ffmpeg = () => {
			mixing.resolve();
			return finish.promise;
		};
		void s.build(first);
		const done = s.build(second);
		await mixing.promise;
		assert.deepEqual(await s.remove(first), { refused: "building" });
		assert.ok(!existsSync(trackPath(s.folder(second), "12")));
		finish.resolve();
		await done;
		assert.equal(s.mixed.length, 2);
		assert.ok(existsSync(mixPath(s.folder(second))));
	});

	it("that the last process did not finish is done again at the start", async (t) => {
		const s = await scene(t);
		t.mock.timers.enable({ apis: ["setInterval", "Date"], now: stoppedAt });
		const half = await s.record([ann]);
		const open = await s.record([ben], { stoppedAt: null, ended: null });
		await writeFile(trackPath(s.folder(half), "11"), "half a track");
		await s.start();
		// Once the queue is empty.
		await s.build(0);
		assert.equal((await s.row())?.files, "ready");
		assert.equal(s.mixed.length, 1);
		assert.ok(!existsSync(infoPath(s.folder(open))));
	});
});

describe("a deletion", () => {
	it("takes the files and the row 30 days after the stop, at the start and each hour", async (t) => {
		const s = await scene(t);
		const now = +stoppedAt + 30 * dayMs;
		t.mock.timers.enable({ apis: ["setInterval", "Date"], now });
		const due = await s.record([ann], {
			stoppedAt: new Date(now - 30 * dayMs - 1),
			files: "ready",
		});
		const soon = await s.record([ann], {
			stoppedAt: new Date(now - 30 * dayMs + 1000),
			files: "mix_failed",
		});
		const runs = await s.record([ann], { stoppedAt: null, ended: null });
		const ids = async () => (await s.rows()).map((row) => row.id);
		await s.start();
		assert.deepEqual(await ids(), [soon, runs]);
		assert.ok(!existsSync(s.folder(due)));
		assert.ok(existsSync(s.folder(soon)));

		t.mock.timers.tick(60 * 60_000);
		for (let i = 0; i < 100 && (await ids()).includes(soon); i++)
			await new Promise(setImmediate);
		assert.deepEqual(await ids(), [runs]);
		assert.ok(!existsSync(s.folder(soon)));
		assert.ok(existsSync(s.folder(runs)));
		assert.deepEqual(s.errors(), []);
	});

	it("now takes the files and the row, but never of a running recording", async (t) => {
		const s = await scene(t);
		const id = await s.record([ann], { stoppedAt: null, ended: null });
		assert.deepEqual(await s.remove(id), { refused: "running" });
		assert.ok(existsSync(s.folder(id)));
		await s.db.update(recordings).set({ stoppedAt, files: "ready" });
		assert.equal(await s.remove(id), undefined);
		assert.equal(await s.row(), undefined);
		assert.ok(!existsSync(s.folder(id)));
	});
});
