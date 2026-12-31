import {
	type ApplicationCommandPermissions,
	ApplicationCommandPermissionType,
	PermissionFlagsBits,
} from "discord.js";

// A member about to use a command: where, who, and the permissions Discord
// resolved for them in that channel.
export type CommandUser = {
	guildId: string;
	channelId: string;
	userId: string;
	roleIds: readonly string[];
	permissions: bigint;
};

type Overrides = readonly ApplicationCommandPermissions[];

// Whether Discord would let `user` run a command that sets no default member
// permissions, from the command's own overrides and the app-level ones.
// Discord applies these to the command but not to a button the command
// posted, so the button checks them here. Rules: Discord's "Commands
// Permission System" flowchart,
// https://github.com/discord/discord-api-docs/blob/main/images/new-permissions-flowchart.svg
export function mayUseCommand(
	cmd: Overrides,
	app: Overrides,
	user: CommandUser,
) {
	const has = (flag: bigint) => (user.permissions & flag) === flag;
	if (has(PermissionFlagsBits.Administrator)) return true;
	if (!has(PermissionFlagsBits.UseApplicationCommands)) return false;
	const channel =
		channelOverride(cmd, user) ?? channelOverride(app, user) ?? true;
	if (!channel) return false;
	return memberOverride(cmd, user) ?? memberOverride(app, user) ?? true;
}

// Discord's ID for "every channel" is the guild's ID minus one.
const allChannels = (guildId: string) => String(BigInt(guildId) - 1n);

const find = (
	overrides: Overrides,
	type: ApplicationCommandPermissionType,
	id: string,
) => overrides.find((o) => o.type === type && o.id === id)?.permission;

// The override for this channel, or failing that for every channel.
const channelOverride = (overrides: Overrides, user: CommandUser) =>
	find(overrides, ApplicationCommandPermissionType.Channel, user.channelId) ??
	find(
		overrides,
		ApplicationCommandPermissionType.Channel,
		allChannels(user.guildId),
	);

// The override for the user, then those for the roles they hold, any one
// allowing, then the one for @everyone, whose role ID is the guild's.
function memberOverride(overrides: Overrides, user: CommandUser) {
	const own = find(
		overrides,
		ApplicationCommandPermissionType.User,
		user.userId,
	);
	if (own !== undefined) return own;
	const held = user.roleIds
		.filter((id) => id !== user.guildId)
		.map((id) => find(overrides, ApplicationCommandPermissionType.Role, id))
		.filter((allowed) => allowed !== undefined);
	if (held.length > 0) return held.includes(true);
	return find(overrides, ApplicationCommandPermissionType.Role, user.guildId);
}
