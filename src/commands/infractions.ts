import {
	type ChatInputCommandInteraction,
	MessageFlags,
	messageLink,
	SlashCommandBuilder,
	TimestampStyles,
	time,
	userMention,
} from "discord.js";
import { desc, eq } from "drizzle-orm";
import { type Database, db } from "../db/index.ts";
import { warnings } from "../db/schema.ts";
import type { Command } from "./types.ts";

type Warning = typeof warnings.$inferSelect;

const messageLimit = 2000;

export const noWarnings = "has no warnings.";
export const olderWarnings = "older warning";

const count = (n: number, noun: string) =>
	n === 1 ? `1 ${noun}` : `${n} ${noun}s`;
const rest = (n: number) => `…and ${count(n, olderWarnings)}.`;

function line(guildId: string, warning: Warning) {
	const text = `\`${warning.id}\` ${time(warning.createdAt, TimestampStyles.ShortDate)} by ${userMention(warning.moderatorId)}: ${warning.reason}`;
	return warning.messageId
		? `${text} · ${messageLink(warning.channelId, warning.messageId, guildId)}`
		: text;
}

// The member's warnings, newest first, as many as fit in one message, then
// a count of the rest.
export function infractionsReply(
	guildId: string,
	memberId: string,
	list: readonly Warning[],
) {
	if (list.length === 0) return `✅ ${userMention(memberId)} ${noWarnings}`;
	let reply = `⚠️ ${count(list.length, "warning")} for ${userMention(memberId)}, newest first:`;
	for (const [i, warning] of list.entries()) {
		const next = `${reply}\n${line(guildId, warning)}`;
		const left = list.length - i - 1;
		const total = left > 0 ? `${next}\n${rest(left)}` : next;
		if (total.length > messageLimit) return `${reply}\n${rest(left + 1)}`;
		reply = next;
	}
	return reply;
}

export async function runInfractions(
	interaction: ChatInputCommandInteraction,
	database: Database,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const memberId = interaction.options.getUser("member", true).id;
	const list = await database
		.select()
		.from(warnings)
		.where(eq(warnings.memberId, memberId))
		.orderBy(desc(warnings.createdAt), desc(warnings.id));
	return interaction.editReply(
		infractionsReply(interaction.guildId ?? "", memberId, list),
	);
}

export default {
	data: new SlashCommandBuilder()
		.setName("infractions")
		.setDescription("List a member's warnings")
		.addUserOption((option) =>
			option.setName("member").setDescription("The member").setRequired(true),
		),
	execute: (interaction) => runInfractions(interaction, db),
} satisfies Command;
