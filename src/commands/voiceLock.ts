import {
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	channelMention,
	type MessageComponentInteraction,
	MessageFlags,
	SlashCommandBuilder,
	type UserSelectMenuInteraction,
	userMention,
} from "discord.js";
import { log } from "../log.ts";
import { tempVoice } from "../tempVoice/discord.ts";
import { failureWords } from "../tempVoice/hubs.ts";
import {
	letInPicker,
	letInPickId,
	lockButtonId,
	maxPicks,
} from "../tempVoice/locks.ts";
import {
	type LetIn,
	type LockRefusal,
	mentions,
	type TempVoice,
} from "../tempVoice/runtime.ts";
import type { Command } from "./types.ts";
import { voiceRefusal } from "./voiceRefusal.ts";

// Locking a spawned channel (GLOSSARY.md, Lock): /voice-lock, /voice-unlock,
// and the controls on the lock notice.

export const locked = "Locked";
export const unlocked = "Unlocked";
export const noticeNotPosted = "The lock notice couldn't be posted";
export const lockingOff = "Locking isn't turned on for this hub";
export const alreadyLocked = "Already locked";
export const notLocked = "This channel isn't locked";
export const noSource = "Its hub was removed or is broken";
export const rateLimited = "Discord is rate limiting changes to it";
export const notLocker = "Only whoever locked this channel or a moderator can";
export const pickerOpen = `Pick up to ${maxPicks} members`;
export const letIn = "Let in";
export const skipped = "Skipped";
export const notLetIn = "Couldn't let in";
export const notTold = "The ping couldn't be posted";
export const pressFailed = "Something went wrong";

const skipWords: Record<LetIn["skipped"][number]["why"], string> = {
	bot: "a bot",
	guest: "already a guest",
	cannot_see: "can't see this channel",
};

type Locker = Pick<TempVoice, "lock" | "unlock" | "letInRefusal" | "letIn">;

function refusalText(
	action: "lock" | "unlock",
	refusal: LockRefusal,
	control = "use this button",
) {
	const failed = `❌ Couldn't ${action} the channel`;
	switch (refusal.refused) {
		case "not_allowed":
			return `❌ ${lockingOff}.`;
		case "already_locked":
			return `❌ ${alreadyLocked}.`;
		case "not_locked":
			return `❌ ${notLocked}.`;
		case "no_source":
			return `${failed}. ${noSource}, so the bot can't restore its permissions.`;
		case "not_locker":
			return `❌ ${notLocker} ${control}.`;
		case "rate_limited":
			return `${failed}: ${rateLimited}. Try again in a few minutes.`;
		case "discord":
			return `${failed}: ${failureWords[refusal.cause]}.`;
		default:
			return voiceRefusal(action, refusal);
	}
}

const letInRefusalText = (refusal: LockRefusal) =>
	refusalText("unlock", refusal, "let someone in");

export async function runVoiceLock(
	interaction: ChatInputCommandInteraction,
	voice: Locker,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const result = await voice.lock(interaction.user);
	if ("refused" in result)
		return interaction.editReply(refusalText("lock", result));
	return interaction.editReply(
		`🔒 ${locked}. The people inside can leave and come back.${
			result.noticePosted ? "" : ` ${noticeNotPosted} in the channel's chat.`
		}`,
	);
}

const unlockText = (refusal: LockRefusal | undefined) =>
	refusal ? refusalText("unlock", refusal) : `🔓 ${unlocked}.`;

export async function runVoiceUnlock(
	interaction: ChatInputCommandInteraction,
	voice: Locker,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	return interaction.editReply(
		unlockText(await voice.unlock(interaction.user)),
	);
}

// Who got in, who was skipped and why, and who did not get in.
function letInText({ letIn: guests, skipped: left, failed, told }: LetIn) {
	const lines = left.map(
		({ id, why }) => `➖ ${skipped} ${userMention(id)}: ${skipWords[why]}.`,
	);
	if (guests.length) lines.unshift(`✅ ${letIn} ${mentions(guests)}.`);
	if (failed.length)
		lines.push(`❌ ${notLetIn} ${mentions(failed)}. Try again in a moment.`);
	if (!told)
		lines.push(
			`${notTold} in the channel's chat, so let them know they can join.`,
		);
	return lines.join("\n");
}

// Answers a press with a private reply, so the notice stays as it is.
async function answer(
	interaction: MessageComponentInteraction,
	reply: () => Promise<Parameters<typeof interaction.editReply>[0]>,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	try {
		return await interaction.editReply(await reply());
	} catch (err) {
		log.error("lock_notice_press_failed", {
			custom_id: interaction.customId,
			err,
		});
		return interaction.editReply(`❌ ${pressFailed}. Try again in a moment.`);
	}
}

// A press on a lock notice's Unlock or Let someone in.
export function pressLockNotice(interaction: ButtonInteraction, voice: Locker) {
	const [, control, channelId = ""] =
		lockButtonId.exec(interaction.customId) ?? [];
	return answer(interaction, async () => {
		if (control === "unlock")
			return unlockText(await voice.unlock(interaction.user, channelId));
		const refusal = await voice.letInRefusal(channelId, interaction.user);
		if (refusal) return letInRefusalText(refusal);
		return {
			content: `${pickerOpen} to let into ${channelMention(channelId)}.`,
			components: [letInPicker(channelId)],
		};
	});
}

// The members picked in Let someone in.
export function letInPicked(
	interaction: UserSelectMenuInteraction,
	voice: Locker,
) {
	const [, channelId = ""] = letInPickId.exec(interaction.customId) ?? [];
	return answer(interaction, async () => {
		const result = await voice.letIn(
			channelId,
			interaction.user,
			interaction.values.map((id) => ({
				id,
				bot: interaction.users.get(id)?.bot ?? false,
			})),
		);
		return "refused" in result ? letInRefusalText(result) : letInText(result);
	});
}

export const voiceLock = {
	data: new SlashCommandBuilder()
		.setName("voice-lock")
		.setDescription(
			"Lock the voice channel you are in to the people inside it",
		),
	execute: (interaction) => runVoiceLock(interaction, tempVoice),
} satisfies Command;

export const voiceUnlock = {
	data: new SlashCommandBuilder()
		.setName("voice-unlock")
		.setDescription("Unlock the voice channel you are in"),
	execute: (interaction) => runVoiceUnlock(interaction, tempVoice),
} satisfies Command;
