import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { makeZip, predictLength } from "client-zip";
import type { recordings } from "../db/schema.ts";
import type { Speaker } from "./capture.ts";
import { infoPath, mixPath } from "./files.ts";
import { trackPath } from "./tracks.ts";

// What a recording (GLOSSARY.md) offers to download, and how the files are
// named on the computer they go to.

type Row = typeof recordings.$inferSelect;

// 50 characters of 4 bytes fit in the 255 bytes a file name may have, with
// what comes after them.
const longest = 50;
const forbidden = /[<>:"/\\|?*]/g;
const unseen = /[\p{Cc}\p{Bidi_Control}]/gu;
// Windows keeps these for devices, whatever the extension.
const reserved =
	/^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³])(?=\s*(\.|$))/i;

// A name that Windows, macOS and Linux all take at the start of a file name.
export function safeName(name: string) {
	const kept = [
		...name
			.toWellFormed()
			.normalize()
			.replace(unseen, "")
			.replace(forbidden, "_")
			// A file that starts with a dot is hidden.
			.replace(/^[\s.]+/, ""),
	];
	const safe = kept.slice(0, longest).join("").trimEnd();
	return safe.replace(reserved, "_$&") || "Unnamed";
}

// Windows and macOS take two names that differ in case alone for one.
function trackNames(speakers: readonly Speaker[]) {
	const taken = new Set<string>();
	return speakers.map(({ name }) => {
		const safe = safeName(name);
		let unique = safe;
		for (let n = 2; taken.has(unique.toLowerCase()); n++)
			unique = `${safe} (${n})`;
		taken.add(unique.toLowerCase());
		return `${unique}.ogg`;
	});
}

// 1-7 NCO Meeting 2026-12-14 2000z
export function downloadName({ channelName, startedAt }: Row) {
	const at = startedAt.toISOString();
	return `${safeName(channelName)} ${at.slice(0, 10)} ${at.slice(11, 16).replace(":", "")}z`;
}

const sizeOf = async (path: string) =>
	(await stat(path, { throwIfNoEntry: false }))?.size;

// Opens each file only when the zip gets to it, and closes it when the
// download is cut short too. client-zip does not close it itself.
async function* opened<Entry extends { path: string }>(
	entries: readonly Entry[],
) {
	for (const entry of entries) {
		const input = createReadStream(entry.path);
		try {
			yield { ...entry, input };
		} finally {
			input.destroy();
		}
	}
}

// The downloads of a recording, each undefined when there is none: before its
// files are built, when the build failed, or when nobody was heard.
export async function downloadsOf(
	dir: string,
	row: Row,
	// The info file holds Discord IDs, so a share link's zip goes without.
	{ infoFile }: { infoFile: boolean },
) {
	const built = row.files === "ready" || row.files === "mix_failed";
	if (!built || !row.speakers.length) return {};
	const folder = join(dir, String(row.id));
	const names = trackNames(row.speakers);
	const files = row.speakers.map(({ id }, i) => ({
		path: trackPath(folder, id),
		name: names[i],
	}));
	if (infoFile) files.push({ path: infoPath(folder), name: "info.txt" });
	const mix = mixPath(folder);
	const [mixBytes, ...sizes] = await Promise.all(
		[mix, ...files.map(({ path }) => path)].map(sizeOf),
	);
	const entries = files.flatMap((file, i) => {
		const size = sizes[i];
		return size === undefined
			? []
			: [{ ...file, size, lastModified: row.startedAt }];
	});
	return {
		mix: mixBytes === undefined ? undefined : { path: mix, bytes: mixBytes },
		// A deletion in progress takes the files before the row.
		tracks:
			entries.length < files.length
				? undefined
				: {
						bytes: Number(predictLength(entries)),
						// Stored, as Opus does not compress.
						zip: () => makeZip(opened(entries)),
					},
	};
}
