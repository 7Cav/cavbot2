import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { sampleRate, writePage } from "./ogg.ts";

// A recording's capture, as Craig keeps one: each packet as it came, with
// when it arrived. buildTracks makes the tracks from it once the recording
// has ended, however it ended.

export const captureFiles = (dir: string) => ({
	// One Ogg page per packet, placed at its arrival, on a stream per speaker.
	// An empty page follows each, placed at the packet's RTP timestamp. Nothing
	// reads it: as in Craig, it is there to diagnose a track's timing.
	data: join(dir, "capture.data"),
	// One line of JSON per speaker, as first heard.
	speakers: join(dir, "capture.speakers"),
});

export type Speaker = { id: string; name: string };
export type Packet = { payload: Buffer; timestamp: number };

// The packets held back per speaker, so one that arrives late still goes in
// its place. A new voice connection that sets the timestamps back loses the
// packets this sorts in among the old ones, up to 0.3 s, as it does in Craig.
const held = 16;

// `failed` hears once of a write that failed, such as on a full disk.
// Nothing after it is kept.
export async function startCapture(
	dir: string,
	failed: (err: unknown) => void,
	clock = () => performance.now(),
) {
	await mkdir(dir, { recursive: true });
	const files = captureFiles(dir);
	const data = createWriteStream(files.data);
	const speakers = createWriteStream(files.speakers);
	const written = Promise.all([finished(data), finished(speakers)]);
	written.catch((err) => {
		data.destroy();
		speakers.destroy();
		failed(err);
	});

	const started = clock();
	const heard = new Map<
		string,
		{ stream: number; page: number; waiting: (Packet & { at: number })[] }
	>();

	type Heard = NonNullable<ReturnType<typeof heard.get>>;
	function writeNext(from: Heard) {
		const packet = from.waiting.shift();
		if (!packet || !data.writable) return;
		for (const [position, packets] of [
			[packet.at, [packet.payload]],
			[packet.timestamp, [Buffer.alloc(0)]],
		] as const)
			data.write(
				writePage({
					stream: from.stream,
					number: from.page++,
					position,
					packets,
				}),
			);
	}

	return {
		packet(speaker: Speaker, { payload, timestamp }: Packet) {
			let from = heard.get(speaker.id);
			if (!from) {
				from = { stream: heard.size + 1, page: 0, waiting: [] };
				heard.set(speaker.id, from);
				if (speakers.writable)
					speakers.write(
						`${JSON.stringify({ stream: from.stream, id: speaker.id, name: speaker.name })}\n`,
					);
			}
			const at = Math.floor(((clock() - started) * sampleRate) / 1000);
			const last = from.waiting.at(-1);
			from.waiting.push({ payload, timestamp, at });
			// | 0, since the timestamps wrap at 32 bits.
			if (last && ((timestamp - last.timestamp) | 0) < 0)
				from.waiting.sort((a, b) => (a.timestamp - b.timestamp) | 0);
			if (from.waiting.length >= held) writeNext(from);
		},

		// Resolves once everything is on disk.
		async end() {
			for (const from of heard.values())
				while (from.waiting.length) writeNext(from);
			data.end();
			speakers.end();
			await written;
		},
	};
}
