import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	channelMention,
	userMention,
} from "discord.js";
import type { EndReason } from "./recorder.ts";

// The recording notice (GLOSSARY.md) and its Stop button.

// How a recording ended, as its row keeps it.
export type Ended =
	| EndReason
	| "member"
	| "empty"
	| "time_limit"
	| "disk_full"
	| "restart";

export const endedWords: Record<Ended, string> = {
	member: "a member stopped it",
	empty: "everyone left",
	time_limit: "6 hours is the limit",
	disk_full: "the disk is almost full",
	restart: "the bot restarted",
	moved: "a moderator moved the recorder",
	// Discord tells the recorder the same of both.
	disconnected: "a moderator disconnected the recorder or deleted the channel",
	connection_lost: "the connection to the voice server was lost",
	server_not_found: "the voice server could not be found",
	encryption_failed: "the call's encryption kept failing",
	no_audio: "nothing was heard in the first minute",
	write_failed: "the audio could not be saved",
};

export const reconnecting = "Connection lost, reconnecting";
export const reconnected = "Reconnected";
export const deafened = "Server-deafened, so nothing is recorded";
export const undeafened = "Undeafened";
export const nothingHeard = "Nothing heard for 5 minutes";
export const stopped = "Stopped";

const titles = {
	recording: "🔴 Recording",
	reconnecting: "⚠️ Reconnecting to",
	deafened: "⚠️ Server-deafened in",
	stopped: "⏹️ Recorded",
};

// Names its recording, so a press on an old notice never stops a newer one.
export const stopId = /^record::stop::(\d+)$/;

export const stopRow = (id: number) =>
	new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setCustomId(`record::stop::${id}`)
			.setLabel("Stop")
			.setStyle(ButtonStyle.Danger),
	);

// The time into a recording, as 1:05:09.
export function timemark(ms: number) {
	const seconds = Math.floor(ms / 1000);
	const two = (n: number) => String(n % 60).padStart(2, "0");
	return `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60))}:${two(seconds)}`;
}

// As Craig's panel, the notice shows the last ten.
const shownActivity = 10;

export const noticeText = (recording: {
	state: keyof typeof titles;
	channelId: string;
	starterId: string;
	activity: readonly string[];
}) =>
	[
		`**${titles[recording.state]}** ${channelMention(recording.channelId)}`,
		`Started by ${userMention(recording.starterId)}, who can download it, as can panel admins. It is deleted 30 days after it stops.`,
		...recording.activity.slice(-shownActivity),
	].join("\n");
