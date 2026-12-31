import {
	ChannelType,
	type Guild,
	type MessageCreateOptions,
	OverwriteType,
	PermissionFlagsBits,
	Routes,
	Status,
} from "discord.js";
import { getMilpacByDiscordId } from "../cavApi.ts";
import { client } from "../client.ts";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { recorders } from "../recording/discord.ts";
import { createHubs, type HubChannel } from "./hubs.ts";
import { lockNoticeRow } from "./locks.ts";
import { suggestionRow } from "./names.ts";
import { createTempVoice } from "./runtime.ts";

const available = () => {
	const guild = client.guilds.cache.get(env.guildId);
	return guild?.available ? guild : undefined;
};

function required(): Guild {
	const guild = available();
	if (!guild) throw new Error("the guild is not available");
	return guild;
}

function voiceChannel(guild: Guild, channelId: string) {
	const channel = guild.channels.cache.get(channelId);
	if (!channel?.isVoiceBased())
		throw new Error(`channel ${channelId} is not a voice channel`);
	return channel;
}

// Posts in a channel's text chat. The client pings nobody unless the message
// allows a mention.
const post = async (channelId: string, message: MessageCreateOptions) =>
	voiceChannel(required(), channelId).send(message);

export const tempVoice = createTempVoice(
	db,
	{
		guild: available,
		isRecorder: recorders.has,
		create: async ({ parentId, permissionsFrom, ...channel }) => {
			const guild = required();
			const created = await guild.channels.create({
				...channel,
				type: ChannelType.GuildVoice,
				parent: parentId,
				permissionOverwrites: permissionsFrom
					? voiceChannel(guild, permissionsFrom).permissionOverwrites.cache
					: undefined,
			});
			return created.id;
		},
		move: (memberId, channelId) =>
			client.rest.patch(Routes.guildMember(env.guildId, memberId), {
				body: { channel_id: channelId },
			}),
		rename: async (channelId, name, reason) =>
			required().channels.edit(channelId, { name, reason }),
		delete: (channelId, reason) =>
			required().channels.delete(channelId, reason),
		setOverwrites: async (channelId, overwrites, reason) =>
			required().channels.edit(channelId, {
				permissionOverwrites: overwrites,
				reason,
			}),
		admit: async (channelId, memberId, reason) =>
			voiceChannel(required(), channelId).permissionOverwrites.edit(
				memberId,
				{ Connect: true },
				{ type: OverwriteType.Member, reason },
			),
		sees: (channelId, memberId) =>
			available()
				?.channels.cache.get(channelId)
				?.permissionsFor(memberId)
				?.has(PermissionFlagsBits.ViewChannel) ?? false,
		tell: (channelId, memberIds, content) =>
			post(channelId, { content, allowedMentions: { users: memberIds } }),
		announce: (channelId, content, suggestions) =>
			post(channelId, {
				content,
				components: suggestions.length
					? [suggestionRow(channelId, suggestions)]
					: [],
			}),
		postLockNotice: async (channelId, content) => {
			const { id } = await post(channelId, {
				content,
				components: [lockNoticeRow(channelId)],
			});
			return id;
		},
		closeLockNotice: async (channelId, messageId, content) =>
			voiceChannel(required(), channelId).messages.edit(messageId, {
				content,
				components: [],
			}),
	},
	async (memberId) => {
		const milpac = await getMilpacByDiscordId(memberId);
		return typeof milpac === "string"
			? []
			: [milpac.primary, ...milpac.secondaries].map((p) => p.positionTitle);
	},
);

const typeOf = (type: ChannelType): HubChannel["type"] =>
	type === ChannelType.GuildVoice
		? "voice"
		: type === ChannelType.GuildCategory
			? "category"
			: "other";

export const hubs = createHubs(
	db,
	{
		guild() {
			const guild = available();
			return (
				guild && {
					connected: guild.shard.status === Status.Ready,
					maxBitrate: guild.maximumBitrate,
					channels: guild.channels.cache.mapValues((channel) => ({
						name: channel.name,
						type: typeOf(channel.type),
						parentId: channel.parentId,
					})),
				}
			);
		},
		create: async ({ parentId, ...channel }) => {
			const created = await required().channels.create({
				...channel,
				type: ChannelType.GuildVoice,
				parent: parentId,
			});
			return created.id;
		},
		rename: async (channelId, name, reason) =>
			required().channels.edit(channelId, { name, reason }),
		delete: async (channelId, reason) =>
			required().channels.delete(channelId, reason),
	},
	tempVoice,
);
