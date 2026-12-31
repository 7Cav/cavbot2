import {
	type ChatInputCommandInteraction,
	MessageFlags,
	SlashCommandBuilder,
	type SlashCommandSubcommandBuilder,
	userMention,
} from "discord.js";
import { env } from "../env.ts";
import {
	type FoxholeRole,
	foxholeRoles,
	type PurgeScope,
	roleNames,
} from "../foxhole/core.ts";
import { foxhole } from "../foxhole/discord.ts";
import type { FoxholeRuntime, Running } from "../foxhole/runtime.ts";
import type { Command } from "./types.ts";

// /foxhole add and remove change one member's Foxhole roles. The bulk
// commands moved to the Foxhole page and only say where.

export const added = "Added";
export const removed = "Removed";
export const notInServer = "is not in this server";
export const actionRunning = "A Foxhole action is running";
export const roleMissing = "The server has no single role named";
export const notChanged = "Couldn't change";
export const moved = "This moved to the Foxhole page";

const names = (roles: readonly FoxholeRole[]) =>
	roles.map((r) => roleNames[r]).join(" and ");

const runningReply = (running: Running) =>
	`❌ ${actionRunning}: ${running.name}, started by ${running.startedBy}, ${running.done} of ${running.total} done. Nothing changed. Try again when it ends.`;

export function movedReply() {
	const url = env.panel && `${env.panel.baseUrl}/foxhole`;
	return `❌ ${moved}${url ? `: <${url}>` : "."} Nothing changed.`;
}

export async function runFoxhole(
	interaction: ChatInputCommandInteraction,
	runtime: FoxholeRuntime,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const sub = interaction.options.getSubcommand(true);
	if (sub !== "add" && sub !== "remove")
		return interaction.editReply(movedReply());

	const user = interaction.options.getUser("member", true);
	const scope = interaction.options.getString("role", true);
	const who = userMention(user.id);
	if (!interaction.options.getMember("member"))
		return interaction.editReply(`❌ ${who} ${notInServer}. Nothing changed.`);

	const roles = foxholeRoles.filter((r) => scope === "both" || scope === r);
	const result = await runtime.command({
		kind: sub === "add" ? "add" : "removal",
		memberId: user.id,
		roles,
		by: { id: interaction.user.id, username: interaction.user.username },
	});
	if ("refused" in result)
		return interaction.editReply(
			result.refused === "running"
				? runningReply(result.running)
				: `❌ ${result.roles.map((r) => `${roleMissing} ${roleNames[r]}.`).join(" ")} Nothing changed.`,
		);

	const { changed, failed } = result;
	const done = sub === "add" ? added : removed;
	const toFrom = sub === "add" ? "to" : "from";
	if (!failed)
		return interaction.editReply(
			`✅ ${done} ${names(changed)} ${toFrom} ${who}.`,
		);
	const partly = changed.length
		? ` ${done} ${names(changed)} ${toFrom} them first.`
		: " Nothing changed.";
	return interaction.editReply(
		"skip" in failed
			? `❌ ${who} ${notInServer}.${partly}`
			: `❌ ${notChanged} ${roleNames[failed.role]} for ${who}: ${failed.failure}.${partly}`,
	);
}

const roleChoices = [
	{ name: "internal", value: "internal" },
	{ name: "external", value: "external" },
	{ name: "both", value: "both" },
] as const satisfies { name: string; value: PurgeScope }[];

const memberAndRole = (sub: SlashCommandSubcommandBuilder) =>
	sub
		.addUserOption((o) =>
			o.setName("member").setDescription("The member").setRequired(true),
		)
		.addStringOption((o) =>
			o
				.setName("role")
				.setDescription("Internal, External or both")
				.setChoices(...roleChoices)
				.setRequired(true),
		);

// No default member permissions: Server Settings decide who may run it.
export default {
	data: new SlashCommandBuilder()
		.setName("foxhole")
		.setDescription("Add or remove the Foxhole roles")
		.addSubcommand((sub) =>
			memberAndRole(
				sub.setName("add").setDescription("Give a member Foxhole roles"),
			),
		)
		.addSubcommand((sub) =>
			memberAndRole(
				sub
					.setName("remove")
					.setDescription("Take Foxhole roles from a member"),
			),
		)
		.addSubcommand((sub) =>
			sub.setName("bulkadd").setDescription("Moved to the Foxhole page"),
		)
		.addSubcommand((sub) =>
			sub.setName("purge").setDescription("Moved to the Foxhole page"),
		),
	execute: (interaction) => runFoxhole(interaction, foxhole),
} satisfies Command;

// The roster add moved to the Foxhole page too.
export const bulkaddInternal = {
	data: new SlashCommandBuilder()
		.setName("foxhole-bulkadd-internal")
		.setDescription("Moved to the Foxhole page"),
	execute: (interaction) =>
		interaction.reply({ content: movedReply(), flags: MessageFlags.Ephemeral }),
} satisfies Command;
