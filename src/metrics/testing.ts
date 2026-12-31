import { ChannelType } from "discord.js";
import type { MetricsGuild } from "./core.ts";

export const channel = (
	id: string,
	type: ChannelType,
	parentId: string | null = null,
	name = id,
) => ({ id, name, type, parentId });

const byId = <T extends { id: string }>(items: T[]) =>
	new Map(items.map((item) => [item.id, item]));

// A guild as discord.js caches it. voice is who is in which channel.
export function fakeGuild(
	fields: {
		channels?: ReturnType<typeof channel>[];
		roles?: { id: string; name: string }[];
		members?: { id: string; bot?: boolean; roles?: string[] }[];
		voice?: { id: string; channelId: string; selfDeaf?: boolean }[];
	} = {},
): MetricsGuild {
	return {
		afkChannelId: "afk",
		channels: { cache: byId(fields.channels ?? guildChannels) },
		roles: {
			cache: byId(
				fields.roles ?? [
					{ id: "role-a", name: "A/1-7" },
					{ id: "role-member", name: "Member" },
				],
			),
		},
		members: {
			cache: new Map(
				fields.members?.map(({ id, bot = false, roles = [] }) => [
					id,
					{
						user: { bot },
						roles: { cache: new Map(roles.map((role) => [role, role])) },
					},
				]),
			),
		},
		voiceStates: {
			cache: byId((fields.voice ?? []).map((v) => ({ selfDeaf: false, ...v }))),
		},
	};
}

// A company category, whose voice counts by the A/1-7 role, and an
// Operations category, whose voice counts by its channels.
export const guildChannels = [
	channel("cat-a", ChannelType.GuildCategory, null, "▬ A/1-7 ▬"),
	channel("cat-ops", ChannelType.GuildCategory, null, "Operations"),
	channel("general", ChannelType.GuildText, "cat-a"),
	channel("thread", ChannelType.PublicThread, "general"),
	channel("vc-a", ChannelType.GuildVoice, "cat-a"),
	channel("vc-ops", ChannelType.GuildVoice, "cat-ops"),
	channel("afk", ChannelType.GuildVoice, "cat-ops"),
	channel("loose", ChannelType.GuildText),
];
