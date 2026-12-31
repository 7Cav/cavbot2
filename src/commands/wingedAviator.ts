import {
	type ChatInputCommandInteraction,
	MessageFlags,
	SlashCommandBuilder,
	type SlashCommandSubcommandBuilder,
} from "discord.js";
import { log } from "../log.ts";
import { wingedAviators } from "../wingedAviators/discord.ts";
import { games, type WingedAviators } from "../wingedAviators/runtime.ts";
import type { Command } from "./types.ts";

export const aviatorsOff = "aren't set up";

export async function runWingedAviator(
	interaction: ChatInputCommandInteraction,
	aviators: WingedAviators,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const sub = interaction.options.getSubcommand(true);
	const user = interaction.options.getUser("member", true);
	const game = interaction.options.getString("role", true);
	const runtime = aviators.game(game);
	if (!runtime) {
		log.warn("winged_aviators_refused", { game });
		return interaction.editReply(
			`❌ Winged aviators for ${game} ${aviatorsOff} on this bot.`,
		);
	}
	// Discord's member picker resolves a member in the server with their roles.
	const member = interaction.options.getMember("member");
	const roles = !member
		? []
		: Array.isArray(member.roles)
			? member.roles
			: [...member.roles.cache.keys()];
	const reason = `/winged-aviator ${sub} by ${interaction.user.username} (${interaction.user.id})`;
	return interaction.editReply(
		await (sub === "remove" ? runtime.remove : runtime.add)(
			user.id,
			roles,
			reason,
		),
	);
}

const options = (sub: SlashCommandSubcommandBuilder) =>
	sub
		.addUserOption((option) =>
			option.setName("member").setDescription("The member").setRequired(true),
		)
		.addStringOption((option) =>
			option
				.setName("role")
				.setDescription("The game whose Winged Aviator role this is")
				.setRequired(true)
				.addChoices(games.map(({ name }) => ({ name, value: name }))),
		);

// No default member permissions: Server Settings open it to the aviation
// staff.
export default {
	data: new SlashCommandBuilder()
		.setName("winged-aviator")
		.setDescription("Give or take a Winged Aviator role")
		.addSubcommand((sub) =>
			options(sub)
				.setName("add")
				.setDescription(
					"Make a member a winged aviator and give them the role",
				),
		)
		.addSubcommand((sub) =>
			options(sub)
				.setName("remove")
				.setDescription(
					"End a member's status as a winged aviator and take the role",
				),
		),
	execute: (interaction) => runWingedAviator(interaction, wingedAviators),
} satisfies Command;
