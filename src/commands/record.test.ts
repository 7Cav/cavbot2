import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	channelMention,
} from "discord.js";
import type {
	Started,
	StartRefusal,
	Stopped,
	StopRefusal,
} from "../recording/runtime.ts";
import {
	already,
	full,
	hidden,
	isHub,
	needRole,
	noAccess,
	noChannel,
	noneRunning,
	noRecorder,
	noticeNotPosted,
	notRecorded,
	notStarted,
	notVoice,
	over,
	pressStop,
	recording,
	recordingOff,
	runRecord,
	stillStarting,
	stopped,
	which,
} from "./record.ts";

const interaction = {
	user: { id: "1" },
	deferReply: async () => {},
	editReply: async (reply: unknown) => reply,
};
async function run(sub: string, result: object) {
	return String(
		await runRecord(
			{
				...interaction,
				options: { getSubcommand: () => sub, getChannel: () => null },
			} as unknown as ChatInputCommandInteraction,
			{
				start: async () => result as Started,
				stop: async () => result as Stopped,
			},
		),
	);
}

const vc = channelMention("5");
const other = channelMention("6");

describe("/record start", () => {
	it("gives the link, and says when the notice is missing", async () => {
		const url = "https://panel.example/recordings/1";
		const reply = await run("start", {
			channelId: "5",
			url,
			noticePosted: true,
		});
		for (const words of [`✅ ${recording}`, vc, url])
			assert.ok(reply.includes(words));
		assert.ok(!reply.includes(noticeNotPosted));
		const bare = await run("start", { channelId: "5", noticePosted: false });
		assert.ok(bare.includes(noticeNotPosted));
		assert.ok(!bare.includes("http") && !bare.includes("undefined"));
	});

	for (const [refusal, ...says] of [
		[{ refused: "off" }, recordingOff],
		[{ refused: "no_role" }, needRole],
		[{ refused: "no_channel" }, noChannel],
		[{ refused: "not_voice", channelId: "5" }, notVoice, vc],
		[{ refused: "hidden", channelId: "5" }, hidden, vc],
		[{ refused: "hub", channelId: "5" }, isHub, vc],
		[{ refused: "already", channelId: "5" }, already, vc],
		[{ refused: "no_recorder", channelIds: ["5", "6"] }, noRecorder, vc, other],
		[
			{ refused: "no_access", channelId: "5", recorderId: "9" },
			noAccess,
			vc,
			"<@9>",
		],
		[{ refused: "full", channelId: "5" }, full, vc],
		[{ refused: "failed", channelId: "5" }, notStarted, vc],
	] satisfies [StartRefusal, ...string[]][])
		it(`says why it was refused: ${says[0]}`, async () => {
			const reply = await run("start", refusal);
			assert.ok(reply.startsWith("❌"));
			for (const words of says) assert.ok(reply.includes(words));
		});
});

describe("/record stop and the Stop button", () => {
	for (const [result, marker, ...says] of [
		[{ channelId: "5" }, "✅", stopped, vc],
		[{ refused: "none_running" }, "❌", noneRunning],
		[{ refused: "over" }, "❌", over],
		[{ refused: "no_role" }, "❌", needRole],
		[{ refused: "not_recorded", channelId: "5" }, "❌", notRecorded, vc],
		[{ refused: "starting", channelId: "5" }, "❌", stillStarting, vc],
		[{ refused: "which", channelIds: ["5", "6"] }, "❌", which, vc, other],
	] satisfies [Stopped | StopRefusal, string, ...string[]][])
		it(`say what came of it: ${says[0]}`, async () => {
			const pressed: unknown[] = [];
			const press = await pressStop(
				{
					...interaction,
					customId: "record::stop::7",
				} as unknown as ButtonInteraction,
				{
					press: async (userId, id) => {
						pressed.push(userId, id);
						return result;
					},
				},
			);
			assert.deepEqual(pressed, ["1", 7]);
			for (const reply of [await run("stop", result), String(press)]) {
				assert.ok(reply.startsWith(marker));
				for (const words of says) assert.ok(reply.includes(words));
			}
		});
});
