import type { GuildMember } from "discord.js";
import { client } from "../client.ts";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { memberList } from "../memberList.ts";
import { findRoleIds, type Member } from "./core.ts";
import { createFoxholeRuntime, type FoxholeDiscord } from "./runtime.ts";

// The only Foxhole file that imports discord.js.

const guild = () => client.guilds.cache.get(env.guildId);

export const memberOf = (m: GuildMember): Member => ({
	id: m.id,
	username: m.user.username,
	globalName: m.user.globalName,
	nick: m.nickname,
	roleIds: [...m.roles.cache.keys()],
});

// The member list with each member as core reads them, or its status while
// it is partial.
export function readMembers() {
	const list = memberList.read();
	if (list.status !== "complete") return list;
	return {
		...list,
		members: new Map(list.members.map((m) => [m.id, memberOf(m)])),
	};
}

// The Foxhole roles' IDs from discord.js's role cache, which the Guilds
// intent keeps current.
export const roleIds = () => findRoleIds(guild()?.roles.cache.values() ?? []);

function members() {
	const guildMembers = guild()?.members;
	if (!guildMembers) throw new Error("the guild is not available");
	return guildMembers;
}

export const discord: FoxholeDiscord = {
	roles: {
		add: (user, role, reason) => members().addRole({ user, role, reason }),
		remove: (user, role, reason) =>
			members().removeRole({ user, role, reason }),
	},
	members: () => {
		const list = readMembers();
		return list.status === "complete" ? list.members : undefined;
	},
	roleIds,
};

// The one Foxhole runtime the page and the /foxhole commands share.
export const foxhole = createFoxholeRuntime(db, discord);
