import { channelMention, userMention } from "discord.js";
import type { VoiceRefusal } from "../tempVoice/runtime.ts";

// The refusals that /voice-rename, /voice-lock and /voice-unlock share.

export const noVoice = "Join the voice channel you want to";
export const notSpawned = "Only channels created by joining a hub can be";
export const askOwner = "Only the owner can";
export const ownerless = "This channel has no owner";
export const channelGone = "This channel no longer exists";

const done = { rename: "renamed", lock: "locked", unlock: "unlocked" };

export function voiceRefusal(action: keyof typeof done, refusal: VoiceRefusal) {
	switch (refusal.refused) {
		case "no_voice":
			return `❌ ${noVoice} ${action}, then run /voice-${action} again.`;
		case "not_spawned":
			return `❌ ${notSpawned} ${done[action]}. ${channelMention(refusal.channelId)} is not one.`;
		case "not_owner":
			return refusal.ownerId
				? `❌ ${askOwner} ${action} this channel. Ask ${userMention(refusal.ownerId)}.`
				: `❌ ${ownerless}, so it cannot be ${done[action]}.`;
		case "gone":
			return `❌ ${channelGone}.`;
	}
}
