import assert from "node:assert/strict";
import { it } from "node:test";
import { type ChatInputCommandInteraction, userMention } from "discord.js";
import { warnings } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import {
	infractionsReply,
	noWarnings,
	olderWarnings,
	runInfractions,
} from "./infractions.ts";
import { reasonLimit } from "./warn.ts";

const guild = "100";
const channel = "400";
const target = "500";
const moderator = "999";

// A row as /warn saves it, given on day `day` of 2026.
const saved = (day: number, reason: string, messageId: string | null) => ({
	memberId: target,
	moderatorId: moderator,
	channelId: channel,
	messageId,
	reason,
	createdAt: new Date(Date.UTC(2026, 0, day)),
});

it("says a member with no warnings has none", () => {
	const reply = infractionsReply(guild, target, []);
	assert.ok(reply.startsWith("✅") && reply.includes(noWarnings));
	assert.ok(reply.includes(userMention(target)));
});

it("lists a member's warnings newest first, linking each notice it has", async () => {
	const db = await testDatabase();
	await db
		.insert(warnings)
		.values([
			saved(1, "First [0]", null),
			saved(2, "Second [1]", "notice-2"),
			{ ...saved(3, "Someone else's", null), memberId: "501" },
		]);
	let reply = "";
	const interaction = {
		guildId: guild,
		options: { getUser: () => ({ id: target }) },
		deferReply: async () => {},
		editReply: async (content: string) => {
			reply = content;
		},
	};
	await runInfractions(
		interaction as unknown as ChatInputCommandInteraction,
		db,
	);

	assert.ok(
		reply.startsWith("⚠️") && /\b2\b/.test(reply.split("\n")[0] ?? ""),
		reply,
	);
	assert.ok(reply.indexOf("Second [1]") < reply.indexOf("First [0]"), reply);
	assert.ok(!reply.includes("Someone else's"), reply);
	assert.ok(reply.includes(userMention(moderator)), reply);
	const links = reply.match(/https:\/\/discord\.com\/channels\/\S+/g);
	assert.deepEqual(links, [
		`https://discord.com/channels/${guild}/${channel}/notice-2`,
	]);
});

it("ends a list too long for one message with a count of the rest", () => {
	const n = 20;
	const list = Array.from({ length: n }, (_, i) => ({
		id: n - i,
		...saved(n - i, `${"x".repeat(reasonLimit - 6)} [${n - i}]`, `m-${i}`),
	}));

	const reply = infractionsReply(guild, target, list);

	assert.ok(reply.length <= 2000, `${reply.length} characters`);
	const listed = list.filter((w) => reply.includes(w.reason)).length;
	assert.ok(listed > 0 && reply.includes(list[0]?.reason ?? "?"));
	const last = reply.split("\n").at(-1) ?? "";
	assert.ok(last.includes(olderWarnings), last);
	assert.ok(last.includes(String(n - listed)), last);
});
