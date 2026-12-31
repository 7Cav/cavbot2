import {
	type ChildProcess,
	execFile,
	spawn,
	spawnSync,
} from "node:child_process";
import {
	closeSync,
	createWriteStream,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { finished } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { getRequestListener } from "@hono/node-server";
import { type } from "arktype";
import { Hono } from "hono";
import { hc } from "hono/client";
import { json } from "../../src/panel/body.ts";
import { cavApiStandIn, milpacStates } from "./cavapi.ts";
import { checkTestGuild } from "./discord.ts";
import {
	botEnv,
	buildVersion,
	controlPort,
	controlUrl,
	type Env,
	type Forum,
	forumBrowserUrl,
	forumPort,
	forums,
	type GitPaths,
	gitPaths,
	panelBaseUrl,
	panelPort,
	parseEnvFlags,
	readEnvFile,
	requiredKeys,
	requiredRealKeys,
	smokeOverrides,
} from "./env.ts";
import { fakeForum, forumModes } from "./forum.ts";
import { seedPersonaGroups } from "./seed.ts";

// Registering every command can take Discord about a minute after restarts
// seconds apart.
const startupTimeout = 5 * 60_000;

// The bot's Postgres for smoke runs. The volume keeps hubs and Foxhole rows
// between runs, as the test guild keeps its channels and roles. The password
// guards a loopback-only throwaway.
const pgPort = 5435;
const pg = {
	container: "cavbot2-ts-smoke-db",
	volume: "cavbot2-ts-smoke-pgdata",
	image: "postgres:18-alpine",
	port: pgPort,
	dsn: `postgres://postgres:smoke@127.0.0.1:${pgPort}/postgres`,
};

const publicCavApi = "https://api.7cav.us";

const say = (line: string) => console.log(`smoke: ${line}`);

function upOptions(args: string[]) {
	const { values } = parseArgs({
		args,
		options: {
			forum: { type: "string", default: "fake" },
			"fresh-db": { type: "boolean", default: false },
			env: { type: "string", multiple: true, default: [] },
		},
	});
	const forum = forums.find((f) => f === values.forum);
	if (!forum) throw new Error(`--forum is fake or real, not ${values.forum}`);
	return {
		forum,
		freshDb: values["fresh-db"],
		flags: parseEnvFlags(values.env),
	};
}

const execFileText = promisify(execFile);

async function docker(...args: string[]) {
	try {
		// docker run may pull the image first, which takes as long as it takes.
		const { stdout } = await execFileText("docker", args, {
			timeout: args[0] === "run" ? 0 : 60_000,
		});
		return stdout.trim();
	} catch (err) {
		if (err instanceof Error && "code" in err && err.code === "ENOENT")
			throw new Error(
				"docker is not on PATH: start Docker, or pass --env BOT_DB_DSN=<a Postgres of your own>",
			);
		throw new Error(`docker ${args[0]} failed: ${String(err)}`);
	}
}

async function ensurePostgres(fresh: boolean) {
	if (fresh) {
		say("removing the smoke database for --fresh-db");
		await docker("rm", "-f", pg.container).catch(() => {});
		await docker("volume", "rm", "-f", pg.volume);
	}
	const running = await docker(
		"inspect",
		"-f",
		"{{.State.Running}}",
		pg.container,
	).catch(() => undefined);
	if (running === undefined) {
		say(`starting Postgres ${pg.container} on 127.0.0.1:${pg.port}`);
		await docker(
			"run",
			"-d",
			"--name",
			pg.container,
			"-e",
			"POSTGRES_PASSWORD=smoke",
			"-p",
			`127.0.0.1:${pg.port}:5432`,
			"-v",
			`${pg.volume}:/var/lib/postgresql`,
			pg.image,
		);
	} else if (running === "false") {
		say(`starting the stopped Postgres ${pg.container}`);
		await docker("start", pg.container);
	} else say(`reusing the running Postgres ${pg.container}`);
	// Over TCP, not the socket: the image's first-boot init runs a server on
	// the socket alone, then restarts.
	for (let i = 0; i < 60; i++) {
		const ready = await docker(
			"exec",
			pg.container,
			"pg_isready",
			"-h",
			"127.0.0.1",
			"-U",
			"postgres",
		).then(
			() => true,
			() => false,
		);
		if (ready) return;
		await sleep(1000);
	}
	throw new Error(`Postgres ${pg.container} was not ready after 60 s`);
}

// The process listening on the TCP port, or undefined when lsof finds none or
// is not installed.
async function portHolder(port: number) {
	const out = await execFileText("lsof", [
		"-nP",
		`-iTCP:${port}`,
		"-sTCP:LISTEN",
		"-Fpc",
	]).catch(() => undefined);
	const lines = out?.stdout.split("\n") ?? [];
	const pid = lines.find((l) => l.startsWith("p"))?.slice(1);
	const command = lines.find((l) => l.startsWith("c"))?.slice(1);
	return pid ? `${command} (pid ${pid})` : undefined;
}

async function checkPortFree(port: number, what: string) {
	const holder = await portHolder(port);
	if (holder)
		throw new Error(
			`${what} needs port ${port}, which ${holder} already listens on`,
		);
	const probe = createServer();
	await new Promise<void>((resolve, reject) => {
		probe.once("error", reject);
		probe.listen(port, "127.0.0.1", resolve);
	}).catch(() => {
		throw new Error(`${what} needs port ${port}, which is taken`);
	});
	probe.close();
}

// Resolves with the port once listening, so a taken port fails here.
function listen(fetch: Parameters<typeof getRequestListener>[0], port: number) {
	const server = createHttpServer(getRequestListener(fetch));
	return new Promise<{ server: Server; port: number }>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () => {
			const address = server.address();
			resolve({
				server,
				port: typeof address === "object" && address ? address.port : port,
			});
		});
	});
}

