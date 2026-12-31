import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	OverwriteType,
	PermissionFlagsBits,
	UserSelectMenuBuilder,
} from "discord.js";

// What a lock writes to a spawned channel's permissions, and the controls on
// its lock notice (GLOSSARY.md).

const { Connect } = PermissionFlagsBits;

export type Overwrite = {
	id: string;
	type: OverwriteType;
	allow: bigint;
	deny: bigint;
};

// A locked channel's whole overwrite list, from the one it has. Discord applies
// @everyone, then the role denies, the role allows and the member. So each role
// needs its own deny, and a moderator or a guest still gets in. Only Connect
// changes, which also keeps the text chat from everyone who can't join.
export function lockOverwrites(
	current: readonly Overwrite[],
	everyoneId: string,
	moderatorRoleIds: readonly string[],
	guestIds: readonly string[],
): Overwrite[] {
	const locked = new Map(current.map((overwrite) => [overwrite.id, overwrite]));
	const set = (id: string, type: OverwriteType, connect: boolean) => {
		const { allow, deny } = locked.get(id) ?? { allow: 0n, deny: 0n };
		locked.set(id, {
			id,
			type,
			allow: connect ? allow | Connect : allow & ~Connect,
			deny: connect ? deny & ~Connect : deny | Connect,
		});
	};
	for (const { id, type } of current)
		if (type === OverwriteType.Role) set(id, type, false);
	set(everyoneId, OverwriteType.Role, false);
	for (const id of moderatorRoleIds) set(id, OverwriteType.Role, true);
	for (const id of guestIds) set(id, OverwriteType.Member, true);
	return [...locked.values()];
}

export const admits = (overwrites: readonly Overwrite[], memberId: string) =>
	overwrites.some(({ id, allow }) => id === memberId && allow & Connect);

// Discord's most for one select.
export const maxPicks = 25;

// Each control names its channel, so a press works after a restart. The IDs are
// the Go bot's, so its notices work in the channels that the cutover copies.
export const lockButtonId = /^voice-lock::(unlock|let-in)::(\d+)$/;
export const letInPickId = /^voice-lock::let-in-pick::(\d+)$/;

export const lockNoticeRow = (channelId: string) =>
	new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setCustomId(`voice-lock::unlock::${channelId}`)
			.setLabel("Unlock")
			.setStyle(ButtonStyle.Secondary),
		new ButtonBuilder()
			.setCustomId(`voice-lock::let-in::${channelId}`)
			.setLabel("Let someone in")
			.setStyle(ButtonStyle.Primary),
	);

export const letInPicker = (channelId: string) =>
	new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
		new UserSelectMenuBuilder()
			.setCustomId(`voice-lock::let-in-pick::${channelId}`)
			.setPlaceholder("Members to let in")
			.setMinValues(1)
			.setMaxValues(maxPicks),
	);
