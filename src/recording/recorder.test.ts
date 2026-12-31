import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { log } from "../log.ts";
import { captureFiles } from "./capture.ts";
import { readPages, silence } from "./ogg.ts";
import {
	type RecordingEvent,
	startRecording,
	type VoiceEvents,
} from "./recorder.ts";

const second = 1000;
const minute = 60 * second;

let dir: string;
// The msg of each line that goes to Sentry.
let paged: () => string[];
beforeEach(async () => {
	for (const level of ["info", "warn"] as const)
		mock.method(log, level, () => {});
	const { mock: error } = mock.method(log, "error", (_msg: string) => {});
	paged = () => error.calls.map(({ arguments: [msg] }) => msg);
	mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
	dir = await mkdtemp(join(tmpdir(), "recorder-"));
});
afterEach(async () => {
	mock.timers.reset();
	mock.restoreAll();
	await rm(dir, { recursive: true });
});

const ann = { id: "1", name: "SGT.Example.A" };
const here = { channelId: "vc", deaf: false };
const speech = Buffer.from([0xfc, ...Array<number>(60).fill(7)]);

// A recording of the channel "vc" on a connection that does as it is told.
async function scene({
	deaf = false,
	undeafen = async () => {},
}: {
	deaf?: boolean;
	undeafen?: (signal: AbortSignal) => Promise<unknown>;
} = {}) {
	const heard: string[] = [];
	const did: string[] = [];
	let voice: VoiceEvents | undefined;
	let lift: AbortSignal | undefined;
	const recording = await startRecording(
		{ channelId: "vc", dir, recorder: 1 },
		async () => ({
			listen(events) {
				voice = events;
				events.self({ ...here, deaf });
			},
			undeafen(signal) {
				did.push("undeafen");
				lift = signal;
				return undeafen(signal);
			},
			chime: () => did.push("chime"),
			rejoin: () => did.push("rejoin"),
			renew: () => did.push("renew"),
			leave: () => did.push("leave"),
		}),
		(event: RecordingEvent) =>
			heard.push(event.type === "ended" ? event.reason : event.type),
	);
	assert.ok(voice);
	const { packet } = voice;
	return {
		...recording,
		voice,
		heard,
		did,
		// Whether the lift's request is called off.
		liftCancelled: () => lift?.aborted,
		say: (payload = speech) => packet(ann, { payload, timestamp: 0 }),
		tick: (ms: number) => mock.timers.tick(ms),
		// What it heard by the time everything is on disk, if it has ended.
		async all() {
			assert.ok(did.includes("leave"), "still recording");
			await recording.stop();
			return heard;
		},
	};
}

describe("a dropped connection", () => {
	it("goes on when the library gets it back, and is told unless it only resumed", async () => {
		const { voice, heard, did, say, tick, stop } = await scene();
		say();
		voice.dropped("socket_closed", true);
		tick(second);
		voice.ready();
		assert.deepEqual(heard, []);

		voice.dropped("socket_closed", true);
		voice.dropped("closed_4006", false);
		voice.dropped("new_server", false);
		tick(29 * second);
		voice.ready();
		assert.deepEqual(heard, ["reconnecting", "reconnected"]);
		tick(50 * second);
		assert.deepEqual(did, ["chime"]);
		await stop();
	});

	it("gets three more tries, and a try that works starts the count again", async () => {
		const { voice, all, did, tick } = await scene();
		const tries = () => did.filter((call) => call === "rejoin").length;
		const nextTry = () => {
			tick(30 * second);
			tick(second / 2);
		};
		voice.dropped("closed_4006", false);
		nextTry();
		assert.equal(tries(), 1);
		voice.dropped("new_server", false);
		nextTry();
		assert.equal(tries(), 2);
		voice.ready();

		voice.dropped("closed_4006", false);
		for (let i = 0; i < 3; i++) nextTry();
		assert.equal(tries(), 5);
		tick(30 * second);
		assert.deepEqual(await all(), [
			"reconnecting",
			"reconnected",
			"reconnecting",
			"connection_lost",
		]);
	});

	it("starts when nothing comes from the voice server for 3.5 s, once a report has", async () => {
		const { voice, heard, did, tick, stop } = await scene();
		tick(10 * second);
		for (let i = 0; i < 10; i++) {
			tick(second);
			voice.datagram("report");
		}
		voice.dropped("socket_closed", true);
		voice.ready();
		tick(3 * second);
		assert.deepEqual(heard, []);
		tick(second);
		assert.deepEqual(heard, ["reconnecting"]);
		assert.deepEqual(did, ["chime", "renew"]);
		await stop();
	});

	it("starts when the call's encryption setup holds back 3.5 s of audio, and ends at the fifth with none heard", async () => {
		const { voice, heard, did, tick, all } = await scene();
		const beats = (count: number, kind: "report" | "audio" | "held") => {
			for (let i = 0; i < count; i++) {
				voice.datagram(kind);
				tick(second / 2);
			}
		};
		const renewals = () => did.filter((call) => call === "renew").length;
		for (let i = 0; i < 10; i++) {
			beats(1, "held");
			beats(1, "audio");
		}
		// A speaker who stops while the setup finishes.
		beats(1, "held");
		beats(10, "report");
		beats(1, "audio");
		assert.deepEqual(heard, []);

		for (let i = 1; i < 5; i++) {
			beats(6, "held");
			assert.equal(renewals(), i - 1);
			beats(1, "held");
			assert.equal(renewals(), i);
			voice.ready();
		}
		beats(7, "held");
		assert.deepEqual(await all(), [
			...Array(4).fill(["reconnecting", "reconnected"]).flat(),
			"encryption_failed",
		]);
	});

	for (const [call, reason] of [
		["closed", "connection_lost"],
		["serverNotFound", "server_not_found"],
	] as const)
		it(`ends at once as ${reason} when the library can't go on`, async () => {
			const { voice, all } = await scene();
			voice[call]();
			assert.deepEqual(await all(), [reason]);
			assert.deepEqual(paged(), [`recording_${reason}`]);
		});
});

