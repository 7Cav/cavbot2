import { type ArkErrors, type } from "arktype";
import { gitPaths, readEnvFile } from "./env.ts";

const discordApi = "https://discord.com/api/v10";

// A test guild has a handful of members; the 7Cav server has thousands.
export const maxTestGuildMembers = 100;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const Bot = type({ username: "string" });
const Guild = type({ name: "string", approximate_member_count: "number" });

function discord(
	token: string,
	method: string,
	path: string,
	body?: string,
	fetcher: Fetcher = fetch,
) {
	return fetcher(discordApi + path, {
		method,
		headers: {
			Authorization: `Bot ${token}`,
			"User-Agent": "DiscordBot (https://github.com/7cav/cavbot2, smoke)",
			"X-Audit-Log-Reason": encodeURIComponent("smoke test"),
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
		},
		body,
		signal: AbortSignal.timeout(20_000),
	});
}

async function getJson<T>(
	token: string,
	path: string,
	check: (value: unknown) => T | ArkErrors,
	fetcher?: Fetcher,
): Promise<T> {
	const res = await discord(token, "GET", path, undefined, fetcher);
	if (!res.ok)
		throw new Error(`GET ${path} answered ${res.status}: ${await res.text()}`);
	const value = check(await res.json());
	if (value instanceof type.errors)
		throw new Error(`GET ${path}: ${value.summary}`);
	return value;
}

// Confirms the token names a bot in a guild small enough to be a test guild,
// so the tool never acts on the live server, and returns a line naming both.
export async function checkTestGuild(
	token: string,
	guildId: string,
	fetcher?: Fetcher,
) {
	const bot = await getJson(token, "/users/@me", Bot, fetcher);
	const guild = await getJson(
		token,
		`/guilds/${guildId}?with_counts=true`,
		Guild,
		fetcher,
	);
	const summary = `bot ${bot.username} in guild "${guild.name}" (${guild.approximate_member_count} members)`;
	if (guild.approximate_member_count > maxTestGuildMembers)
		throw new Error(
			`${summary}: more than ${maxTestGuildMembers} members looks like a live server, not a test guild`,
		);
	return summary;
}

const Channel = type({ "guild_id?": "string" });

// The guild a write acts on: the one its path names, or its channel's. The
// token may be in more guilds than the test guild.
export async function writeTarget(
	token: string,
	path: string,
	fetcher?: Fetcher,
) {
	// fetch resolves dot segments, so /guilds/<test>/../<other> would name
	// another guild than the one read here. An encoded slash could do the same
	// if Discord decodes it before routing.
	const bare = path.split("?")[0] ?? "";
	if (
		/%2f/i.test(bare) ||
		new URL(bare, "https://discord.invalid").pathname !== bare
	)
		return undefined;
	const guild = /\/guilds\/(\d+)(?=\/|$)/.exec(bare)?.[1];
	if (guild) return guild;
	const channel = /^\/channels\/(\d+)(?=\/|$)/.exec(bare)?.[1];
	if (!channel) return undefined;
	const { guild_id } = await getJson(
		token,
		`/channels/${channel}`,
		Channel,
		fetcher,
	);
	return guild_id;
}

function pretty(text: string) {
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return text;
	}
}

const apiUsage = `usage: pnpm smoke api METHOD PATH [JSON]
{guild} in PATH becomes GUILD_ID. Anything but GET first checks the guild is a test guild.`;

// One Discord REST call as the bot, with the token from the env file.
export async function api(args: string[]) {
	const [rawMethod, rawPath, body] = args;
	if (!rawMethod || !rawPath || args.length > 3) {
		console.error(apiUsage);
		process.exitCode = 2;
		return;
	}
	const { envFile } = gitPaths();
	const { DISCORD_TOKEN: token, GUILD_ID: guildId } = readEnvFile(envFile);
	if (!token || !guildId)
		throw new Error(`${envFile} has no value for DISCORD_TOKEN or GUILD_ID`);
	const method = rawMethod.toUpperCase();
	const named = rawPath.replaceAll("{guild}", guildId);
	const path = named.startsWith("/") ? named : `/${named}`;
	if (method !== "GET") {
		await checkTestGuild(token, guildId);
		const target = await writeTarget(token, path);
		if (target !== guildId)
			throw new Error(
				`a write must name /guilds/{guild} or a channel in the test guild, and ${path} does not`,
			);
	}
	const res = await discord(token, method, path, body);
	console.error(`HTTP ${res.status}`);
	const out = pretty(await res.text());
	if (out) console.log(out);
	if (!res.ok) process.exitCode = 1;
}
