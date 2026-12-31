import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { Command } from "./types.ts";

export default {
	data: new SlashCommandBuilder()
		.setName("ping")
		.setDescription("Check that the bot is up"),

	async execute(interaction) {
		await interaction.reply({
			content: "✅ Pong",
			flags: MessageFlags.Ephemeral,
		});
	},
} satisfies Command;
