import assert from "node:assert/strict";
import { it } from "node:test";
import {
	type ApplicationCommandPermissions,
	ApplicationCommandPermissionType,
	PermissionFlagsBits,
} from "discord.js";
import { mayUseCommand } from "./commandPermissions.ts";

const guild = "100";
const allChannels = "99";
const channel = "400";
const user = "7";
const held = "11";
const alsoHeld = "12";
const notHeld = "13";

const override =
	(type: ApplicationCommandPermissionType) =>
	(id: string, permission: boolean): ApplicationCommandPermissions => ({
		id,
		type,
		permission,
	});
const role = override(ApplicationCommandPermissionType.Role);
const member = override(ApplicationCommandPermissionType.User);
const inChannel = override(ApplicationCommandPermissionType.Channel);

const admin = PermissionFlagsBits.Administrator;
const use = PermissionFlagsBits.UseApplicationCommands;

const cases: {
	name: string;
	cmd?: ApplicationCommandPermissions[];
	app?: ApplicationCommandPermissions[];
	permissions?: bigint;
	want: boolean;
}[] = [
	{
		name: "an admin past a denying override",
		cmd: [member(user, false)],
		permissions: admin | use,
		want: true,
	},
	{
		name: "a user allow over a role deny",
		cmd: [role(held, false), member(user, true)],
		want: true,
	},
	{
		name: "a user deny over a role allow",
		cmd: [role(held, true), member(user, false)],
		want: false,
	},
	{
		name: "any held role allowing",
		cmd: [role(held, false), role(alsoHeld, true)],
		want: true,
	},
	{
		name: "every held role denying, whatever @everyone gets",
		cmd: [role(held, false), role(alsoHeld, false), role(guild, true)],
		want: false,
	},
	{
		name: "a role not held is no override",
		cmd: [role(notHeld, true), role(guild, false)],
		want: false,
	},
	{ name: "@everyone denied", cmd: [role(guild, false)], want: false },
	{ name: "no overrides", want: true },
	{
		name: "no Use Application Commands in the channel",
		cmd: [member(user, true)],
		permissions: 0n,
		want: false,
	},
	{
		name: "an admin without Use Application Commands",
		permissions: admin,
		want: true,
	},
	{ name: "@everyone allowed", cmd: [role(guild, true)], want: true },
	{ name: "an app allow", app: [member(user, true)], want: true },
	{
		name: "a channel deny over a user allow",
		cmd: [inChannel(channel, false), member(user, true)],
		want: false,
	},
	{
		name: "every channel denied",
		cmd: [inChannel(allChannels, false)],
		want: false,
	},
	{
		name: "this channel allowed over every channel denied",
		cmd: [inChannel(allChannels, false), inChannel(channel, true)],
		want: true,
	},
	{
		name: "a command channel override over the app's",
		cmd: [inChannel(channel, true)],
		app: [inChannel(channel, false)],
		want: true,
	},
	{
		name: "an app channel deny",
		app: [inChannel(allChannels, false)],
		want: false,
	},
	{
		name: "a command role allow over an app @everyone deny",
		cmd: [role(held, true)],
		app: [role(guild, false)],
		want: true,
	},
	{
		name: "a command @everyone allow over an app user deny",
		cmd: [role(guild, true)],
		app: [member(user, false)],
		want: true,
	},
	{ name: "an app user deny", app: [member(user, false)], want: false },
];

it("follows Discord's command permission rules", () => {
	for (const c of cases) {
		const got = mayUseCommand(c.cmd ?? [], c.app ?? [], {
			guildId: guild,
			channelId: channel,
			userId: user,
			roleIds: [guild, held, alsoHeld],
			permissions: c.permissions ?? use,
		});
		assert.equal(got, c.want, c.name);
	}
});
