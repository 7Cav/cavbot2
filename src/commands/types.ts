import type {
	ChatInputCommandInteraction,
	SlashCommandBuilder,
} from "discord.js";

export type Command = {
	// Any SlashCommandBuilder chain, whatever options it adds.
	data: Pick<SlashCommandBuilder, "name" | "toJSON">;
	execute(interaction: ChatInputCommandInteraction): Promise<unknown>;
};
