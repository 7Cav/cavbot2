import { setTimeout as sleep } from "node:timers/promises";
import {
	GatewayDispatchEvents,
	type GatewayGuildMemberAddDispatchData,
	type GatewayGuildMemberRemoveDispatchData,
	type GatewayMessageCreateDispatchData,
	type GatewayVoiceStateUpdateDispatchData,
	makeURLSearchParams,
	type RESTGetAPIChannelMessagesResult,
	type RESTGetAPIGuildThreadsResult,
	Routes,
} from "discord.js";
import { client } from "../client.ts";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { memberList } from "../memberList.ts";
import { createMetrics, type HistoryThread, historyPage } from "./collector.ts";
import { sections } from "./core.ts";

const page = (before?: string) => ({
	query: makeURLSearchParams({ limit: historyPage, before }),
});

const readGuild = () => {
	const guild = client.guilds.cache.get(env.guildId);
	return guild?.available ? guild : undefined;
};

// The Metrics page's sections, or undefined while the guild is unavailable.
export const readSections = () => {
	const guild = readGuild();
	return guild && sections(guild);
};

// The member list as the Joiners page reads it, bots left out, or its status
// while it is partial.
export function readJoinerMembers() {
	const list = memberList.read();
	if (list.status !== "complete") return list;
	return {
		...list,
		members: list.members
			.filter((m) => !m.user.bot)
			.map((m) => ({
				id: m.id,
				displayName: m.displayName,
				username: m.user.username,
				joinedAt: m.joinedTimestamp,
				roleIds: [...m.roles.cache.keys()],
			})),
	};
}

// The REST reads skip discord.js's managers, which would cache every message
// and thread of the history.
export const metrics = createMetrics(db, {
	guild: readGuild,
	messages: async (channelId, before) =>
		(await client.rest.get(
			Routes.channelMessages(channelId),
			page(before),
		)) as RESTGetAPIChannelMessagesResult,
	activeThreads: async () => {
		const list = (await client.rest.get(
			Routes.guildActiveThreads(env.guildId),
		)) as RESTGetAPIGuildThreadsResult;
		return list.threads as HistoryThread[];
	},
	archivedThreads: async (channelId, archive, before) =>
		(await client.rest.get(
			Routes.channelThreads(channelId, archive),
			page(before),
		)) as { threads: HistoryThread[]; has_more: boolean },
	sleep: (ms) => sleep(ms),
});

// The gateway's own packets, since discord.js drops the joins and leaves a
// resume replays, and the leave of a member it had not cached.
export function hearMetrics() {
	client.ws.on(
		GatewayDispatchEvents.GuildMemberAdd,
		(data: GatewayGuildMemberAddDispatchData) => {
			if (data.guild_id !== env.guildId) return;
			const at = data.joined_at ? new Date(data.joined_at) : new Date();
			void metrics.memberMoved(data.user, "join", at);
		},
	);
	client.ws.on(
		GatewayDispatchEvents.GuildMemberRemove,
		(data: GatewayGuildMemberRemoveDispatchData) => {
			if (data.guild_id !== env.guildId) return;
			void metrics.memberMoved(data.user, "leave", new Date());
		},
	);

	// discord.js writes the member in a voice or message packet to its cache.
	// For a cached member, that would swallow a later guildMemberUpdate, which the
	// winged aviators follow. After a GUILD_MEMBER_REMOVE, the voice leave, which
	// names no channel, would bring the member back. So only a join to voice adds
	// a member: it can come before the member list, and the temporary voice
	// channels read the member's roles.
	client.ws.on(
		GatewayDispatchEvents.VoiceStateUpdate,
		(data: GatewayVoiceStateUpdateDispatchData) => {
			if (data.guild_id === env.guildId) void metrics.voiceChanged(data);
			const cached = client.guilds.cache
				.get(data.guild_id ?? "")
				?.members.cache.has(data.user_id);
			if (cached || !data.channel_id) delete data.member;
		},
	);
	client.ws.on(
		GatewayDispatchEvents.MessageCreate,
		(data: GatewayMessageCreateDispatchData) => {
			if (data.guild_id === env.guildId) void metrics.messageCreated(data);
			delete data.member;
			for (const user of data.mentions) delete user.member;
		},
	);
}
