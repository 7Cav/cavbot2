import {
	ActionRowBuilder,
	type APIInteractionDataResolvedGuildMember,
	type APIInteractionGuildMember,
	ButtonBuilder,
	type ButtonInteraction,
	ButtonStyle,
	type ChatInputCommandInteraction,
	DiscordAPIError,
	EmbedBuilder,
	type GuildMember,
	MessageFlags,
	PermissionFlagsBits,
	RESTJSONErrorCodes,
	SlashCommandBuilder,
	type User,
	userMention,
} from "discord.js";
import { eq } from "drizzle-orm";
import { type Database, db } from "../db/index.ts";
import { warnings } from "../db/schema.ts";
import { log } from "../log.ts";
import { immuneRoles, readRoleSet } from "../roleSet.ts";
import { mayUseCommand } from "./commandPermissions.ts";
import type { Command } from "./types.ts";

// /warn replaces MEE6's (GLOSSARY.md, Warning). The public notice names
// neither the moderator nor whoever removes the warning.

export const warnName = "warn";
// Short enough that an /infractions reply of 2000 characters holds several.
export const reasonLimit = 200;

const noticeColor = 0xf0b232;
const removedColor = 0x4e5058;

export const botRefused = "Bots can't be warned.";
export const adminRefused = "is a server admin";
export const immuneRefused = "holds a role that is immune to warnings";
export const cantPost = "The bot can't post in this channel";
export const notPosted = "Couldn't post the warning notice";
export const orphaned = "The warning may still show in /infractions.";
export const warned = "Warned";
export const notPermitted = `Only members who can use /${warnName} can remove a warning.`;
export const permissionsUnread = `Couldn't read who may use /${warnName}`;
export const notRemoved = "Couldn't remove the warning";
export const alreadyRemoved = "That warning was already removed.";
export const removed = "Removed the warning for";
export const noticeStale = "The notice didn't update.";
export const removedFooter = "Warning removed";

// The Remove button names its warning. The ID is the Go bot's, so its notices
// work for the warnings that the cutover copied.
export const removeId = /^warn::remove::(\d+)$/;

type AnyMember =
	| GuildMember
	| APIInteractionGuildMember
	| APIInteractionDataResolvedGuildMember;

// A member as discord.js caches it, or as the interaction sent it raw.
const roleIdsOf = (member: AnyMember) =>
	Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()];
const permissionsOf = (member: AnyMember) =>
	typeof member.permissions === "string"
		? BigInt(member.permissions)
		: member.permissions.bitfield;

// The refusal for warning `user`, or undefined when they can be warned.
// Discord resolves the server owner with every permission, Administrator too.
function refusalFor(
	user: User,
	member: AnyMember | null,
	immuneRoleIds: readonly string[],
) {
	if (user.bot) return `❌ ${botRefused}`;
	if (!member) return undefined;
	const { Administrator } = PermissionFlagsBits;
	if ((permissionsOf(member) & Administrator) === Administrator)
		return `❌ ${userMention(user.id)} ${adminRefused}, so they can't be warned.`;
	if (roleIdsOf(member).some((id) => immuneRoleIds.includes(id)))
		return `❌ ${userMention(user.id)} ${immuneRefused}, so nothing was saved.`;
	return undefined;
}

// Posts the notice as a message of the bot's own, not a reply, so it doesn't
// show who ran /warn.
async function postNotice(
	interaction: ChatInputCommandInteraction,
	warning: { id: number; reason: string },
	user: User,
) {
	try {
		const channel = await interaction.client.channels.fetch(
			interaction.channelId,
		);
		if (!channel?.isSendable()) {
			log.warn("warn_notice_refused", { warning_id: warning.id });
			return "no_access";
		}
		return await channel.send({
			embeds: [
				new EmbedBuilder()
					.setColor(noticeColor)
					.setAuthor({
						name: `${user.username} has been warned`,
						iconURL: user.displayAvatarURL(),
					})
					.setDescription(`**Reason:** ${warning.reason}`),
			],
			components: [
				new ActionRowBuilder<ButtonBuilder>().addComponents(
					new ButtonBuilder()
						.setCustomId(`warn::remove::${warning.id}`)
						.setLabel("Remove this infraction")
						.setStyle(ButtonStyle.Danger),
				),
			],
		});
	} catch (err) {
		const noAccess =
			err instanceof DiscordAPIError &&
			(err.code === RESTJSONErrorCodes.MissingAccess ||
				err.code === RESTJSONErrorCodes.MissingPermissions);
		// No access is the server's choice, not a fault.
		if (noAccess) log.warn("warn_notice_refused", { warning_id: warning.id });
		else log.error("warn_notice_failed", { warning_id: warning.id, err });
		return noAccess ? "no_access" : "failed";
	}
}

