import assert from "node:assert/strict";
import { it } from "node:test";
import { checkTestGuild, writeTarget } from "./discord.ts";

// Answers the two calls the check makes, for a guild of the given size.
const discord = (members: number) => async (url: string) =>
	Response.json(
		url.includes("/users/@me")
			? { username: "testbot" }
			: { name: "test guild", approximate_member_count: members },
	);

it("refuses a guild the size of a live server", async () => {
	await assert.rejects(checkTestGuild("token", "1", discord(4000)));
	await assert.rejects(checkTestGuild("token", "1", discord(101)));
	assert.match(
		await checkTestGuild("token", "1", discord(8)),
		/testbot.*test guild/,
	);
});

it("names the guild a write acts on, so api can refuse one outside the test guild", async () => {
	const channels = async (url: string) =>
		Response.json(url.endsWith("/channels/7") ? { guild_id: "1" } : {});
	for (const [path, guild] of [
		["/guilds/1/roles", "1"],
		["/applications/9/guilds/2/commands", "2"],
		["/channels/7/messages", "1"],
		["/channels/8", undefined],
		["/guilds/1/../2/roles", undefined],
		["/guilds/1/%2e%2e/2/roles", undefined],
		["/channels/8/messages?x=/guilds/1", undefined],
		["/guilds/1/..%2f..%2f2/roles", undefined],
		["/users/@me", undefined],
	] as const)
		assert.equal(await writeTarget("token", path, channels), guild, path);
});