function tail(path: string, lines: number) {
	if (!existsSync(path)) return "";
	return readFileSync(path, "utf8")
		.trimEnd()
		.split("\n")
		.slice(-lines)
		.join("\n");
}

type Run = {
	git: GitPaths;
	version: string;
	forumKind: Forum;
	ready: boolean;
	stopping: boolean;
	stop: () => void;
	stopped: Promise<void>;
	bot?: ChildProcess;
	forum?: ReturnType<typeof fakeForum>;
	cavApi?: { url: string; standIn: ReturnType<typeof cavApiStandIn> };
	managedDb: boolean;
	servers: Server[];
};

// The control routes `down`, `status`, `forum` and `milpac` call, from any
// worktree.
function controlApp(run: Run) {
	return new Hono()
		.get("/status", (c) =>
			c.json({
				worktree: run.git.worktree,
				version: run.version,
				pid: process.pid,
				botPid: run.bot?.pid,
				ready: run.ready,
				forum: run.forumKind,
				forumMode: run.forum?.mode(),
				cavApi: run.cavApi?.url,
				milpacs: run.cavApi?.standIn.states() ?? {},
				logs: { bot: run.git.botLog, supervisor: run.git.supervisorLog },
			}),
		)
		.post("/stop", (c) => {
			setImmediate(run.stop);
			return c.json({ stopping: true });
		})
		.post(
			"/forum",
			json(type({ mode: type.enumerated(...forumModes) })),
			(c) => {
				if (!run.forum) return c.json({ error: "no fake forum" }, 409);
				run.forum.setMode(c.req.valid("json").mode);
				return c.json({ mode: run.forum.mode() }, 200);
			},
		)
		.post(
			"/milpac",
			json(
				type({
					discordId: "string.digits",
					state: type.enumerated(...milpacStates),
				}),
			),
			(c) => {
				if (!run.cavApi) return c.json({ error: "no stand-in" }, 409);
				const { discordId, state } = c.req.valid("json");
				run.cavApi.standIn.setState(discordId, state);
				return c.json({ state }, 200);
			},
		);
}
export type Control = ReturnType<typeof controlApp>;

