// First, so a failed start in the imports below reaches Sentry.
import "./sentry.ts";
import type { Server } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { flush } from "@sentry/node";
import { type ClientEvents, Status } from "discord.js";
import { getMilpacOwner, searchRosterByPosition } from "./cavApi.ts";
import { client } from "./client.ts";
import { db, migrateDatabase } from "./db/index.ts";
import { env } from "./env.ts";
import { events } from "./events/index.ts";
import type { EventOf } from "./events/types.ts";
import { foxhole, readMembers, roleIds } from "./foxhole/discord.ts";
import { watchGateway } from "./gatewayWatch.ts";
import { log } from "./log.ts";
import { memberList } from "./memberList.ts";
import {
	hearMetrics,
	metrics,
	readJoinerMembers,
	readSections,
} from "./metrics/discord.ts";
import { startPanel } from "./panel/server.ts";
import { recorders } from "./recording/discord.ts";
import { recordingFiles, recordings } from "./recording/recordings.ts";
import { hubs, tempVoice } from "./tempVoice/discord.ts";
import { hearResumedUpdates } from "./wingedAviators/discord.ts";

function listen<Name extends keyof ClientEvents>(event: EventOf<Name>) {
	const listener = (...args: ClientEvents[Name]) =>
		Promise.try(() => event.execute(...args)).catch((err: unknown) =>
			log.error("event_failed", { event: event.name, err }),
		);
	if (event.once) client.once(event.name, listener);
	else client.on(event.name, listener);
}

for (const event of events) listen(event);
watchGateway(client);
hearResumedUpdates();
hearMetrics();

// The panel reads the roles from discord.js's cache, which the Guilds intent
// keeps current. An unavailable guild's cache is empty before its first
// GUILD_CREATE and old during an outage, so it reads as none.
const roles = () => {
	const guild = client.guilds.cache.get(env.guildId);
	if (!guild?.available) return undefined;
	return guild.roles.cache
		.filter((role) => role.id !== env.guildId)
		.map(({ id, name, colors, position, managed }) => ({
			id,
			name,
			color: colors.primaryColor,
			position,
			managed,
		}));
};

const connected = () =>
	client.guilds.cache.get(env.guildId)?.shard.status === Status.Ready;

const members = () => {
	const list = memberList.read();
	return list.status === "complete"
		? list.members.map((m) => [...m.roles.cache.keys()])
		: undefined;
};

let panel: Server | undefined;

// Node as PID 1 in a container ignores SIGTERM unless it has a handler.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, async () => {
		log.info("shutting_down", { signal });
		panel?.close();
		// Docker kills the bot after 10 s, so a database or a disk that hangs must
		// not hold the stop until the flush to Sentry is lost.
		await Promise.race([
			Promise.all([metrics.stop(), recorders.logOut()]),
			sleep(3000),
		]);
		await client.destroy();
		await db.$client.end({ timeout: 3 });
		await flush(2000);
		process.exit(0);
	});
}

// A database that cannot be reached, migrated or read stops the bot before login.
await migrateDatabase();
await tempVoice.load();
await recordings.load();
await recordingFiles.start();
if (env.panel)
	panel = await startPanel({
		config: env.panel,
		db,
		roles,
		connected,
		members,
		sections: readSections,
		joiners: readJoinerMembers,
		foxhole: {
			runtime: foxhole,
			members: readMembers,
			roleIds,
			roster: searchRosterByPosition,
		},
		hubs,
		recordings: {
			dir: env.recordingsDir,
			remove: recordingFiles.remove,
			milpacOwner: getMilpacOwner,
		},
		voice: tempVoice,
		version: env.version,
	});
// Beside the bot, which does not wait for them.
void recorders.logIn();
await client.login(env.discordToken);
