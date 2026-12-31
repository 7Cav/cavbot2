import { setTimeout as sleep } from "node:timers/promises";
import {
	GatewayDispatchEvents,
	type GatewayGuildMemberUpdateDispatchData,
	Status,
} from "discord.js";
import { getMilpacByDiscordId } from "../cavApi.ts";
import { client } from "../client.ts";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { log } from "../log.ts";
import { memberList } from "../memberList.ts";
import { createWingedAviators } from "./runtime.ts";

const cached = (id: string) =>
	client.guilds.cache.get(env.guildId)?.members.cache.get(id);

function members() {
	const guildMembers = client.guilds.cache.get(env.guildId)?.members;
	if (!guildMembers) throw new Error("the guild is not available");
	return guildMembers;
}

export const wingedAviators = createWingedAviators(
	db,
	{
		setRole: (user, role, holds, reason) =>
			holds
				? members().addRole({ user, role, reason })
				: members().removeRole({ user, role, reason }),
		members: () => {
			const list = memberList.read();
			return list.status === "complete" && list.connected
				? new Map(list.members.map((m) => [m.id, [...m.roles.cache.keys()]]))
				: undefined;
		},
		roles: (id) => {
			const member = cached(id);
			return member && [...member.roles.cache.keys()];
		},
		milpac: getMilpacByDiscordId,
		sleep: (ms) => sleep(ms),
	},
	env.wingedAviatorRoleIds,
);

// discord.js applies the member updates a resume replays to its cache, but
// emits no guildMemberUpdate for them. The gateway hands each one here before
// discord.js applies it, so the cache still holds the roles before.
export function hearResumedUpdates() {
	client.ws.on(
		GatewayDispatchEvents.GuildMemberUpdate,
		(data: GatewayGuildMemberUpdateDispatchData, shardId: number) => {
			if (client.ws.shards.get(shardId)?.status !== Status.Resuming) return;
			const before = data.guild_id === env.guildId && cached(data.user.id);
			if (!before) return;
			// The cache lists @everyone, whose ID is the guild's, and the packet doesn't.
			wingedAviators
				.memberUpdated(
					data.user.id,
					[...before.roles.cache.keys()],
					[env.guildId, ...data.roles],
				)
				.catch((err: unknown) =>
					log.error("event_failed", { event: "resumed_member_update", err }),
				);
		},
	);
}
