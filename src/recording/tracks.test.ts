import assert from "node:assert/strict";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	truncate,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { captureFiles, startCapture } from "./capture.ts";
import { packetSamples, silence } from "./ogg.ts";
import { buildTracks, trackPath } from "./tracks.ts";

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "recording-"));
});
afterEach(() => rm(dir, { recursive: true }));

const ann = { id: "1", name: "SGT.Example.A" };
const ben = { id: "2", name: "PFC.Example.B" };

// A 20 ms Opus packet that says `word`.
const speech = (word: string) =>
	Buffer.concat([Buffer.from([0xfc]), Buffer.from(word.padEnd(10))]);

type Sent = {
	from: typeof ann;
	// When it arrives, in ms.
	at: number;
	// Its RTP timestamp in ms. Its arrival by default.
	rtp?: number;
	packet: Buffer;
};
const say = (from: typeof ann, at: number, word: string, rtp = at): Sent => ({
	from,
	at,
	rtp,
	packet: speech(word),
});
// 20 ms packets from `at` on, each word numbered.
const talk = (from: typeof ann, at: number, count: number, rtp = at) =>
	Array.from({ length: count }, (_, i) =>
		say(from, at + i * 20, `${at}.${i}`, rtp + i * 20),
	);

async function capture(sent: Sent[]) {
	let now = 0;
	const capture = await startCapture(dir, assert.ifError, () => now);
	for (const { from, at, rtp = at, packet } of sent) {
		now = at;
		capture.packet(from, { payload: packet, timestamp: (rtp * 48) >>> 0 });
	}
	return capture;
}

// What a track says and when, in ms, and how long it runs.
async function listen(speakerId: string) {
	const bytes = await readFile(trackPath(dir, speakerId));
	const words: [at: number, word: string][] = [];
	let samples = 0;
	for (let at = 0, page = 0; at < bytes.length; page++) {
		const sizes = bytes.subarray(at + 27, at + 27 + bytes.readUInt8(at + 26));
		at += 27 + sizes.length;
		let packet = at;
		for (const size of sizes) {
			at += size;
			if (size === 255) continue;
			const payload = bytes.subarray(packet, at);
			packet = at;
			if (page < 2) continue; // the headers
			if (!payload.equals(silence))
				words.push([samples / 48, payload.toString("latin1", 1).trimEnd()]);
			samples += packetSamples(payload);
		}
	}
	return { words, length: samples / 48 };
}
const starts = async (speakerId: string, words: string[]) =>
	(await listen(speakerId)).words.filter(([, word]) => words.includes(word));

async function record(sent: Sent[]) {
	await (await capture(sent)).end();
	return buildTracks(dir);
}

describe("buildTracks", () => {
	it("lines every speaker's track up from the first packet anyone sent", async () => {
		const speakers = await record([
			...talk(ann, 5000, 50),
			...talk(ben, 7000, 50),
		]);
		assert.deepEqual(speakers, [ann, ben]);
		assert.deepEqual(await starts("1", ["5000.0"]), [[0, "5000.0"]]);
		assert.deepEqual(await starts("2", ["7000.0"]), [[2000, "7000.0"]]);
	});

	it("runs speech on through jitter", async () => {
		await record([
			say(ann, 0, "a"),
			say(ann, 95, "b", 20),
			say(ann, 96, "c", 40),
			say(ann, 97, "d", 60),
		]);
		assert.deepEqual((await listen("1")).words, [
			[0, "a"],
			[20, "b"],
			[40, "c"],
			[60, "d"],
		]);
	});

	it("places speech by its arrival after a pause, whatever the RTP timestamps say", async () => {
		// On a new voice connection, Discord carries on from the last timestamp.
		await record([
			...talk(ann, 0, 50),
			...talk(ann, 1500, 50, 1040),
			...talk(ann, 6000, 50, 2080),
		]);
		const { words, length } = await listen("1");
		assert.equal(words.length, 150);
		assert.deepEqual(
			words.filter(([, word]) => word.endsWith(".0")).map(([at]) => at),
			[0, 1500, 6000],
		);
		assert.equal(length, 7000);
	});

	it("keeps speech with no pause within half a second of its arrival", async () => {
		// Ann loses every other packet on the way. Ben's arrive twice too fast.
		await record([
			...Array.from({ length: 100 }, (_, i) => say(ann, i * 40, `${i}`)),
			...Array.from({ length: 200 }, (_, i) =>
				say(ben, 4000 + i * 10, `${i}`, i * 20),
			),
		]);
		// Half a second, and the last packet.
		const drift = 500 + 20;
		const annEnds = (await listen("1")).length;
		assert.ok(Math.abs(annEnds - 4000) <= drift, `Ann's ends at ${annEnds}`);
		const benEnds = (await listen("2")).length;
		assert.ok(Math.abs(benEnds - 6000) <= drift, `Ben's ends at ${benEnds}`);
	});

	it("places the next word by its arrival when Discord marks the pause with silence", async () => {
		await record([
			say(ann, 0, "a"),
			{ from: ann, at: 20, packet: silence },
			say(ann, 300, "b"),
		]);
		assert.deepEqual((await listen("1")).words, [
			[0, "a"],
			[300, "b"],
		]);
	});

	it("puts packets that arrive out of order back in order", async () => {
		await record([
			say(ann, 0, "a", 0),
			say(ann, 20, "c", 40),
			say(ann, 40, "b", 20),
		]);
		assert.deepEqual(
			(await listen("1")).words.map(([, word]) => word),
			["a", "b", "c"],
		);
	});

	it("keeps packets in order as the RTP timestamps wrap", async () => {
		const wrap = 2 ** 32 / 48;
		await record(talk(ann, 0, 40, wrap - 400));
		assert.deepEqual(
			(await listen("1")).words.map(([, word]) => word),
			Array.from({ length: 40 }, (_, i) => `0.${i}`),
		);
	});

	it("gives a speaker who sent only silence a track that plays", async () => {
		assert.deepEqual(await record([{ from: ann, at: 0, packet: silence }]), [
			ann,
		]);
		assert.deepEqual(await listen("1"), { words: [], length: 100 });
	});

	it("builds the tracks of a capture a crash cut short", async () => {
		await record([...talk(ann, 0, 50), ...talk(ben, 1000, 50)]);
		const { data, speakers } = captureFiles(dir);
		// Into Ben's last packet, and into the line of a third speaker.
		await truncate(data, (await readFile(data)).length - 30);
		const lines = await readFile(speakers, "utf8");
		await rm(trackPath(dir, "1"));
		await writeFile(speakers, `${lines}{"stream":3,"id":"3"`);

		assert.deepEqual(await buildTracks(dir), [ann, ben]);
		assert.equal((await listen("1")).words.length, 50);
		assert.equal((await listen("2")).words.length, 49);
	});
});

describe("startCapture", () => {
	it("reports a capture it cannot write, and stays up", async () => {
		await mkdir(captureFiles(dir).data);
		const failures: unknown[] = [];
		const capture = await startCapture(dir, (err) => failures.push(err));
		for (const { packet } of talk(ann, 0, 40))
			capture.packet(ann, { payload: packet, timestamp: 0 });
		await assert.rejects(capture.end(), { code: "EISDIR" });
		for (const { packet } of talk(ann, 0, 40))
			capture.packet(ann, { payload: packet, timestamp: 0 });
		assert.equal(failures.length, 1);
	});
});
