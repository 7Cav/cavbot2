import {
	type ButtonInteraction,
	ChannelType,
	type ChatInputCommandInteraction,
	channelMention,
	MessageFlags,
	SlashCommandBuilder,
	type SlashCommandSubcommandBuilder,
	userMention,
} from "discord.js";
import { log } from "../log.ts";
import { stopId } from "../recording/notice.ts";
import { recordings } from "../recording/recordings.ts";
import type {
	Recordings,
	StartRefusal,
	Stopped,
	StopRefusal,
} from "../recording/runtime.ts";
import type { Command } from "./types.ts";

// /record start, /record stop and the Stop button on a recording notice
// (GLOSSARY.md, Recording).

export const recording = "Recording";
export const noticeNotPosted = "The recording notice couldn't be posted";
export const recordingOff = "Voice recording is off";
export const needRole = "You need a recording role to";
export const noChannel = "Join a voice channel or name one";
export const notVoice = "isn't a voice or stage channel";
export const hidden = "You can't see";
export const isHub = "is a hub";
export const already = "is already being recorded";
export const noRecorder = "No recorder is free";
export const noAccess = "The bot can't let";
export const full = "is full";
export const notStarted = "The recorder couldn't join";
export const stopped = "Stopped recording";
export const noneRunning = "Nothing is being recorded";
export const notRecorded = "isn't being recorded";
export const stillStarting = "is still starting";
export const over = "That recording has already stopped";
export const which = "Name the channel to stop";
export const pressFailed = "Something went wrong";

const channels = (ids: readonly string[]) => ids.map(channelMention).join(", ");

function startRefusal(refusal: StartRefusal) {
	switch (refusal.refused) {
		case "off":
			return `❌ ${recordingOff}.`;
		case "no_role":
			return `❌ ${needRole} start a recording.`;
		case "no_channel":
			return `❌ ${noChannel}.`;
		case "not_voice":
			return `❌ ${channelMention(refusal.channelId)} ${notVoice}.`;
		case "hidden":
			return `❌ ${hidden} ${channelMention(refusal.channelId)}.`;
		case "hub":
			return `❌ ${channelMention(refusal.channelId)} ${isHub}. Record the channel it makes when you join it.`;
		case "already":
			return `❌ ${channelMention(refusal.channelId)} ${already}.`;
		case "no_recorder":
			return `❌ ${noRecorder}. ${
				refusal.channelIds.length
					? `Being recorded now: ${channels(refusal.channelIds)}.`
					: "Try again in a few minutes."
			}`;
		case "no_access":
			return `❌ ${noAccess} ${userMention(refusal.recorderId)} into ${channelMention(refusal.channelId)}.`;
		case "full":
			return `❌ ${channelMention(refusal.channelId)} ${full}.`;
		case "failed":
			return `❌ ${notStarted} ${channelMention(refusal.channelId)}. Try again in a moment.`;
	}
}

function stopText(result: Stopped | StopRefusal) {
	if (!("refused" in result))
		return `✅ ${stopped} ${channelMention(result.channelId)}.`;
	switch (result.refused) {
		case "none_running":
			return `❌ ${noneRunning}.`;
		case "over":
			return `❌ ${over}.`;
		case "no_role":
			return `❌ ${needRole} stop someone else's recording.`;
		case "not_recorded":
			return `❌ ${channelMention(result.channelId)} ${notRecorded}.`;
		case "starting":
			return `❌ The recording of ${channelMention(result.channelId)} ${stillStarting}. Try again in a moment.`;
		case "which":
			return `❌ ${which}: ${channels(result.channelIds)}.`;
	}
}

export async function runRecord(
	interaction: ChatInputCommandInteraction,
	runtime: Pick<Recordings, "start" | "stop">,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const { options, user } = interaction;
	const channelId = options.getChannel("channel")?.id;
	if (options.getSubcommand(true) === "stop")
		return interaction.editReply(
			stopText(await runtime.stop(user.id, channelId)),
		);

	const result = await runtime.start(user.id, channelId);
	if ("refused" in result) return interaction.editReply(startRefusal(result));
	return interaction.editReply(
		[
			`✅ ${recording} ${channelMention(result.channelId)}.`,
			...(result.url
				? [`Once it stops, download it here: <${result.url}>`]
				: []),
			...(result.noticePosted
				? []
				: [`${noticeNotPosted} in the channel's chat.`]),
		].join(" "),
	);
}

// A press on a recording notice's Stop.
export async function pressStop(
	interaction: ButtonInteraction,
	runtime: Pick<Recordings, "press">,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const id = Number(stopId.exec(interaction.customId)?.[1]);
	try {
		return await interaction.editReply(
			stopText(await runtime.press(interaction.user.id, id)),
		);
	} catch (err) {
		log.error("recording_stop_press_failed", { recording_id: id, err });
		return interaction.editReply(`❌ ${pressFailed}. Try again in a moment.`);
	}
}

const withChannel =
	(name: string, what: string, channel: string) =>
	(sub: SlashCommandSubcommandBuilder) =>
		sub
			.setName(name)
			.setDescription(what)
			.addChannelOption((option) =>
				option
					.setName("channel")
					.setDescription(channel)
					.addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice),
			);

export default {
	data: new SlashCommandBuilder()
		.setName("record")
		.setDescription("Record a voice channel")
		.addSubcommand(
			withChannel(
				"start",
				"Start recording a voice channel",
				"The channel to record, or the one you are in",
			),
		)
		.addSubcommand(
			withChannel(
				"stop",
				"Stop a recording",
				"The channel being recorded, or the one you are in",
			),
		),
	execute: (interaction) => runRecord(interaction, recordings),
} satisfies Command;
