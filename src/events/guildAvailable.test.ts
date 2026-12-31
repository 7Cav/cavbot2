import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import {
	Collection,
	type Guild,
	PermissionFlagsBits,
	PermissionsBitField,
} from "discord.js";
import { env } from "../env.ts";
import { log } from "../log.ts";
import { checkAdministrator } from "./guildAvailable.ts";

const { Administrator, ManageRoles, ManageChannels } = PermissionFlagsBits;

// The bot's own member as discord.js resolves it from the cached roles, or
// null when the cache lacks it.
const guildWith = (id: string, bits: bigint | null) =>
	({
		id,
		members: {
			me:
				bits === null
					? null
					: {
							permissions: new PermissionsBitField(bits),
							roles: { cache: new Collection([["1", {}]]) },
						},
		},
	}) as unknown as Guild;

function levelsLogged(t: TestContext, guild: Guild) {
	const levels: string[] = [];
	for (const level of ["warn", "error"] as const)
		t.mock.method(log, level, () => levels.push(level));
	checkAdministrator(guild);
	return levels;
}

it("reports a main bot without Administrator, and skips a read it can't make", (t) => {
	const cases: [string, Guild, string[]][] = [
		["holds it", guildWith(env.guildId, Administrator | ManageRoles), []],
		[
			"lacks it",
			guildWith(env.guildId, ManageRoles | ManageChannels),
			["error"],
		],
		["member not cached", guildWith(env.guildId, null), ["warn"]],
		["another guild", guildWith("other", ManageRoles), []],
	];
	for (const [name, guild, levels] of cases)
		t.test(name, (t) => assert.deepEqual(levelsLogged(t, guild), levels));
});
