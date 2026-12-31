import { Events } from "discord.js";
import { env } from "../env.ts";
import { wingedAviators } from "../wingedAviators/discord.ts";
import type { Event } from "./types.ts";

export default {
	name: Events.GuildMemberAdd,
	execute: (member) =>
		member.guild.id === env.guildId && wingedAviators.memberJoined(member.id),
} satisfies Event;
