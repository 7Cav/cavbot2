import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { type } from "arktype";
import { isNull } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { csrf } from "hono/csrf";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { validator } from "hono/validator";
import type { Database } from "../db/index.ts";
import { recordings } from "../db/schema.ts";
import type { PanelConfig } from "../env.ts";
import {
	foxholeGroupChanges,
	readFoxholeGroup,
	saveFoxholeGroup,
} from "../foxhole/store.ts";
import {
	joinersGroupChanges,
	readJoinersGroups,
	saveJoinersGroups,
} from "../joinersGroups.ts";
import { log } from "../log.ts";
import type { Section } from "../metrics/core.ts";
import type { readJoinerMembers } from "../metrics/discord.ts";
import { buildJoiners, joinerWeek } from "../metrics/joiners.ts";
import { buildReport } from "../metrics/report.ts";
import { readJoinerRows, readReportRows } from "../metrics/store.ts";
import {
	rankRoleChanges,
	ranks,
	readRankLadder,
	saveRankRoles,
} from "../rankLadder.ts";
import {
	aoRoles,
	immuneRoles,
	type RoleSet,
	readRoleSet,
	recordingRoles,
	saveRoleSet,
} from "../roleSet.ts";
import type { Hubs } from "../tempVoice/hubs.ts";
import type { TempVoice } from "../tempVoice/runtime.ts";
import {
	cookieOptions,
	createSessions,
	editor,
	type ForumUser,
	forumClient,
	inGroups,
	newSignin,
	returnPath,
	type Session,
	sessionCookie,
	signinCookie,
} from "./auth.ts";
import { json } from "./body.ts";
import { type FoxholeDeps, foxholeApi } from "./foxhole.ts";
import { hubsApi } from "./hubs.ts";
import {
	discordAccount,
	type RecordingsDeps,
	recordingsApi,
	sharedApi,
} from "./recordings.ts";
import {
	addedAndRemoved,
	eligibleOf,
	pickerRoles,
	type Role,
	roleNames,
	roleSetView,
} from "./roles.ts";

// The panel (GLOSSARY.md): the bot's web UI, served from the bot's process.
// The bot serves the client that web/ builds, a JSON API under /api, and
// the sign-in's redirects under /auth.

export type PanelDeps = {
	config: PanelConfig;
	db: Database;
	// The guild's roles, or undefined while the guild is unavailable.
	roles: () => Role[] | undefined;
	// False while the gateway connection is down and the roles may be old.
	connected: () => boolean;
	// Each member's role IDs, or undefined until the member list is complete.
	members: () => string[][] | undefined;
	// The Metrics page's sections, or undefined while the guild is unavailable.
	sections: () => Section[] | undefined;
	joiners: typeof readJoinerMembers;
	foxhole: FoxholeDeps;
	hubs: Hubs;
	recordings: RecordingsDeps;
	// The spawned channels, whose owners follow the rank roles.
	voice: Pick<TempVoice, "applyRankRoles">;
	version: string;
	fetch?: typeof fetch;
	now?: () => number;
	// The client's build. Tests pass their own.
	webDir?: string;
};

// Why the sign-in page shows: a session that ended, or a sign-in that
// didn't finish. The client words each one.
export type Cause =
	| "expired"
	| "refused"
	| "signed-out"
	| "unfinished"
	| "not-started"
	| "too-slow"
	| "mismatch"
	| "no-code"
	| "forum"
	| "fault";

export type PanelEnv = { Variables: { session: Session } };

const maxBody = 1 << 20;
const webDist = join(import.meta.dirname, "../../web/dist");

const SaveBody = type({ version: "number.integer >= 0", roleIds: "string[]" });
const RankRolesBody = type({
	version: "number.integer >= 0",
	ranks: { "[string]": "string" },
	discharged: "string | null",
	// The drop count the admin confirmed. Absent until they confirm one.
	"confirmed?": "number | null",
});
// Postgres's integer tops out at 2^31 - 1.
const FoxholeGroupBody = type({
	version: "number.integer >= 0",
	groupId: "0 < number.integer <= 2147483647",
});
const JoinersGroupsBody = type({
	version: "number.integer >= 0",
	groupIds: "(0 < number.integer <= 2147483647)[]",
});

