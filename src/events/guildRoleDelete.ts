import { Events } from "discord.js";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { log } from "../log.ts";
import { readRankLadder } from "../rankLadder.ts";
import type { Event } from "./types.ts";

// A deleted rank role stops every holder of its rank counting as a Cav
// member, and a deleted Discharged role makes every discharged trooper count
// again. Each stays stored until a panel admin saves another, so on-call
// hears of it now. The two msgs are two Sentry issues.
export default {
	name: Events.GuildRoleDelete,
	async execute(role) {
		if (role.guild.id !== env.guildId) return;
		const { ladder } = await readRankLadder(db);
		const rank = ladder.rankOf(role.id);
		if (rank) log.error("rank_role_deleted", { rank, role_id: role.id });
		if (ladder.roles.discharged === role.id)
			log.error("discharged_role_deleted", { role_id: role.id });
	},
} satisfies Event;