const control = () => hc<Control>(controlUrl);
const timeout = (ms: number) => ({ init: { signal: AbortSignal.timeout(ms) } });

const refused = (err: unknown) =>
	err instanceof Error &&
	err.cause instanceof Error &&
	"code" in err.cause &&
	err.cause.code === "ECONNREFUSED";

// The run's status, or undefined when nothing listens on the control port. A
// run that does not answer throws, so it is never taken for no run.
async function readStatus() {
	try {
		const res = await control().status.$get(undefined, timeout(3000));
		if (res.ok) return await res.json();
	} catch (err) {
		if (refused(err)) return undefined;
		const holder = await portHolder(controlPort);
		throw new Error(
			`the smoke run on ${controlUrl}${holder ? `, ${holder},` : ""} does not answer`,
		);
	}
	throw new Error(`port ${controlPort} answers, but not as a smoke run`);
}

// Stops whatever the run got going: the bot with SIGTERM and a grace period,
// the fake forum and the stand-in, and the smoke Postgres, whose volume stays.
async function teardown(run: Run, botDone: Promise<unknown> | undefined) {
	const { bot } = run;
	if (bot && botDone && bot.exitCode === null && bot.signalCode === null) {
		bot.kill("SIGTERM");
		const late = await Promise.race([
			botDone.then(() => false),
			sleep(20_000, true, { ref: false }),
		]);
		if (late) {
			say("the bot ignored SIGTERM for 20 s; killing it");
			bot.kill("SIGKILL");
			await botDone;
		}
	}
	if (bot) rmSync(run.git.botPid, { force: true });
	for (const server of run.servers) server.close();
	if (run.managedDb)
		await docker("stop", pg.container).catch((err: unknown) =>
			say(`could not stop ${pg.container}: ${String(err)}`),
		);
}

