import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	ChannelType,
	Client,
	OverwriteType,
	PermissionFlagsBits,
	type PermissionsBitField,
	Routes,
} from "discord.js";
import { letIn } from "./access.ts";

const { Administrator, Connect, Speak, Stream, ViewChannel } =
	PermissionFlagsBits;

type Overwrite = { allow: bigint; deny: bigint };

// A channel of discord.js's own, in a private category's shape, and what the
// calls to Discord leave of the recorder's overwrite.
function scene({ has, roles = 0n }: { has?: Overwrite; roles?: bigint }) {
	const client = new Client({ intents: [] });
	const internals = client as unknown as {
		guilds: { _add(guild: object): void };
	};
	const row = (
		id: string,
		type: OverwriteType,
		{ allow, deny }: Overwrite,
	) => ({
		id,
		type,
		allow: String(allow),
		deny: String(deny),
	});
	const raw = (recorder?: Overwrite) => ({
		id: "vc",
		type: ChannelType.GuildVoice,
		name: "vc",
		bitrate: 64000,
		permission_overwrites: [
			row("guild", OverwriteType.Role, {
				allow: 0n,
				deny: ViewChannel | Connect,
			}),
			...(recorder ? [row("rec", OverwriteType.Member, recorder)] : []),
		],
	});
	internals.guilds._add({
		id: "guild",
		roles: [
			{ id: "guild", name: "@everyone", permissions: "0" },
			{ id: "bots", name: "bots", permissions: String(roles) },
		],
		members: [{ user: { id: "rec", username: "rec" }, roles: ["bots"] }],
		channels: [raw(has)],
	});
	const channel = client.guilds.cache.get("guild")?.channels.cache.get("vc");
	assert.ok(channel?.isVoiceBased());
	const state = { channel, overwrite: has, calls: 0 };
	const route = Routes.channelPermission("vc", "rec");
	client.rest.get = async (path) => {
		assert.equal(path, Routes.channel("vc"));
		return raw(state.overwrite);
	};
	client.rest.put = async (path, options) => {
		assert.equal(path, route);
		const body = options?.body as { type: number } & Record<
			keyof Overwrite,
			PermissionsBitField
		>;
		assert.equal(body.type, OverwriteType.Member);
		state.calls++;
		state.overwrite = {
			allow: body.allow.bitfield,
			deny: body.deny.bitfield,
		};
	};
	client.rest.delete = async (path) => {
		assert.equal(path, route);
		state.calls++;
		state.overwrite = undefined;
	};
	return state;
}

describe("a recorder let into a channel", () => {
	for (const [what, has, during] of [
		["with no overwrite there", undefined, ViewChannel | Connect],
		[
			"with one that keeps it out",
			{ allow: Speak, deny: Connect | Stream },
			Speak | ViewChannel | Connect,
		],
	] as const)
		it(`can join, and then has what it had before: ${what}`, async () => {
			const s = scene({ has });
			const letOut = await letIn(s.channel, "rec");
			assert.equal(s.overwrite?.allow, during);
			assert.equal(s.overwrite.deny, has ? Stream : 0n);
			await letOut();
			assert.deepEqual(s.overwrite, has);
		});

	it("is left alone as an Administrator, or with an overwrite that lets it in", async () => {
		for (const s of [
			scene({ roles: Administrator }),
			scene({ has: { allow: ViewChannel | Connect, deny: 0n } }),
		]) {
			await (await letIn(s.channel, "rec"))();
			assert.equal(s.calls, 0);
		}
	});

	// discord.js drops a deleted overwrite from its cache only on Discord's event.
	it("gets in again before the cache hears that it was let out", async () => {
		const s = scene({});
		const letOut = await letIn(s.channel, "rec");
		await s.channel.fetch();
		await letOut();
		await letIn(s.channel, "rec");
		assert.equal(s.overwrite?.allow, ViewChannel | Connect);
	});

	it("needs nothing undone in a channel that was deleted", async () => {
		const s = scene({});
		const letOut = await letIn(s.channel, "rec");
		s.channel.guild.channels.cache.delete("vc");
		await letOut();
		assert.equal(s.calls, 1);
	});
});
