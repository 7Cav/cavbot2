import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	type UserSelectMenuInteraction,
	userMention,
} from "discord.js";
import type { LetIn, LockRefusal } from "../tempVoice/runtime.ts";
import {
	alreadyLocked,
	letIn,
	letInPicked,
	locked,
	lockingOff,
	noSource,
	noticeNotPosted,
	notLetIn,
	notLocked,
	notLocker,
	notTold,
	pickerOpen,
	pressLockNotice,
	rateLimited,
	runVoiceLock,
	runVoiceUnlock,
	skipped,
	unlocked,
} from "./voiceLock.ts";
import { askOwner } from "./voiceRefusal.ts";

// The runtime, which refuses everything with `refusal` or answers a let-in
// with `result`.
function scene(refusal?: LockRefusal, result: Partial<LetIn> = {}) {
	const calls: unknown[][] = [];
	const voice = {
		lock: async () => refusal ?? { noticePosted: result.told ?? true },
		unlock: async (by: { id: string }, noticeIn?: string) => {
			calls.push([by.id, noticeIn]);
			return refusal;
		},
		letInRefusal: async () => refusal,
		letIn: async (channelId: string, by: { id: string }, picks: unknown) => {
			calls.push([channelId, by.id, picks]);
			return (
				refusal ?? { letIn: [], skipped: [], failed: [], told: true, ...result }
			);
		},
	};
	const interaction = {
		user: { id: "1", username: "ana" },
		deferReply: async () => {},
		editReply: async (reply: unknown) => reply,
	};
	const command = interaction as unknown as ChatInputCommandInteraction;
	return {
		calls,
		lock: async () => String(await runVoiceLock(command, voice)),
		unlock: async () => String(await runVoiceUnlock(command, voice)),
		press: (customId: string) =>
			pressLockNotice(
				{ ...interaction, customId } as unknown as ButtonInteraction,
				voice,
			) as Promise<unknown>,
		pick: async (...ids: string[]) =>
			String(
				await letInPicked(
					{
						...interaction,
						customId: "voice-lock::let-in-pick::55",
						values: ids,
						users: new Map(ids.map((id) => [id, { bot: id === "9" }])),
					} as unknown as UserSelectMenuInteraction,
					voice,
				),
			),
	};
}

describe("/voice-lock and /voice-unlock", () => {
	it("say what they did, and when the notice is missing", async () => {
		assert.ok((await scene().lock()).startsWith(`🔒 ${locked}`));
		assert.ok(!(await scene().lock()).includes(noticeNotPosted));
		const unposted = await scene(undefined, { told: false }).lock();
		assert.ok(unposted.startsWith(`🔒 ${locked}`));
		assert.ok(unposted.includes(noticeNotPosted));
		assert.ok((await scene().unlock()).startsWith(`🔓 ${unlocked}`));
	});

	for (const [refusal, ...says] of [
		[{ refused: "not_owner", ownerId: "8" }, askOwner, userMention("8")],
		[{ refused: "not_allowed" }, lockingOff],
		[{ refused: "already_locked" }, alreadyLocked],
		[{ refused: "not_locked" }, notLocked],
		[{ refused: "no_source" }, noSource],
		[{ refused: "rate_limited", until: new Date() }, rateLimited],
		[{ refused: "discord", cause: "missing_permissions" }, "permissions"],
	] as const)
		it(`say why they were refused: ${says[0]}`, async () => {
			for (const reply of [
				await scene(refusal).lock(),
				await scene(refusal).unlock(),
			]) {
				assert.ok(reply.startsWith("❌"));
				for (const words of says) assert.ok(reply.includes(words));
			}
		});
});

describe("a lock notice", () => {
	it("unlocks the channel it names", async () => {
		const s = scene();
		const reply = await s.press("voice-lock::unlock::55");
		assert.deepEqual(s.calls, [["1", "55"]]);
		assert.ok(String(reply).startsWith(`🔓 ${unlocked}`));
	});

	it("opens a member picker only for someone who may let in", async () => {
		const open = (await scene().press("voice-lock::let-in::55")) as {
			content: string;
			components: unknown[];
		};
		assert.ok(open.content.startsWith(pickerOpen));
		assert.equal(open.components.length, 1);
		const refused = await scene({ refused: "not_locker" }).press(
			"voice-lock::let-in::55",
		);
		assert.ok(String(refused).startsWith(`❌ ${notLocker}`));
	});

	it("says what became of each member picked", async () => {
		const s = scene(undefined, {
			letIn: ["2", "3"],
			skipped: [{ id: "9", why: "bot" }],
			failed: ["4"],
			told: false,
		});
		const reply = await s.pick("2", "3", "9", "4");
		assert.deepEqual(s.calls, [
			[
				"55",
				"1",
				[
					{ id: "2", bot: false },
					{ id: "3", bot: false },
					{ id: "9", bot: true },
					{ id: "4", bot: false },
				],
			],
		]);
		const [got, left, failed, ping] = reply.split("\n");
		assert.ok(got?.startsWith(`✅ ${letIn} ${userMention("2")}`));
		assert.ok(got?.includes(userMention("3")));
		assert.ok(left?.startsWith(`➖ ${skipped} ${userMention("9")}`));
		assert.ok(failed?.startsWith(`❌ ${notLetIn} ${userMention("4")}`));
		assert.ok(ping?.startsWith(notTold));
	});
});