// Starts the bot with its output in the bot log. done settles once the bot
// has exited and its output is all in the log.
function startBot(git: GitPaths, env: Env) {
	const logFile = createWriteStream(git.botLog);
	const bot = spawn(process.execPath, ["src/index.ts"], {
		cwd: git.worktree,
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const synced = Promise.withResolvers<void>();
	createInterface({ input: bot.stdout }).on("line", (line) => {
		logFile.write(`${line}\n`);
		if (line.includes(" msg=commands_synced")) synced.resolve();
	});
	bot.stderr.pipe(logFile, { end: false });
	const done = new Promise<string>((resolve) =>
		bot.once("close", (code, signal) => {
			logFile.end();
			void finished(logFile).finally(() =>
				resolve(signal ? `signal ${signal}` : `exit code ${code}`),
			);
		}),
	);
	return { bot, synced: synced.promise, done };
}

function announce(run: Run) {
	say(`ready: ${run.version} on the test guild`);
	say(`  panel       ${panelBaseUrl}`);
	say(
		run.forum
			? `  sign-in     fake forum at ${forumBrowserUrl}, pick a persona`
			: "  sign-in     the 7cav.us forum",
	);
	if (run.cavApi)
		say(
			`  7Cav API    stand-in at ${run.cavApi.url}; set a milpac with pnpm smoke milpac <discord-id> <state>`,
		);
	say(`  bot log     ${run.git.botLog}`);
	say("  stop with   pnpm smoke down");
}

// The supervisor owns one run: Postgres, the fake forum, the 7Cav API
// stand-in and the bot. It stops them all on SIGTERM, SIGINT, `down`, or the
// bot's exit. `up` starts it detached, with its output in supervisor.log.
export async function supervise(args: string[]) {
	const opts = upOptions(args);
	const git = gitPaths();
	const stopped = Promise.withResolvers<void>();
	const run: Run = {
		git,
		version: buildVersion(git.worktree),
		forumKind: opts.forum,
		ready: false,
		stopping: false,
		stop: () => {
			run.stopping = true;
			stopped.resolve();
		},
		stopped: stopped.promise,
		managedDb: false,
		servers: [],
	};
	let lock: Server;
	try {
		lock = (await listen(controlApp(run).fetch, controlPort)).server;
	} catch {
		say(`another process holds port ${controlPort}, the smoke run lock`);
		process.exitCode = 1;
		return;
	}
	for (const signal of ["SIGTERM", "SIGINT"] as const)
		process.on(signal, run.stop);

	let botDone: Promise<string> | undefined;
	try {
		const file = readEnvFile(git.envFile);
		say(
			`env file ${git.envFile}, ${Object.keys(file).length} variables (values not shown)`,
		);
		const given = { ...file, ...opts.flags };
		const missing = [
			...requiredKeys,
			...(opts.forum === "real" ? requiredRealKeys : []),
		].filter((key) => !given[key]);
		if (missing.length)
			throw new Error(
				`${git.envFile} and --env give no value for ${missing.join(", ")}`,
			);
		const guild = await checkTestGuild(
			given.DISCORD_TOKEN ?? "",
			given.GUILD_ID ?? "",
		);
		say(`test guild: ${guild}`);
		await checkPortFree(panelPort, "the panel");
		if (opts.forum === "fake") await checkPortFree(forumPort, "the fake forum");
		if (run.stopping) return;

		let dsn = opts.flags.BOT_DB_DSN;
		if (!dsn) {
			run.managedDb = true;
			await ensurePostgres(opts.freshDb);
			dsn = pg.dsn;
		}
		if (run.stopping) return;

		if (opts.forum === "fake") {
			const forum = fakeForum({
				redirectUri: `${panelBaseUrl}/auth/callback`,
				log: say,
			});
			run.servers.push((await listen(forum.app.fetch, forumPort)).server);
			run.forum = forum;
			say(`fake forum listening on ${forumBrowserUrl}`);
		}
		if (opts.flags.CAV_API_BASE_URL)
			say(
				`7Cav API at ${opts.flags.CAV_API_BASE_URL} from --env, with no stand-in`,
			);
		else {
			const upstream = file.CAV_API_BASE_URL || publicCavApi;
			const standIn = cavApiStandIn({ upstream, log: say });
			const { server, port } = await listen(standIn.app.fetch, 0);
			run.servers.push(server);
			run.cavApi = { url: `http://127.0.0.1:${port}`, standIn };
			say(`7Cav API stand-in on ${run.cavApi.url}, forwarding to ${upstream}`);
		}

		mkdirSync(git.recordings, { recursive: true, mode: 0o700 });
		const env = botEnv(
			process.env,
			file,
			smokeOverrides({
				forum: opts.forum,
				dsn,
				cavApi: run.cavApi?.url,
				version: run.version,
				recordings: git.recordings,
			}),
			opts.flags,
		);
		const started = startBot(git, env);
		run.bot = started.bot;
		botDone = started.done;
		writeFileSync(git.botPid, String(started.bot.pid));
		say(
			`started ${run.version} from ${git.worktree} (pid ${started.bot.pid}); after restarts seconds apart, registering commands can take up to about a minute`,
		);

		// The panel listens before the bot logs in, so it serves by now.
		const outcome = await Promise.race([
			started.synced.then(() => "ready" as const),
			started.done.then((exit) => ({ exit })),
			run.stopped.then(() => "stopped" as const),
			sleep(startupTimeout, "timeout" as const, { ref: false }),
		]);
		if (outcome === "stopped" || run.stopping) return;
		if (outcome === "timeout")
			throw new Error(
				`the bot was not ready within ${startupTimeout / 60_000} minutes; see ${git.botLog}`,
			);
		if (outcome !== "ready") {
			say(
				`the bot exited during startup (${outcome.exit}). The end of its log:`,
			);
			console.log(tail(git.botLog, 30));
			process.exitCode = 1;
			return;
		}

		if (run.forum)
			await seedPersonaGroups(dsn).catch((err: unknown) => {
				throw new Error(
					`could not seed the personas' forum groups: ${String(err)}`,
				);
			});
		run.ready = true;
		announce(run);

		const exit = await Promise.race([started.done, run.stopped]);
		if (exit) say(`the bot exited on its own (${exit}); stopping the run`);
	} catch (err) {
		say(`start failed: ${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	} finally {
		say("stopping");
		await teardown(run, botDone);
		say("stopped");
		lock.close();
	}
}

// Prints what the file gained since the last call.
function follow(path: string, from = 0) {
	let offset = from;
	return () => {
		const text = readFileSync(path);
		process.stdout.write(text.subarray(offset));
		offset = text.length;
	};
}

// Starts a supervisor in its own process group, so the run outlives this
// command and its shell, and relays its log until the run is ready or the
// supervisor exits.
export async function up(args: string[]) {
	upOptions(args);
	const git = gitPaths();
	if (!existsSync(join(git.worktree, "node_modules")))
		throw new Error(`${git.worktree} has no node_modules; run pnpm install`);
	const refuseIfHeld = async () => {
		const held = await readStatus();
		if (held)
			throw new Error(
				`a smoke run is already up from ${held.worktree} (${held.version}); stop it with pnpm smoke down`,
			);
		const pid = await leftoverBot(git);
		if (pid)
			throw new Error(
				`a killed supervisor left its bot (pid ${pid}) running; stop it with pnpm smoke down`,
			);
	};
	await refuseIfHeld();

	say("building the panel's client");
	const build = spawnSync("pnpm", ["build"], {
		cwd: git.worktree,
		encoding: "utf8",
	});
	if (build.status !== 0) {
		process.stdout.write(build.error?.message ?? build.stdout + build.stderr);
		throw new Error("pnpm build failed");
	}
	// The build takes a while, and another worktree's up may have won since.
	await refuseIfHeld();

	// It holds recordings and Discord IDs.
	mkdirSync(git.state, { recursive: true, mode: 0o700 });
	// Appended to, so an up that loses the lock race can't overwrite the
	// winner's lines.
	const from = statSync(git.supervisorLog, { throwIfNoEntry: false })?.size;
	const log = openSync(git.supervisorLog, "a");
	const supervisor = spawn(
		process.execPath,
		[join(import.meta.dirname, "main.ts"), "supervise", ...args],
		{ cwd: git.worktree, detached: true, stdio: ["ignore", log, log] },
	);
	closeSync(log);
	supervisor.unref();
	let exited = false;
	supervisor.once("exit", () => {
		exited = true;
	});

	const relay = follow(git.supervisorLog, from);
	for (;;) {
		relay();
		// A busy supervisor that misses a poll gets the next one.
		const status = await readStatus().catch(() => undefined);
		if (status?.ready && status.pid === supervisor.pid) return relay();
		if (exited) {
			relay();
			process.exitCode = 1;
			return;
		}
		await sleep(300);
	}
}

// A bot whose supervisor was killed can keep running. Its pid file names it,
// and ps confirms the pid is still a bot, not a process that reused it.
async function leftoverBot(git: GitPaths) {
	if (!existsSync(git.botPid)) return undefined;
	const pid = Number(readFileSync(git.botPid, "utf8"));
	const ps = await execFileText("ps", ["-o", "command=", "-p", String(pid)])
		.then((out) => out.stdout)
		.catch(() => "");
	return pid && ps.includes("src/index.ts") ? pid : undefined;
}

const noRun = "no smoke run is up";

async function stopLeftover() {
	const git = gitPaths();
	const pid = await leftoverBot(git);
	if (pid) {
		console.log(`stopping the bot (pid ${pid}) a killed supervisor left`);
		process.kill(pid, "SIGTERM");
		for (let i = 0; i < 40 && (await leftoverBot(git)); i++) await sleep(500);
		if (await leftoverBot(git)) process.kill(pid, "SIGKILL");
	}
	// A killed supervisor leaves its Postgres running, with or without a bot.
	await docker("stop", pg.container).catch(() => {});
	rmSync(git.botPid, { force: true });
	console.log(noRun);
}

export async function down() {
	const status = await readStatus();
	if (!status) return stopLeftover();
	console.log(`stopping the run from ${status.worktree} (${status.version})`);
	const log = status.logs.supervisor;
	const relay = follow(log, statSync(log, { throwIfNoEntry: false })?.size);
	await control().stop.$post(undefined, timeout(3000));
	for (let i = 0; i < 120; i++) {
		await sleep(500);
		relay();
		const left = await readStatus().catch(() => status);
		if (!left) return relay();
	}
	for (const pid of [status.pid, status.botPid]) {
		try {
			if (pid) process.kill(pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}
	throw new Error(
		`the run did not stop within 60 s, so its supervisor and bot were killed; ${pg.container} may still be running`,
	);
}

export async function status() {
	const st = await readStatus();
	if (!st) {
		const pid = await leftoverBot(gitPaths());
		return console.log(
			pid
				? `${noRun}, but a killed supervisor left its bot (pid ${pid}) running; stop it with pnpm smoke down`
				: noRun,
		);
	}
	const forum =
		st.forum === "fake" ? `fake forum (${st.forumMode})` : "the 7cav.us forum";
	console.log(
		`${st.ready ? "ready" : "starting"}: ${st.version} from ${st.worktree}, ${forum}`,
	);
	console.log(`  panel          ${panelBaseUrl}`);
	if (st.forum === "fake") console.log(`  fake forum     ${forumBrowserUrl}`);
	if (st.cavApi) console.log(`  7Cav API       stand-in at ${st.cavApi}`);
	for (const [id, state] of Object.entries(st.milpacs))
		console.log(`  milpac         ${id} ${state}`);
	console.log(`  bot log        ${st.logs.bot}`);
	console.log(`  supervisor log ${st.logs.supervisor}`);
}

export function logs(args: string[]) {
	const { values } = parseArgs({
		args,
		options: {
			supervisor: { type: "boolean", default: false },
			lines: { type: "string", short: "n", default: "40" },
		},
	});
	const git = gitPaths();
	const path = values.supervisor ? git.supervisorLog : git.botLog;
	if (!existsSync(path)) throw new Error(`no log yet at ${path}`);
	console.log(tail(path, Number(values.lines) || 40));
}

export async function forum(args: string[]) {
	const mode = forumModes.find((m) => m === args[0]);
	if (!mode || args.length !== 1) {
		console.error(`usage: pnpm smoke forum ${forumModes.join("|")}`);
		console.error(
			"ok signs people in; expired makes /api/me answer 401, refused 403, and down drops the token and /api/me requests.",
		);
		process.exitCode = 2;
		return;
	}
	const res = await control()
		.forum.$post({ json: { mode } }, timeout(3000))
		.catch(() => undefined);
	if (!res?.ok) throw new Error("no run with the fake forum is up");
	console.log(`fake forum mode: ${mode}`);
}

export async function milpac(args: string[]) {
	const [discordId, rawState] = args;
	const state = milpacStates.find((s) => s === rawState);
	if (!discordId || !/^\d+$/.test(discordId) || !state || args.length !== 2) {
		console.error(
			`usage: pnpm smoke milpac <discord-id> ${milpacStates.join("|")}`,
		);
		process.exitCode = 2;
		return;
	}
	const res = await control()
		.milpac.$post({ json: { discordId, state } }, timeout(3000))
		.catch(() => undefined);
	if (!res) throw new Error("no smoke run is up");
	if (res.status === 409)
		throw new Error(
			"the run has no 7Cav API stand-in, since --env set CAV_API_BASE_URL",
		);
	if (!res.ok) throw new Error(`the run answered ${res.status}`);
	console.log(`milpac for ${discordId}: ${state}`);
}
