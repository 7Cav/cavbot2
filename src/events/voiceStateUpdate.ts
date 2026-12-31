import { Events } from "discord.js";
import { env } from "../env.ts";
import { recordings } from "../recording/recordings.ts";
import { tempVoice } from "../tempVoice/discord.ts";
import type { Event } from "./types.ts";

export default {
	name: Events.VoiceStateUpdate,
	execute: (before, after) =>
		after.guild.id === env.guildId &&
		Promise.all([
			tempVoice.voiceChanged(after.id, before.channelId, after.channelId),
			// A moderator's move or disconnect of a recorder is no one's leave.
			before.channelId &&
				before.channelId !== after.channelId &&
				!after.member?.user.bot &&
				recordings.left(before.channelId),
		]),
} satisfies Event;