const ladderPlace = (field: string) => {
	const i = ranks.findIndex((r) => r === field);
	return i < 0 ? ranks.length : i;
};

const signinUrl = (cause?: Cause, next = "") => {
	const q = new URLSearchParams();
	if (cause) q.set("cause", cause);
	if (next && next !== "/") q.set("next", next);
	return q.size ? `/signin?${q}` : "/signin";
};

type Sessions = ReturnType<typeof createSessions>;
type Forum = ReturnType<typeof forumClient>;

// What the user's forum groups open: every page for a panel admin, the
// Foxhole page for a Foxhole manager, and the Joiners page for a member of a
// Joiners group. The groups are read each time, so a save applies from the next
// request.
async function accessOf(deps: PanelDeps, user: ForumUser) {
	const [{ groupId }, joiners] = await Promise.all([
		readFoxholeGroup(deps.db),
		readJoinersGroups(deps.db),
	]);
	return {
		admin: inGroups(user, deps.config.adminGroupIds),
		foxholeManager: inGroups(user, [groupId]),
		joinersViewer: inGroups(user, joiners.groupIds),
	};
}

// The JSON API the client calls, mounted at /api.
function panelApi(deps: PanelDeps, sessions: Sessions, forum: Forum) {
	const { config, db } = deps;
	const forumUrl = new URL(config.authorizeUrl).origin;

	// The gate of every API call but /frame: a live session, and a group
	// check that passes on this request. The check decides what the session
	// opens but never ends it. A 401 tells the client to sign in again.
	const withSession = createMiddleware<PanelEnv>(async (c, next) => {
		const id = getCookie(c, sessionCookie, cookieOptions.prefix);
		const found = id ? sessions.get(id) : undefined;
		if (!id || !found) return c.json({}, 401);
		if (found === "expired") {
			log.info("panel_session_ended", { reason: "expired" });
			deleteCookie(c, sessionCookie, cookieOptions);
			return c.json({ cause: "expired" satisfies Cause }, 401);
		}
		const check = await forum.groupCheck(found.accessToken);
		if (check.outcome === "unavailable") {
			log.warn("panel_group_check_unavailable", {
				username: found.user.username,
				err: check.err,
			});
			return c.json({}, 502);
		}
		if (check.outcome !== "passed") {
			sessions.end(id);
			log.info("panel_session_ended", {
				reason: check.outcome,
				username: found.user.username,
				forum_user_id: found.user.user_id,
			});
			deleteCookie(c, sessionCookie, cookieOptions);
			return c.json({ cause: check.outcome satisfies Cause }, 401);
		}
		Object.assign(found, {
			user: check.user,
			...(await accessOf(deps, check.user)),
		});
		c.set("session", found);
		await next();
	});

	// Calls for the sessions `allowed` admits. Anyone else gets a 403, and
	// the call does nothing.
	const only = (allowed: (session: Session) => boolean) =>
		createMiddleware<PanelEnv>(async (c, next) => {
			const { session } = c.var;
			if (allowed(session)) return next();
			if (c.req.method !== "GET")
				log.info("panel_save_refused", {
					path: c.req.path,
					username: session.user.username,
					forum_user_id: session.user.user_id,
				});
			return c.json({}, 403);
		});
	const adminOnly = only((s) => s.admin);
	// A panel admin can do everything a Foxhole manager can.
	const foxholeOrAdmin = only((s) => s.admin || s.foxholeManager);
	const joinersOrAdmin = only((s) => s.admin || s.joinersViewer);

	// The Settings page as the client shows it.
	async function settingsView(roles: Role[]) {
		const nameOf = roleNames(roles);
		const [
			immune,
			recording,
			rank,
			rankChanges,
			ao,
			foxhole,
			foxholeChanges,
			joiners,
			joinersChanges,
		] = await Promise.all([
			roleSetView(db, immuneRoles, nameOf),
			roleSetView(db, recordingRoles, nameOf),
			readRankLadder(db),
			rankRoleChanges(db),
			roleSetView(db, aoRoles, nameOf),
			readFoxholeGroup(db),
			foxholeGroupChanges(db),
			readJoinersGroups(db),
			joinersGroupChanges(db),
		]);
		const { roles: ladder } = rank.ladder;
		const roleName = (id: unknown) =>
			typeof id === "string" ? nameOf(id) : null;
		const groupOf = (id: unknown) => (typeof id === "number" ? id : null);
		const members = deps.members();
		const holders: Record<string, number> = {};
		for (const id of members?.flat() ?? [])
			holders[id] = (holders[id] ?? 0) + 1;
		return {
			connected: deps.connected(),
			version: immune.version,
			immune: immune.roleIds,
			changes: immune.changes,
			...pickerRoles(roles, [
				...immune.roleIds,
				...recording.roleIds,
				...ao.roleIds,
				...Object.values(ladder.ranks),
				...(ladder.discharged ? [ladder.discharged] : []),
			]),
			// How many members hold each role, or null until the member list
			// is complete.
			holders: members ? holders : null,
			rankRoles: {
				version: rank.version,
				ranks: ranks.map((r) => ({ rank: r, roleId: ladder.ranks[r] ?? null })),
				discharged: ladder.discharged,
				changes: rankChanges.map((c) => ({
					id: c.id,
					by: c.forumUsername,
					at: c.at.toISOString(),
					// In ladder order, the Discharged role last. Postgres keeps a
					// jsonb object's keys in its own order.
					fields: Object.entries(c.diff)
						.map(([field, change]) => ({
							field,
							before: roleName(change.before),
							after: roleName(change.after),
						}))
						.sort((a, b) => ladderPlace(a.field) - ladderPlace(b.field)),
				})),
			},
			recordingRoles: recording,
			aoRoles: ao,
			foxholeGroup: {
				...foxhole,
				changes: foxholeChanges.map((c) => ({
					id: c.id,
					by: c.forumUsername,
					at: c.at.toISOString(),
					before: groupOf(c.diff.foxhole_group?.before),
					after: groupOf(c.diff.foxhole_group?.after),
				})),
			},
			joinersGroups: {
				...joiners,
				changes: joinersChanges.map((c) => ({
					id: c.id,
					by: c.forumUsername,
					at: c.at.toISOString(),
					...addedAndRemoved(c.diff.joiners_groups),
				})),
			},
		};
	}

	const refused = (form: string, refusal: string, session: Session) =>
		log.info("panel_save_refused", {
			form,
			refusal,
			username: session.user.username,
			forum_user_id: session.user.user_id,
		});

	async function saveRoles(
		c: Context<PanelEnv>,
		set: RoleSet,
		form: string,
		posted: typeof SaveBody.infer,
	) {
		const roles = deps.roles();
		if (!roles) return c.json({}, 503);
		const by = editor(c.var.session);
		const result = await saveRoleSet(db, set, posted, eligibleOf(roles), by);
		if ("refused" in result) {
			refused(form, result.refused, c.var.session);
			return c.json(
				{ refused: result.refused },
				result.refused === "stale" ? 409 : 422,
			);
		}
		log.info(`panel_${set.action}_saved`, {
			role_ids: posted.roleIds.join(","),
			username: by.forumUsername,
			forum_user_id: by.forumUserId,
		});
		return c.json({ saved: result.saved }, 200);
	}

	return (
		new Hono<PanelEnv>()
			// What every page's rail shows, signed in or not. A deploy reads the
			// version and connected here to see that the new release is on the
			// gateway, since the panel listens before the bot logs in.
			.get("/frame", (c) =>
				c.json({
					version: deps.version,
					forumUrl,
					connected: deps.connected(),
				}),
			)
			.get("/session", withSession, (c) =>
				c.json({
					username: c.var.session.user.username,
					admin: c.var.session.admin,
					foxholeManager: c.var.session.foxholeManager,
					joinersViewer: c.var.session.joinersViewer,
				}),
			)
			.get("/settings", withSession, adminOnly, async (c) => {
				const roles = deps.roles();
				if (!roles) return c.json({}, 503);
				return c.json(await settingsView(roles), 200);
			})
			.put(
				"/immune-roles",
				withSession,
				adminOnly,
				validator("json", (value, c) => {
					const body = SaveBody(value);
					return body instanceof type.errors ? c.json({}, 400) : body;
				}),
				(c) => saveRoles(c, immuneRoles, "warnings", c.req.valid("json")),
			)
			.put(
				"/rank-roles",
				withSession,
				adminOnly,
				validator("json", (value, c) => {
					const body = RankRolesBody(value);
					return body instanceof type.errors ? c.json({}, 400) : body;
				}),
				async (c) => {
					const roles = deps.roles();
					if (!roles) return c.json({}, 503);
					const by = editor(c.var.session);
					const result = await saveRankRoles(
						db,
						c.req.valid("json"),
						{ eligible: eligibleOf(roles), members: deps.members() },
						by,
					);
					if ("refused" in result) {
						refused("rank-roles", result.refused, c.var.session);
						return c.json(
							{ refused: result.refused },
							result.refused === "stale" ? 409 : 422,
						);
					}
					if ("dropped" in result)
						return c.json({ dropped: result.dropped }, 200);
					const { ladder } = await readRankLadder(db);
					// The new owners stand at once, and their notices follow.
					void deps.voice.applyRankRoles(ladder);
					log.info("panel_rank_roles_saved", {
						version: result.saved,
						username: by.forumUsername,
						forum_user_id: by.forumUserId,
					});
					return c.json({ saved: result.saved }, 200);
				},
			)
			.put(
				"/foxhole-group",
				withSession,
				adminOnly,
				validator("json", (value, c) => {
					const body = FoxholeGroupBody(value);
					return body instanceof type.errors ? c.json({}, 400) : body;
				}),
				async (c) => {
					const posted = c.req.valid("json");
					const by = editor(c.var.session);
					const result = await saveFoxholeGroup(db, posted, by);
					if ("refused" in result) {
						refused("foxhole-group", result.refused, c.var.session);
						return c.json(
							{ refused: result.refused },
							result.refused === "stale" ? 409 : 422,
						);
					}
					log.info("panel_foxhole_group_saved", {
						group_id: posted.groupId,
						username: by.forumUsername,
						forum_user_id: by.forumUserId,
					});
					return c.json({ saved: result.saved }, 200);
				},
			)
			.get("/metrics", withSession, adminOnly, async (c) => {
				const sections = deps.sections();
				if (!sections) return c.json({}, 503);
				const now = Date.now();
				const rows = await readReportRows(db, now);
				return c.json(buildReport({ now, sections, ...rows }), 200);
			})
			.put("/ao-roles", withSession, adminOnly, json(SaveBody), (c) =>
				saveRoles(c, aoRoles, "ao-roles", c.req.valid("json")),
			)
			.put("/recording-roles", withSession, adminOnly, json(SaveBody), (c) =>
				saveRoles(c, recordingRoles, "recording-roles", c.req.valid("json")),
			)
			.put(
				"/joiners-groups",
				withSession,
				adminOnly,
				json(JoinersGroupsBody),
				async (c) => {
					const posted = c.req.valid("json");
					const by = editor(c.var.session);
					const result = await saveJoinersGroups(db, posted, by);
					if ("refused" in result) {
						refused("joiners-groups", result.refused, c.var.session);
						return c.json(
							{ refused: result.refused },
							result.refused === "stale" ? 409 : 422,
						);
					}
					log.info("panel_joiners_groups_saved", {
						group_ids: posted.groupIds.join(","),
						username: by.forumUsername,
						forum_user_id: by.forumUserId,
					});
					return c.json({ saved: result.saved }, 200);
				},
			)
			// Every figure needs the member list, so a partial one answers 503 with
			// its progress, and the client asks again.
			.get(
				"/joiners",
				withSession,
				joinersOrAdmin,
				validator("query", ({ week }) => ({
					week: typeof week === "string" ? week : undefined,
				})),
				async (c) => {
					const list = deps.joiners();
					if (list.status !== "complete")
						return c.json({ memberList: list }, 503);
					const roles = deps.roles();
					if (!roles)
						return c.json(
							{
								memberList: { status: "no_guild" as const, connected: false },
							},
							503,
						);
					const now = Date.now();
					const [rows, stored, { ladder }] = await Promise.all([
						readJoinerRows(db, now),
						readRoleSet(db, aoRoles),
						readRankLadder(db),
					]);
					const report = buildJoiners({
						now,
						week: joinerWeek(c.req.valid("query").week, now),
						...rows,
						members: list.members,
						// A stored role the server no longer has gets no row.
						aoRoles: pickerRoles(roles, []).choices.filter((r) =>
							stored.roleIds.includes(r.id),
						),
						rankRoles: Object.values(ladder.roles.ranks),
					});
					return c.json({ connected: list.connected, ...report }, 200);
				},
			)
			.route(
				"/foxhole",
				foxholeApi(db, deps.foxhole, withSession, foxholeOrAdmin),
			)
			.route("/hubs", hubsApi(deps, withSession, adminOnly))
			.route(
				"/recordings",
				recordingsApi(db, deps.recordings, withSession, deps.now ?? Date.now),
			)
			.route("/shared", sharedApi(db, deps.recordings))
	);
}

