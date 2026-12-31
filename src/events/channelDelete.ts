import { Events } from "discord.js";
import { tempVoice } from "../tempVoice/discord.ts";
import type { Event } from "./types.ts";

export default {
	name: Events.ChannelDelete,
	execute: (channel) => tempVoice.channelDeleted(channel.id),
} satisfies Event;
