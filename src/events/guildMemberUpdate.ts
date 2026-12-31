import { Events } from "discord.js";
import { env } from "../env.ts";
import { wingedAviators } from "../wingedAviators/discord.ts";
import type { Event } from "./types.ts";

// With no partials, discord.js fires this only for a member it had cached,
// so the roles before are known. It drops the updates a resume replays,
// which hearResumedUpdates hears instead.
export default {
	name: Events.GuildMemberUpdate,
	execute: (before, after) =>
		after.guild.id === env.guildId &&
		wingedAviators.memberUpdated(
			after.id,
			[...before.roles.cache.keys()],
			[...after.roles.cache.keys()],
		),
} satisfies Event;