// What the client's typed calls read (web/src/api.ts).
export type PanelApi = ReturnType<typeof panelApi>;

export function panelApp(deps: PanelDeps) {
	const { config, db } = deps;
	const sessions = createSessions(deps.now ?? Date.now);
	const forum = forumClient(config, deps.fetch ?? fetch);

	const app = new Hono<PanelEnv>();

	// The sign-in forms carry no token, so the panel refuses any form another
	// site sent. A JSON call from another site needs CORS, which the panel
	// never grants, and the session cookie is SameSite=Lax.
	app.use(csrf({ origin: config.baseUrl }), bodyLimit({ maxSize: maxBody }));

	app.route("/api", panelApi(deps, sessions, forum));
	app.all("/api/*", (c) => c.json({}, 404));

	// A deploy waits while this says true
	// (.github/scripts/wait-for-recordings.sh). It needs no sign-in, so it names
	// no channel and no member. A recording a restart cut short counts until the
	// next start closes it.
	app.get("/recording-status", async (c) => {
		c.header("Cache-Control", "no-store");
		try {
			const open = await db.$count(recordings, isNull(recordings.stoppedAt));
			return c.json({ recording: open > 0 });
		} catch (err) {
			log.error("panel_request_failed", { path: c.req.path, err });
			// An error status, so the script's curl tries again.
			return c.json({}, 503);
		}
	});

	app.post("/auth/start", async (c) => {
		const form = new URLSearchParams(await c.req.text());
		const next = returnPath(form.get("next") ?? "");
		const { state, verifier } = newSignin();
		const id = sessions.addPending({ state, verifier, next });
		if (!id) {
			log.warn("panel_signin_refused", { reason: "too_many_pending" });
			return c.text(
				"too many sign-ins in progress, try again in a few minutes",
				503,
			);
		}
		setCookie(c, signinCookie, id, cookieOptions);
		return c.redirect(forum.authorizeUrl(state, verifier), 303);
	});

	// The one GET that creates state. The state the pending sign-in holds
	// defends it. Every way out but success lands on the sign-in page.
	app.get("/auth/callback", async (c) => {
		const id = getCookie(c, signinCookie, cookieOptions.prefix);
		deleteCookie(c, signinCookie, cookieOptions);
		const back = (cause: Cause | undefined, next?: string) =>
			c.redirect(signinUrl(cause, next), 303);
		const unfinished = (failure: Cause, next?: string) => {
			log.info("panel_signin_unfinished", { failure });
			return back(failure, next);
		};
		const forumDown = (next: string, err: unknown) => {
			log.warn("panel_signin_forum_unavailable", { err });
			return back("forum", next);
		};

		if (!id) return unfinished("not-started");
		const pending = sessions.takePending(id);
		if (!pending) return unfinished("too-slow");
		const state = c.req.query("state");
		if (!state || state !== pending.state) {
			log.warn("panel_signin_state_mismatch");
			return back("mismatch", pending.next);
		}
		const error = c.req.query("error");
		if (error) {
			// Deny on the forum's consent page, or the forum refused.
			log.info("panel_signin_unfinished", { forum_error: error });
			return back("unfinished", pending.next);
		}
		const code = c.req.query("code");
		if (!code) return unfinished("no-code", pending.next);

		const exchange = await forum.exchange(code, pending.verifier);
		if ("refused" in exchange) {
			log.warn("panel_signin_refused", { status: exchange.refused });
			return back(undefined, pending.next);
		}
		if ("unavailable" in exchange)
			return forumDown(pending.next, exchange.unavailable);

		const check = await forum.groupCheck(exchange.token);
		if (check.outcome === "unavailable")
			return forumDown(pending.next, check.err);
		if (check.outcome !== "passed") {
			log.info("panel_signin_refused", { cause: check.outcome });
			return back(check.outcome, pending.next);
		}
		const access = await accessOf(deps, check.user);
		const sessionId = sessions.add({
			accessToken: exchange.token,
			user: check.user,
			...access,
			// The sign-in does not wait for it.
			discord: discordAccount(deps.recordings, check.user),
		});
		log.info("panel_sign_in", {
			username: check.user.username,
			forum_user_id: check.user.user_id,
			panel_admin: access.admin,
			foxhole_manager: access.foxholeManager,
			joiners_viewer: access.joinersViewer,
		});
		setCookie(c, sessionCookie, sessionId, cookieOptions);
		return c.redirect(pending.next, 303);
	});

	// No group check first, so a user the forum no longer admits can still
	// sign out.
	app.post("/auth/signout", (c) => {
		const id = getCookie(c, sessionCookie, cookieOptions.prefix);
		if (id) {
			const session = sessions.get(id);
			sessions.end(id);
			if (typeof session === "object")
				log.info("panel_session_ended", {
					reason: "sign-out",
					username: session.user.username,
					forum_user_id: session.user.user_id,
				});
		}
		deleteCookie(c, sessionCookie, cookieOptions);
		return c.redirect(signinUrl("signed-out"), 303);
	});

	// The client's build. The image always has one. A checkout that hasn't
	// run `pnpm build` answers every page with a note instead.
	const webDir = deps.webDir ?? webDist;
	const shellPath = join(webDir, "index.html");
	if (existsSync(shellPath)) {
		const shell = readFileSync(shellPath, "utf8");
		// Vite names each asset by its content hash, so a browser keeps it
		// until a release changes it.
		// serveStatic's onFound runs after the response exists, so the
		// header goes on first.
		app.get(
			"/assets/*",
			async (c, next) => {
				c.header("Cache-Control", "public, max-age=31536000, immutable");
				await next();
			},
			serveStatic({ root: webDir }),
			// An asset an older release named.
			(c) => c.body(null, 404),
		);
		// The favicons, at fixed names.
		app.get(
			"/icon-*",
			async (c, next) => {
				c.header("Cache-Control", "no-cache");
				await next();
			},
			serveStatic({ root: webDir }),
		);
		// Every other GET is a page, and the client routes it.
		app.get("*", (c) =>
			c.html(shell, 200, {
				"Cache-Control": "no-cache",
				"X-Frame-Options": "DENY",
			}),
		);
	} else {
		app.get("*", (c) =>
			c.text("The panel's client is not built. Run pnpm build.", 503),
		);
	}

	// Every GET has an answer above, so what is left is a method the address
	// doesn't take.
	app.notFound((c) => c.body(null, 405));

	app.onError((err, c) => {
		if (err instanceof HTTPException) return err.getResponse();
		const { pathname } = new URL(c.req.url);
		// The path alone: a callback's query holds its OAuth code.
		log.error("panel_request_failed", { path: pathname, err });
		return pathname.startsWith("/api/")
			? c.json({}, 500)
			: c.redirect(signinUrl("fault"), 303);
	});

	return app;
}

export function panelHandler(deps: PanelDeps) {
	const app = panelApp(deps);
	// hono/body-limit rebuilds a request with no Content-Length with the
	// native Request, which can't read the adapter's own, so Hono gets a clone.
	// The adapter's default fix swaps the process's global Request and
	// Response, which discord.js shares.
	return getRequestListener((req, env) => app.fetch(req.clone(), env), {
		overrideGlobalObjects: false,
	});
}

export async function startPanel(deps: PanelDeps) {
	const server = createServer(panelHandler(deps));
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(deps.config.port, deps.config.host, resolve);
	});
	log.info("panel_listening", { port: deps.config.port });
	return server;
}
