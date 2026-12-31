import { existsSync } from "node:fs";
import { glob, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { and, asc, eq, isNotNull, lt } from "drizzle-orm";
import type { Database } from "../db/index.ts";
import { recordings } from "../db/schema.ts";
import { log } from "../log.ts";
import { dayMs, zuluStamp } from "../time.ts";
import { captureFiles, type Speaker } from "./capture.ts";
import { endedWords } from "./notice.ts";
import { buildTracks, trackPath } from "./tracks.ts";

// What members download of a recording (GLOSSARY.md) that has stopped: its
// tracks, info file and mix, built one recording at a time, and deleted 30
// days after the stop.

const keptFor = 30 * dayMs;
export const keptUntil = (stoppedAt: Date) => new Date(+stoppedAt + keptFor);
const sweepEvery = 60 * 60_000;

export const infoPath = (dir: string) => join(dir, "info.txt");
export const mixPath = (dir: string) => join(dir, "mix.ogg");

const infoText = (
	row: typeof recordings.$inferSelect,
	speakers: readonly Speaker[],
) =>
	[
		`Channel: ${row.channelName} (${row.channelId})`,
		`Started by: ${row.starterName} (${row.starterId})`,
		`Started: ${zuluStamp(row.startedAt)}`,
		`Stopped: ${row.stoppedAt && zuluStamp(row.stoppedAt)}`,
		`Ended: ${row.ended && endedWords[row.ended]}`,
		"",
		"Speakers:",
		...(speakers.length
			? speakers.map(({ id, name }) => `${name} (${id})`)
			: ["None"]),
		"",
	].join("\n");

export function createRecordingFiles(
	db: Database,
	{
		dir,
		mix,
	}: {
		dir: string;
		// Writes the mix of these tracks to a path.
		mix(tracks: readonly string[], path: string): Promise<unknown>;
	},
) {
	const folderOf = (id: number) => join(dir, String(id));

	async function buildTracksAndInfo(row: typeof recordings.$inferSelect) {
		const folder = folderOf(row.id);
		try {
			const speakers = await buildTracks(folder);
			await writeFile(infoPath(folder), infoText(row, speakers));
			return speakers;
		} catch (err) {
			// A kill while the recorder joined leaves a row without a capture.
			const neverBegan =
				err instanceof Error &&
				"code" in err &&
				err.code === "ENOENT" &&
				!Object.values(captureFiles(folder)).some((path) => existsSync(path));
			log[neverBegan ? "warn" : "error"]("recording_build_failed", {
				recording_id: row.id,
				err,
			});
			// A full disk gets its room back. Only the capture stays.
			for await (const audio of glob("*.ogg", { cwd: folder }))
				await rm(join(folder, audio));
			await rm(infoPath(folder), { force: true });
		}
	}

	async function buildMix(id: number, speakers: readonly Speaker[]) {
		const path = mixPath(folderOf(id));
		try {
			await mix(
				speakers.map((speaker) => trackPath(folderOf(id), speaker.id)),
				path,
			);
			return true;
		} catch (err) {
			log.error("recording_mix_failed", { recording_id: id, err });
			await rm(path, { force: true });
			return false;
		}
	}

	async function buildNow(id: number) {
		const started = performance.now();
		const [row] = await db
			.select()
			.from(recordings)
			.where(eq(recordings.id, id));
		if (!row) return;
		const speakers = await buildTracksAndInfo(row);
		const files = !speakers
			? "failed"
			: !speakers.length || (await buildMix(id, speakers))
				? "ready"
				: "mix_failed";
		await db
			.update(recordings)
			.set({ speakers, files })
			.where(eq(recordings.id, id));
		log.info("recording_files_built", {
			recording_id: id,
			files,
			speakers: speakers?.length,
			duration_ms: Math.round(performance.now() - started),
		});
	}

	let queue = Promise.resolve();
	// Builds a stopped recording's files, after the builds asked for before it.
	// Never rejects.
	function build(id: number) {
		queue = queue
			.then(() => buildNow(id))
			.catch((err: unknown) =>
				log.error("recording_files_not_recorded", { recording_id: id, err }),
			);
		return queue;
	}

	// Deletes a recording now, its files before its row. One that is running, or
	// whose files are being built, stays. The log line names who deleted it, if
	// anyone did.
	async function remove(
		id: number,
		by?: { username: string; forum_user_id: number },
	): Promise<{ refused: "running" | "building" } | undefined> {
		const [row] = await db
			.select()
			.from(recordings)
			.where(eq(recordings.id, id));
		if (!row) return;
		if (!row.stoppedAt) return { refused: "running" };
		if (row.files === "building") return { refused: "building" };
		await rm(folderOf(id), { recursive: true, force: true });
		await db.delete(recordings).where(eq(recordings.id, id));
		log.info("recording_deleted", {
			recording_id: id,
			channel_id: row.channelId,
			starter_id: row.starterId,
			...by,
		});
	}

	async function sweep() {
		const due = await db
			.select({ id: recordings.id })
			.from(recordings)
			.where(lt(recordings.stoppedAt, new Date(Date.now() - keptFor)));
		for (const { id } of due)
			await remove(id).catch((err: unknown) =>
				log.error("recording_not_deleted", { recording_id: id, err }),
			);
	}

	return {
		build,
		remove,

		// Builds again what the last process was building, and starts the
		// deletions.
		async start() {
			const unbuilt = await db
				.select({ id: recordings.id })
				.from(recordings)
				.where(
					and(
						isNotNull(recordings.stoppedAt),
						eq(recordings.files, "building"),
					),
				)
				.orderBy(asc(recordings.id));
			for (const { id } of unbuilt) void build(id);
			await sweep();
			setInterval(
				() =>
					sweep().catch((err: unknown) =>
						log.error("recording_sweep_failed", { err }),
					),
				sweepEvery,
			);
		},
	};
}

export type RecordingFiles = ReturnType<typeof createRecordingFiles>;
