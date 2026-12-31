import { Events } from "discord.js";
import { memberList } from "../memberList.ts";
import type { Event } from "./types.ts";

export default {
	name: Events.GuildMembersChunk,
	execute: (_members, guild, chunk) => memberList.chunkArrived(guild, chunk),
} satisfies Event;