export async function runWarn(
	interaction: ChatInputCommandInteraction,
	database: Database,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const user = interaction.options.getUser("member", true);
	const { roleIds } = await readRoleSet(database, immuneRoles);
	const refusal = refusalFor(
		user,
		interaction.options.getMember("member"),
		roleIds,
	);
	if (refusal) return interaction.editReply(refusal);

	const [warning] = await database
		.insert(warnings)
		.values({
			memberId: user.id,
			moderatorId: interaction.user.id,
			channelId: interaction.channelId,
			reason: interaction.options.getString("reason", true),
		})
		.returning();
	if (!warning) throw new Error("insert returned no row");

	const notice = await postNotice(interaction, warning, user);
	if (typeof notice === "string") {
		// A warning nobody was shown is no warning, so it goes too.
		const taken = await database
			.delete(warnings)
			.where(eq(warnings.id, warning.id))
			.then(
				() => true,
				(err: unknown) => {
					log.error("warning_orphaned", { warning_id: warning.id, err });
					return false;
				},
			);
		return interaction.editReply(
			!taken
				? `❌ ${notPosted}. ${orphaned}`
				: notice === "no_access"
					? `❌ ${cantPost}, so nothing was saved.`
					: `❌ ${notPosted}, so nothing was saved. Try again in a moment.`,
		);
	}
	// The notice stands either way. Unrecorded, /infractions lists the
	// warning with no link.
	await database
		.update(warnings)
		.set({ messageId: notice.id })
		.where(eq(warnings.id, warning.id))
		.catch((err: unknown) =>
			log.error("warn_notice_unrecorded", { warning_id: warning.id, err }),
		);
	return interaction.editReply(`✅ ${warned} ${userMention(user.id)}.`);
}

// Whether the presser may use /warn where they pressed. Discord applies
// /warn's Server Settings to the command only, so the button reads them.
async function mayRemove(interaction: ButtonInteraction) {
	const { client, guildId, channelId, member } = interaction;
	if (!guildId || !member) return false;
	const [commands, overrides, channel] = await Promise.all([
		client.application.commands.fetch({ guildId }),
		client.application.commands.permissions.fetch({ guild: guildId }),
		client.channels.fetch(channelId),
	]);
	const warn = commands.find((command) => command.name === warnName);
	if (!warn) throw new Error(`/${warnName} is not registered`);
	return mayUseCommand(
		overrides.get(warn.id) ?? [],
		overrides.get(interaction.applicationId) ?? [],
		{
			guildId,
			// A thread takes its parent channel's overrides.
			channelId: (channel?.isThread() && channel.parentId) || channelId,
			userId: interaction.user.id,
			roleIds: roleIdsOf(member),
			permissions: interaction.memberPermissions?.bitfield ?? 0n,
		},
	);
}

// Edits the pressed notice to the removed state, and reports whether Discord
// took the edit.
async function markNoticeRemoved(interaction: ButtonInteraction) {
	const [notice] = interaction.message.embeds;
	const description = notice?.description ?? "";
	const struck = /^~~[\s\S]*~~$/.test(description)
		? description
		: `~~${description}~~`;
	try {
		// Message.edit needs its channel cached, and an archived thread isn't.
		// mayRemove's fetch has cached it already, so this sends no request.
		await interaction.client.channels.fetch(interaction.channelId);
		await interaction.message.edit({
			...(notice && {
				embeds: [
					EmbedBuilder.from(notice)
						.setColor(removedColor)
						.setDescription(struck)
						.setFooter({ text: removedFooter }),
				],
			}),
			components: [],
		});
		return true;
	} catch (err) {
		log.error("warn_notice_unedited", {
			message_id: interaction.message.id,
			err,
		});
		return false;
	}
}

// Answers a press on a notice's Remove button with a private reply. A press
// on a warning already removed marks the notice too, which repairs one whose
// edit failed.
export async function removeWarning(
	interaction: ButtonInteraction,
	database: Database,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const reply = (content: string) => interaction.editReply(content);
	const permitted = await mayRemove(interaction).catch((err: unknown) => {
		log.error("warn_permissions_unread", { err });
		return undefined;
	});
	if (permitted === undefined)
		return reply(
			`❌ ${permissionsUnread}, so nothing changed. Try again in a moment.`,
		);
	if (!permitted) return reply(`❌ ${notPermitted}`);

	const id = Number(removeId.exec(interaction.customId)?.[1]);
	let row: typeof warnings.$inferSelect | undefined;
	try {
		[row] = await database
			.delete(warnings)
			.where(eq(warnings.id, id))
			.returning();
	} catch (err) {
		log.error("warning_not_removed", { warning_id: id, err });
		return reply(`❌ ${notRemoved}. Try again in a moment.`);
	}
	const stale = (await markNoticeRemoved(interaction))
		? ""
		: ` ${noticeStale} Press its button again to update it.`;
	if (!row) return reply(`❌ ${alreadyRemoved}${stale}`);
	log.info("warning_removed", {
		warning_id: id,
		member_id: row.memberId,
		discord_id: interaction.user.id,
	});
	return reply(`✅ ${removed} ${userMention(row.memberId)}.${stale}`);
}

// No default member permissions: Server Settings decide who may run /warn,
// and its button follows the same settings.
export default {
	data: new SlashCommandBuilder()
		.setName(warnName)
		.setDescription("Warn a member")
		.addUserOption((option) =>
			option
				.setName("member")
				.setDescription("The member to warn")
				.setRequired(true),
		)
		.addStringOption((option) =>
			option
				.setName("reason")
				.setDescription("Why, shown publicly in the channel")
				.setMaxLength(reasonLimit)
				.setRequired(true),
		),
	execute: (interaction) => runWarn(interaction, db),
} satisfies Command;
