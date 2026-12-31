import { Events } from "discord.js";
import { getRanks } from "../cavApi.ts";
import { commands } from "../commands/index.ts";
import { retrySync } from "../commands/sync.ts";
import { env } from "../env.ts";
import { log } from "../log.ts";
import { ladderDrift } from "../rankLadder.ts";
import { wingedAviators } from "../wingedAviators/discord.ts";
import type { Event } from "./types.ts";

// The ranks and their order are in code, so a rank the regiment adds,
// drops or moves needs a release. A failed fetch already logs.
async function checkRankLadder() {
	const api = await getRanks();
	if (typeof api === "string") return;
	const drift = ladderDrift(
		api.ranks.filter((r) => r.rankFull !== "Tester").map((r) => r.rankShort),
	);
	if (drift.length)
		log.error("rank_ladder_drift", {
			drift: drift
				.map((d) => `${d.place}:${d.code ?? "-"}/${d.api ?? "-"}`)
				.join(","),
		});
}

export default {
	name: Events.ClientReady,
	once: true,

	// One bulk overwrite. Discord keeps the ID of each command it already has,
	// so permission overrides set in Server Settings survive a restart.
	async execute(client) {
		wingedAviators.start();
		void retrySync(async () => {
			await client.application.commands.set(
				commands.map((command) => command.data.toJSON()),
				env.guildId,
			);
			log.info("commands_synced", {
				user: client.user.tag,
				count: commands.length,
			});
		});
		await checkRankLadder();
	},
} satisfies Event;
