import {
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	escapeMarkdown,
	MessageFlags,
	SlashCommandBuilder,
	TimestampStyles,
	time,
} from "discord.js";
import { log } from "../log.ts";
import { tempVoice } from "../tempVoice/discord.ts";
import { failureWords } from "../tempVoice/hubs.ts";
import { knockPrefix, suggestionId } from "../tempVoice/names.ts";
import type { RenameRefusal, TempVoice } from "../tempVoice/runtime.ts";
import type { Command } from "./types.ts";
import { voiceRefusal } from "./voiceRefusal.ts";

// The owner of a spawned channel, or a moderator, renames it (GLOSSARY.md,
// Owner), by command or with a name button on its ownership notice.

const nameLimit = 100;

export const emptyName = "`name` must not be empty";
export const longName = "`name` must be at most";
export const notAllowed = "Renaming isn't turned on for this hub";
export const renamedTwice =
	"This channel was renamed twice in the last ten minutes";
export const renameFailed = "Could not rename the channel";
export const renamed = "Renamed to";

type Renamer = Pick<TempVoice, "rename">;

function refusalText(refusal: RenameRefusal) {
	switch (refusal.refused) {
		case "not_allowed":
			return `❌ ${notAllowed}.`;
		case "rate_limited":
			return `❌ ${renamedTwice}. Try again ${time(refusal.until, TimestampStyles.RelativeTime)}.`;
		case "discord":
			return `❌ ${renameFailed}: ${failureWords[refusal.cause]}.`;
		default:
			return voiceRefusal("rename", refusal);
	}
}

const resultText = (result: Awaited<ReturnType<Renamer["rename"]>>) =>
	"renamed" in result
		? `✅ ${renamed} **${escapeMarkdown(result.renamed)}**.`
		: refusalText(result);

export async function runVoiceRename(
	interaction: ChatInputCommandInteraction,
	voice: Renamer,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const typed = interaction.options.getString("name", true).trim();
	const knock = interaction.options.getBoolean("knock-channel") ?? false;
	// The option gives every name one 🚦, so the ones typed go. A keyboard may
	// send U+FE0F after the emoji.
	const name = knock ? typed.replace(/^(?:\s|🚦️?)+/u, "") : typed;
	if (!name) return interaction.editReply(`❌ ${emptyName}.`);
	const prefix = knock ? knockPrefix : "";
	const limit = nameLimit - [...prefix].length;
	if ([...name].length > limit)
		return interaction.editReply(
			`❌ ${longName} ${limit} characters${knock ? " for a knock channel" : ""}.`,
		);
	return interaction.editReply(
		resultText(await voice.rename(interaction.user, prefix + name)),
	);
}

// Answers a press on an ownership notice's name button with a private reply.
export async function renameToSuggestion(
	interaction: ButtonInteraction,
	voice: Renamer,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const [, channelId, name = ""] =
		suggestionId.exec(interaction.customId) ?? [];
	try {
		const result = await voice.rename(interaction.user, name, channelId);
		return interaction.editReply(resultText(result));
	} catch (err) {
		log.error("rename_button_failed", { channel_id: channelId, err });
		return interaction.editReply(`❌ ${renameFailed}. Try again in a moment.`);
	}
}

export default {
	data: new SlashCommandBuilder()
		.setName("voice-rename")
		.setDescription("Rename the voice channel you are in")
		.addStringOption((option) =>
			option
				.setName("name")
				.setDescription("The new channel name")
				.setRequired(true),
		)
		.addBooleanOption((option) =>
			option
				.setName("knock-channel")
				.setDescription("Make this a knock channel: the name starts with 🚦"),
		),
	execute: (interaction) => runVoiceRename(interaction, tempVoice),
} satisfies Command;
