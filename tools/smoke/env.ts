import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";
import { adminGroupId, fakeClientId, fakeClientSecret } from "./forum.ts";

// The forum's OAuth client registers http://localhost:8080/auth/callback for
// local runs, so the panel's address is fixed and --forum real matches it.
export const panelPort = 8080;
export const panelBaseUrl = "http://localhost:8080";
export const forumPort = 8091;
// The browser follows the first to the consent page; the bot calls the second.
export const forumBrowserUrl = "http://localhost:8091";
const forumServerUrl = "http://127.0.0.1:8091";
// The run's lock: the kernel frees the port when the supervisor dies.
export const controlPort = 8092;
export const controlUrl = "http://127.0.0.1:8092";

export const forums = ["fake", "real"] as const;
export type Forum = (typeof forums)[number];

export const requiredKeys = ["DISCORD_TOKEN", "GUILD_ID", "BEARER"];
export const requiredRealKeys = [
	"PANEL_OAUTH_CLIENT_ID",
	"PANEL_OAUTH_CLIENT_SECRET",
	"PANEL_OAUTH_AUTHORIZE_URL",
	"PANEL_OAUTH_TOKEN_URL",
	"PANEL_OAUTH_USERINFO_URL",
];

export type Env = Record<string, string | undefined>;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// The worktree under test, and the common git directory every worktree shares.
export function gitPaths() {
	let worktree: string;
	try {
		worktree = git(process.cwd(), "rev-parse", "--show-toplevel");
	} catch {
		throw new Error("run this from inside a cavbot2 checkout");
	}
	const common = git(
		worktree,
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	);
	const state = join(common, "cavbot2-smoke-ts");
	return {
		worktree,
		state,
		botLog: join(state, "bot.log"),
		// The running bot's pid, so down can stop a bot whose supervisor died.
		botPid: join(state, "bot.pid"),
		supervisorLog: join(state, "supervisor.log"),
		recordings: join(state, "recordings"),
		// Linked worktrees have no .env of their own, since it is gitignored.
		envFile: join(dirname(common), ".env"),
	};
}
export type GitPaths = ReturnType<typeof gitPaths>;

// HEAD's short hash, marked dirty when the worktree has changes.
export function buildVersion(worktree: string) {
	const sha = git(worktree, "rev-parse", "--short", "HEAD");
	const dirty = git(worktree, "status", "--porcelain") !== "";
	return `smoke-${sha}${dirty ? "-dirty" : ""}`;
}

// The values are secrets: callers pass them on and report names only.
export function readEnvFile(path: string): Record<string, string> {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		throw new Error(`no env file at ${path}`);
	}
	return Object.fromEntries(
		Object.entries(parseEnv(text)).filter(
			(entry): entry is [string, string] => entry[1] !== undefined,
		),
	);
}

// --env flags, KEY=VALUE each, the last of a repeated key winning.
export function parseEnvFlags(flags: readonly string[] = []) {
	return Object.fromEntries(
		flags.map((flag) => {
			const at = flag.indexOf("=");
			if (at < 1) throw new Error(`--env takes KEY=VALUE, got ${flag}`);
			return [flag.slice(0, at), flag.slice(at + 1)];
		}),
	);
}

// What a run changes from the env file. In fake mode the panel signs in
// through the fake forum, whose personas carry the admin group's ID.
export function smokeOverrides(run: {
	forum: Forum;
	dsn: string;
	cavApi: string | undefined;
	version: string;
	recordings: string;
}): Record<string, string> {
	return {
		PANEL_ADDR: `127.0.0.1:${panelPort}`,
		PANEL_BASE_URL: panelBaseUrl,
		BOT_DB_DSN: run.dsn,
		SENTRY_DSN: "",
		RECORDINGS_DIR: run.recordings,
		VERSION: run.version,
		...(run.cavApi ? { CAV_API_BASE_URL: run.cavApi } : {}),
		...(run.forum === "fake"
			? {
					PANEL_OAUTH_CLIENT_ID: fakeClientId,
					PANEL_OAUTH_CLIENT_SECRET: fakeClientSecret,
					PANEL_OAUTH_AUTHORIZE_URL: `${forumBrowserUrl}/oauth2/authorize`,
					PANEL_OAUTH_TOKEN_URL: `${forumServerUrl}/api/oauth2/token`,
					PANEL_OAUTH_USERINFO_URL: `${forumServerUrl}/api/me`,
					PANEL_GROUP_IDS: String(adminGroupId),
				}
			: {}),
	};
}

// The caller's env, then the env file, then the smoke overrides, then the
// --env flags, each winning over the ones before. That inverts the bot's own
// rule, so a stray export in the shell cannot point a run at the wrong guild.
// The run reads commands_synced, an INFO line, so a quieter level drops to INFO.
export function botEnv(shell: Env, file: Env, overrides: Env, flags: Env): Env {
	const env = { ...shell, ...file, ...overrides, ...flags };
	const level = env.LOG_LEVEL?.toLowerCase();
	return level === "warn" || level === "error"
		? { ...env, LOG_LEVEL: "info" }
		: env;
}
