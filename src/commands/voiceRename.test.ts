import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	channelMention,
	userMention,
} from "discord.js";
import type { RenameRefusal } from "../tempVoice/runtime.ts";
import { askOwner, notSpawned, ownerless } from "./voiceRefusal.ts";
import {
	emptyName,
	longName,
	renamed,
	renamedTwice,
	renameFailed,
	renameToSuggestion,
	runVoiceRename,
} from "./voiceRename.ts";

// The runtime, which records each rename and refuses it with `refusal`.
function scene(refusal?: RenameRefusal) {
	const calls: { by: string; name: string; channelId?: string }[] = [];
	const voice = {
		rename: async (by: { id: string }, name: string, channelId?: string) => {
			calls.push({ by: by.id, name, channelId });
			return refusal ?? { renamed: name };
		},
	};
	const interaction = {
		user: { id: "1", username: "ana" },
		deferReply: async () => {},
		editReply: async (content: string) => content,
	};
	return {
		calls,
		run: async (name: string, knock: boolean | null = null) =>
			String(
				await runVoiceRename(
					{
						...interaction,
						options: { getString: () => name, getBoolean: () => knock },
					} as unknown as ChatInputCommandInteraction,
					voice,
				),
			),
		press: async (customId: string) =>
			String(
				await renameToSuggestion(
					{ ...interaction, customId } as unknown as ButtonInteraction,
					voice,
				),
			),
	};
}

describe("/voice-rename", () => {
	for (const [typed, knock, sent] of [
		["  Alpha Briefing ", null, "Alpha Briefing"],
		["🚁".repeat(100), null, "🚁".repeat(100)],
		["🚦Alpha", false, "🚦Alpha"],
		["🚦", false, "🚦"],
		["Alpha", true, "🚦 Alpha"],
		["🚦 🚦️  Alpha", true, "🚦 Alpha"],
		["é".repeat(98), true, `🚦 ${"é".repeat(98)}`],
	] as const)
		it(`takes "${typed.slice(0, 20)}" with knock-channel ${knock}`, async () => {
			const s = scene();
			const reply = await s.run(typed, knock);
			assert.deepEqual(
				s.calls.map((c) => c.name),
				[sent],
			);
			assert.ok(reply.startsWith(`✅ ${renamed}`));
			assert.ok(reply.includes(sent));
		});

	for (const [typed, knock, why] of [
		["  ", null, emptyName],
		["é".repeat(101), null, `${longName} 100`],
		["🚦 ", true, emptyName],
		["é".repeat(99), true, `${longName} 98`],
	] as const)
		it(`refuses "${typed.slice(0, 20)}" with knock-channel ${knock}`, async () => {
			const s = scene();
			assert.ok((await s.run(typed, knock)).startsWith(`❌ ${why}`));
			assert.deepEqual(s.calls, []);
		});

	for (const [refusal, why, names] of [
		[
			{ refused: "not_spawned", channelId: "7" },
			notSpawned,
			channelMention("7"),
		],
		[{ refused: "not_owner", ownerId: "8" }, askOwner, userMention("8")],
		[{ refused: "not_owner", ownerId: null }, ownerless, ""],
		[
			{ refused: "rate_limited", until: new Date(60_000) },
			renamedTwice,
			"<t:60:R>",
		],
		[
			{ refused: "discord", cause: "missing_permissions" },
			renameFailed,
			"permissions",
		],
	] as const)
		it(`says why a rename was refused: ${why}`, async () => {
			const reply = await scene(refusal).run("Alpha");
			assert.ok(reply.startsWith(`❌ ${why}`));
			assert.ok(reply.includes(names));
		});
});

it("renames the channel a name button names", async () => {
	const s = scene();
	const reply = await s.press("voice-rename::name::55::🚦 A/3-7 HQ");
	assert.deepEqual(s.calls, [
		{ by: "1", name: "🚦 A/3-7 HQ", channelId: "55" },
	]);
	assert.ok(reply.startsWith("✅"));
});
