import assert from "node:assert/strict";
import { it } from "node:test";
import { ChannelType, Events, MessageType, Status } from "discord.js";
import { client } from "../client.ts";
import { env } from "../env.ts";
import { hearMetrics, metrics } from "./discord.ts";

// discord.js's own client, so an upgrade that moves its internals shows here.
// Each packet goes to client.ws and then to its handler, as from the gateway.
it("caches a member from a voice or message packet only when they join voice uncached", (t) => {
	for (const name of ["messageCreated", "voiceChanged"] as const)
		t.mock.method(metrics, name, async () => {});
	hearMetrics();
	const internals = client as unknown as {
		user: { id: string };
		guilds: { _add(guild: object): void };
		ws: {
			status: Status;
			emit(event: string, data: object, shardId: number): void;
			handlePacket(packet: object, shard: object): void;
		};
	};
	const user = (id: string) => ({ id, username: id, discriminator: "0" });
	const member = (id: string, roles: string[]) => ({
		user: user(id),
		roles,
		joined_at: "2026-01-01T00:00:00Z",
	});
	internals.user = { id: "cavbot" };
	internals.ws.status = Status.Ready;
	internals.guilds._add({
		id: env.guildId,
		channels: [{ id: "general", type: ChannelType.GuildText, name: "general" }],
		roles: [{ id: "held", name: "held", permissions: "0" }],
		members: [member("human", ["held"])],
		voice_states: [],
	});
	const dispatch = (t: string, fields: object) => {
		const d = { guild_id: env.guildId, ...fields };
		internals.ws.emit(t, d, 0);
		internals.ws.handlePacket({ t, d }, { id: 0, status: Status.Ready });
	};
	const updated: string[] = [];
	client.on(Events.GuildMemberUpdate, (before) =>
		updated.push([...before.roles.cache.keys()].join()),
	);

	// Each packet shows the role already gone, and names someone who left.
	dispatch("MESSAGE_CREATE", {
		id: "1",
		channel_id: "general",
		type: MessageType.Default,
		timestamp: "2026-01-01T00:00:00Z",
		author: user("human"),
		member: { ...member("human", []), user: undefined },
		mentions: [{ ...user("gone"), member: member("gone", []) }],
	});
	dispatch("VOICE_STATE_UPDATE", {
		user_id: "human",
		channel_id: "voice",
		member: member("human", []),
	});
	dispatch("VOICE_STATE_UPDATE", {
		user_id: "gone",
		channel_id: null,
		member: member("gone", []),
	});

	const guild = client.guilds.cache.get(env.guildId);
	assert.deepEqual([...(guild?.members.cache.keys() ?? [])], ["human"]);
	dispatch("GUILD_MEMBER_UPDATE", member("human", []));
	assert.equal(updated.length, 1);

	// Joins voice before the member list arrives.
	dispatch("VOICE_STATE_UPDATE", {
		user_id: "early",
		channel_id: "voice",
		member: member("early", ["held"]),
	});
	assert.ok(guild?.members.cache.get("early")?.roles.cache.has("held"));
});
