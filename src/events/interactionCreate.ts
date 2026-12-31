import { Events } from "discord.js";
import { dispatch } from "../commands/dispatch.ts";
import { commands } from "../commands/index.ts";
import { turnPage } from "../commands/pagedList.ts";
import { pressStop } from "../commands/record.ts";
import { letInPicked, pressLockNotice } from "../commands/voiceLock.ts";
import { renameToSuggestion } from "../commands/voiceRename.ts";
import { removeId, removeWarning } from "../commands/warn.ts";
import { db } from "../db/index.ts";
import { stopId } from "../recording/notice.ts";
import { recordings } from "../recording/recordings.ts";
import { tempVoice } from "../tempVoice/discord.ts";
import { letInPickId, lockButtonId } from "../tempVoice/locks.ts";
import { suggestionId } from "../tempVoice/names.ts";
import type { Event } from "./types.ts";

const byName = new Map(commands.map((command) => [command.data.name, command]));

export default {
	name: Events.InteractionCreate,
	// The bot's buttons are a warning notice's Remove, an ownership notice's
	// names, a lock notice's controls, a recording notice's Stop and a long
	// list's ◀ ▶. Its one select is the member picker that a lock notice opens.
	execute(interaction) {
		if (
			interaction.isUserSelectMenu() &&
			letInPickId.test(interaction.customId)
		)
			return letInPicked(interaction, tempVoice);
		if (!interaction.isButton()) return dispatch(interaction, byName);
		if (removeId.test(interaction.customId))
			return removeWarning(interaction, db);
		if (suggestionId.test(interaction.customId))
			return renameToSuggestion(interaction, tempVoice);
		if (lockButtonId.test(interaction.customId))
			return pressLockNotice(interaction, tempVoice);
		if (stopId.test(interaction.customId))
			return pressStop(interaction, recordings);
		return turnPage(interaction, db);
	},
} satisfies Event;
