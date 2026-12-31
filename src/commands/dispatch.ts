import {
	type ChatInputCommandInteraction,
	DiscordAPIError,
	type Interaction,
	MessageFlags,
	RESTJSONErrorCodes,
} from "discord.js";
import { log } from "../log.ts";
import type { Command } from "./types.ts";

export const errorReply = "❌ Something went wrong running this command.";

// Runs the slash command an interaction names. Every command gets its log
// lines and its error reply here, so a command file holds only its own work.
export async function dispatch(
	interaction: Interaction,
	registry: ReadonlyMap<string, Command>,
) {
	if (!interaction.isChatInputCommand()) return;
	const command = registry.get(interaction.commandName);
	if (!command) {
		// Discord still lists a command the bot no longer has, until the next sync.
		log.warn("command_unknown", { command: interaction.commandName });
		return;
	}

	const who = {
		command: interaction.commandName,
		discord_id: interaction.user.id,
		username: interaction.user.username,
	};
	log.info("command_started", who);
	const started = performance.now();
	const failure = await Promise.try(() => command.execute(interaction)).then(
		() => undefined,
		(err: unknown) => ({ err }),
	);
	// The metrics contract (ADR 0011): one line per run with these four keys.
	// latency_ms is the command's own time, so it is read before the error reply.
	log.info("command_invoked", {
		command: who.command,
		latency_ms: Math.trunc(performance.now() - started),
		discord_id: who.discord_id,
		username: who.username,
	});
	if (failure) {
		log.error("command_failed", { ...who, err: failure.err });
		await replyError(interaction);
	}
}

async function replyError(interaction: ChatInputCommandInteraction) {
	const privately = {
		content: errorReply,
		flags: MessageFlags.Ephemeral,
	} as const;
	try {
		if (!interaction.deferred && !interaction.replied)
			await interaction.reply(privately);
		else if (interaction.replied) await interaction.followUp(privately);
		else {
			// A deferred reply's first message fills its placeholder and keeps the
			// visibility the defer chose, whatever flags it carries.
			await interaction.editReply(errorReply).catch((err: unknown) => {
				// Someone deleted the placeholder while the command ran.
				if (
					err instanceof DiscordAPIError &&
					err.code === RESTJSONErrorCodes.UnknownMessage
				)
					return interaction.followUp(privately);
				throw err;
			});
		}
	} catch (err) {
		log.error("error_reply_failed", { command: interaction.commandName, err });
	}
}