describe("the recorder's own voice state", () => {
	it("tells each server deafen and undeafen, and goes on", async () => {
		const { voice, heard, stop } = await scene();
		voice.self({ ...here, deaf: true });
		voice.self({ ...here, deaf: true });
		voice.self(here);
		assert.deepEqual(heard, ["deafened", "undeafened"]);
		await stop();
	});

	for (const [channelId, reason] of [
		["other", "moved"],
		[null, "disconnected"],
	] as const)
		it(`ends the recording once a moderator has ${reason} it`, async () => {
			const { voice, all } = await scene();
			voice.self({ channelId, deaf: false });
			assert.deepEqual(await all(), [reason]);
			assert.deepEqual(paged(), []);
		});
});

describe("a server deafen the recorder joins with", () => {
	it("is lifted and not told, but one after it is told and kept", async () => {
		// The lift waits on a rate limit while a moderator undeafens and deafens.
		const { voice, heard, did, liftCancelled, stop } = await scene({
			deaf: true,
			undeafen: () => new Promise(() => {}),
		});
		voice.self(here);
		assert.ok(liftCancelled());
		voice.self({ ...here, deaf: true });
		assert.deepEqual(heard, ["deafened"]);
		assert.equal(did.filter((call) => call === "undeafen").length, 1);
		assert.deepEqual(paged(), []);
		await stop();
	});

	for (const [failure, undeafen, msg] of [
		[
			"Discord refuses the lift",
			() => Promise.reject(new Error("Missing Permissions")),
			"recorder_deafen_lift_refused",
		],
		[
			"the lift does not come through",
			() => new Promise(() => {}),
			"recorder_deafen_lift_timed_out",
		],
	] as const)
		it(`is told and goes to Sentry when ${failure}`, async () => {
			const { heard, tick, liftCancelled, all } = await scene({
				deaf: true,
				undeafen,
			});
			tick(30 * second);
			await new Promise(setImmediate);
			assert.deepEqual(heard, ["deafened"]);
			assert.ok(liftCancelled());
			tick(30 * second);
			assert.deepEqual(await all(), ["deafened", "no_audio"]);
			assert.deepEqual(paged(), [msg]);
		});
});

describe("silence", () => {
	it("in the whole first minute ends the recording", async () => {
		const { all, tick } = await scene();
		tick(minute);
		assert.deepEqual(await all(), ["no_audio"]);
		assert.deepEqual(paged(), []);
	});

	it("of five minutes later is told once", async () => {
		const { say, heard, tick, stop } = await scene();
		say();
		tick(5 * minute);
		say();
		tick(5 * minute);
		assert.deepEqual(heard, []);
		for (let i = 0; i < 2; i++) {
			say();
			tick(6 * minute);
		}
		assert.deepEqual(heard, ["nothing_heard"]);
		await stop();
	});

	it("does not count while the connection is down", async () => {
		const { voice, heard, tick, say, stop } = await scene();
		tick(50 * second);
		voice.dropped("closed_4006", false);
		tick(20 * second);
		voice.ready();
		say();
		tick(minute);
		assert.deepEqual(heard, ["reconnecting", "reconnected"]);
		await stop();
	});
});

it("ends at the fifth encryption restart with no good audio in between", async () => {
	const { voice, say, heard, all } = await scene();
	const restart = (times: number) => {
		for (let i = 0; i < times; i++) voice.repaired();
	};
	restart(4);
	say();
	restart(4);
	say(silence);
	assert.deepEqual(heard, []);
	restart(1);
	assert.deepEqual(await all(), ["encryption_failed"]);
	assert.deepEqual(paged(), ["recording_encryption_failed"]);
});

it("keeps what it hears until it stops, but no packet that is not audio", async () => {
	const { say, heard, stop } = await scene();
	const encrypted = Buffer.from([...speech, 0xfa, 0xfa]);
	const zeros = Buffer.alloc(40);
	zeros[20] = 1;
	for (const payload of [encrypted, speech, zeros, silence]) say(payload);
	await stop();
	say();
	const kept: Buffer[] = [];
	for await (const { packet } of readPages(captureFiles(dir).data))
		if (packet.length) kept.push(Buffer.from(packet));
	assert.deepEqual(kept, [speech, silence]);
	assert.deepEqual(heard, []);
});

it("ends a recording it cannot write", async () => {
	await mkdir(captureFiles(dir).data);
	const heard = Promise.withResolvers<RecordingEvent>();
	await startRecording(
		{ channelId: "vc", dir, recorder: 1 },
		async () => ({
			listen() {},
			undeafen: async () => {},
			chime() {},
			rejoin() {},
			renew() {},
			leave() {},
		}),
		heard.resolve,
	);
	assert.deepEqual(await heard.promise, {
		type: "ended",
		reason: "write_failed",
	});
	assert.deepEqual(paged(), ["capture_failed"]);
});

it("leaves the channel when its directory can't be made", async () => {
	const file = join(dir, "file");
	await writeFile(file, "");
	let left = false;
	await assert.rejects(
		startRecording(
			{ channelId: "vc", dir: join(file, "recording"), recorder: 1 },
			async () => ({
				listen() {},
				undeafen: async () => {},
				chime() {},
				rejoin() {},
				renew() {},
				leave() {
					left = true;
				},
			}),
			() => {},
		),
	);
	assert.ok(left);
});
