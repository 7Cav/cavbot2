import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChannelType, MessageType } from "discord.js";
import {
	categoryOf,
	type MetricsMessage,
	messageRow,
	sections,
	weekStart,
} from "./core.ts";
import { channel, fakeGuild } from "./testing.ts";

const { GuildCategory, GuildText } = ChannelType;

describe("sections", () => {
	const roles = [
		{ id: "platoon", name: "1/A/1-7" },
		{ id: "hq", name: "A/1-7 HQ" },
		{ id: "company", name: "A/1-7" },
		{ id: "s1", name: "S1 - Department" },
		{ id: "s1-hq", name: "S1 - HQ" },
		{ id: "clerk", name: "S1 Clerk" },
		{ id: "rtc", name: "RTC - Leads/Seniors/HQ" },
		{ id: "game", name: "Squad" },
	];
	for (const [what, category, roleIds, name = category] of [
		["a company takes the role named as it", "▬ A/1-7 ▬", ["company"], "A/1-7"],
		["a company with no role counts its channels", "B/1-7", []],
		[
			"a department takes every role with its code",
			"▬ S1 Department ▬",
			["s1", "s1-hq"],
			"S1 Department",
		],
		[
			"a department goes by its code, not its name",
			"Recruit Training Command",
			["rtc"],
		],
		[
			"another category counts its channels, even one named as a role",
			"Squad",
			[],
		],
	] as [string, string, string[], string?][])
		it(what, () => {
			const channels = [
				channel("cat", GuildCategory, null, category),
				channel("text", GuildText, "cat"),
			];
			assert.deepEqual(sections(fakeGuild({ channels, roles })), [
				{ categoryId: "cat", name, roleIds },
			]);
		});

	it("follows Discord's category order, by position then age", () => {
		const category = (id: string, rawPosition: number) => ({
			...channel(id, GuildCategory),
			rawPosition,
		});
		const channels = [
			category("1000", 1),
			category("999", 1),
			category("2000", 0),
			...["1000", "999", "2000"].map((id) =>
				channel(`text-${id}`, GuildText, id),
			),
		];
		assert.deepEqual(
			sections(fakeGuild({ channels })).map((s) => s.categoryId),
			["2000", "999", "1000"],
		);
	});

	it("leaves out a category with no channel", () => {
		const channels = [
			channel("cat", GuildCategory),
			channel("text", GuildText),
		];
		assert.deepEqual(sections(fakeGuild({ channels })), []);
	});
});

it("counts a channel for its category, and a thread for its parent's", () => {
	const of = (id: string) => categoryOf(fakeGuild(), id);
	assert.deepEqual(["general", "thread", "loose", "unknown"].map(of), [
		"cat-a",
		"cat-a",
		"",
		undefined,
	]);
});

describe("messageRow", () => {
	const addressed = (message: Partial<MetricsMessage>) =>
		messageRow(
			{
				id: "m1",
				type: MessageType.Default,
				author: { id: "human" },
				timestamp: "2026-11-11T15:30:00.000000+00:00",
				mentions: [],
				...message,
			},
			"cat-a",
		)?.addressedIds;
	for (const [what, message, want] of [
		["a message counts", {}, []],
		[
			"a reply addresses its target and the mentions once, never its author",
			{
				type: MessageType.Reply,
				mentions: [{ id: "target" }, { id: "human" }, { id: "other" }],
				referenced_message: { author: { id: "target" } },
			},
			["target", "other"],
		],
		[
			"a reply to a deleted message counts",
			{ type: MessageType.Reply, referenced_message: null },
			[],
		],
		["a bot's doesn't", { author: { id: "bot", bot: true } }, undefined],
		["a webhook's doesn't", { webhook_id: "hook" }, undefined],
		["a system message doesn't", { type: MessageType.UserJoin }, undefined],
	] as const satisfies [
		string,
		Partial<MetricsMessage>,
		string[] | undefined,
	][])
		it(what, () => assert.deepEqual(addressed({ ...message }), want));
});

it("starts a week on Monday 00:00 UTC", () => {
	const start = (at: string) => weekStart(new Date(at)).toISOString();
	assert.equal(start("2026-10-05T00:00:00Z"), "2026-10-05T00:00:00.000Z");
	assert.equal(start("2026-10-04T23:59:59Z"), "2026-09-28T00:00:00.000Z");
	assert.equal(start("2026-10-05T01:00:00+02:00"), "2026-09-28T00:00:00.000Z");
});
