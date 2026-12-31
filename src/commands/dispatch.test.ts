import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
	DiscordAPIError,
	type Interaction,
	type InteractionReplyOptions,
	MessageFlags,
	RESTJSONErrorCodes,
} from "discord.js";
import { dispatch, errorReply } from "./dispatch.ts";
import type { Command } from "./types.ts";

type Sent = {
	via: "reply" | "followUp" | "editReply";
	content?: string;
	flags?: unknown;
};

// The logfmt lines dispatch writes, as key/value maps.
function captureLog(t: TestContext) {
	const lines: Map<string, string>[] = [];
	t.mock.method(process.stdout, "write", (chunk: string) => {
		const pairs = chunk.trim().matchAll(/(\w+)=("(?:[^"\\]|\\.)*"|\S*)/g);
		lines.push(
			new Map([...pairs].map(([, key = "", value = ""]) => [key, value])),
		);
		return true;
	});
	return lines;
}

const invoked = (lines: Map<string, string>[]) =>
	lines.filter((line) => line.get("msg") === "command_invoked");

function fakeInteraction(
	state: { replied?: boolean; deferred?: boolean },
	onSend: () => void,
	refuse?: { via: Sent["via"]; err: unknown },
) {
	const sent: Sent[] = [];
	const send =
		(via: Sent["via"]) => async (options: string | InteractionReplyOptions) => {
			onSend();
			if (refuse?.via === via) throw refuse.err;
			sent.push(
				typeof options === "string"
					? { via, content: options, flags: undefined }
					: { via, content: options.content, flags: options.flags },
			);
		};
	const interaction = {
		commandName: "test",
		user: { id: "123", username: "trooper.j" },
		replied: state.replied ?? false,
		deferred: state.deferred ?? false,
		isChatInputCommand: () => true,
		reply: send("reply"),
		followUp: send("followUp"),
		editReply: send("editReply"),
	};
	return { interaction: interaction as unknown as Interaction, sent };
}

function registryOf(execute: Command["execute"]) {
	return new Map<string, Command>([
		[
			"test",
			{
				data: {
					name: "test",
					toJSON: () => ({ name: "test", description: "" }),
				},
				execute,
			},
		],
	]);
}

describe("dispatch", () => {
	it("logs one command_invoked line with the metrics contract keys", async (t) => {
		const lines = captureLog(t);
		const { interaction } = fakeInteraction({}, () => {});

		await dispatch(
			interaction,
			registryOf(async () => {}),
		);

		assert.equal(invoked(lines).length, 1);
		const line = invoked(lines)[0];
		assert.equal(line?.get("command"), "test");
		assert.match(line?.get("latency_ms") ?? "", /^\d+$/);
		assert.equal(line?.get("discord_id"), "123");
		assert.equal(line?.get("username"), "trooper.j");
	});

	it("still answers when the command throws a value the logger cannot JSON-encode", async (t) => {
		captureLog(t);
		const { interaction, sent } = fakeInteraction({}, () => {});
		const circular: { self?: unknown; id: bigint } = { id: 10062n };
		circular.self = circular;

		await dispatch(
			interaction,
			registryOf(async () => {
				throw circular;
			}),
		);

		assert.equal(sent[0]?.content, errorReply);
	});

	for (const { state, via, flags } of [
		{ state: {}, via: "reply", flags: MessageFlags.Ephemeral },
		// The deferred placeholder takes the error and keeps the defer's visibility.
		{ state: { deferred: true }, via: "editReply", flags: undefined },
		{
			state: { deferred: true, replied: true },
			via: "followUp",
			flags: MessageFlags.Ephemeral,
		},
	] as const) {
		it(`answers a failed command with ${via} when ${JSON.stringify(state)}`, async (t) => {
			const lines = captureLog(t);
			let invokedBeforeReply = false;
			const { interaction, sent } = fakeInteraction(state, () => {
				invokedBeforeReply = invoked(lines).length === 1;
			});

			await dispatch(
				interaction,
				registryOf(async () => {
					throw new Error("boom");
				}),
			);

			assert.deepEqual(sent, [{ via, content: errorReply, flags }]);
			// latency_ms covers the command, not the error reply.
			assert.ok(invokedBeforeReply);
		});
	}

	it("answers with a private follow-up when the deferred placeholder was deleted", async (t) => {
		captureLog(t);
		const unknownMessage = new DiscordAPIError(
			{ code: RESTJSONErrorCodes.UnknownMessage, message: "Unknown Message" },
			RESTJSONErrorCodes.UnknownMessage,
			404,
			"PATCH",
			"/webhooks/1/token/messages/@original",
			{},
		);
		const { interaction, sent } = fakeInteraction(
			{ deferred: true },
			() => {},
			{
				via: "editReply",
				err: unknownMessage,
			},
		);

		await dispatch(
			interaction,
			registryOf(async () => {
				throw new Error("boom");
			}),
		);

		assert.deepEqual(sent, [
			{ via: "followUp", content: errorReply, flags: MessageFlags.Ephemeral },
		]);
	});
});
