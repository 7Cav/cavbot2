import { createHash, randomBytes } from "node:crypto";
import type { HttpBindings } from "@hono/node-server";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { type Context, Hono } from "hono";
import { html } from "hono/html";
import type { ForumUser } from "../../src/panel/auth.ts";

// A stand-in for the forum's three OAuth2 endpoints, with a consent page that
// offers personas instead of a password. It checks what the forum checks: the
// client, the redirect URI char for char, a single-use code and the PKCE
// verifier. It guards nothing, as it listens on loopback only.

const registeredGroupId = 2;
// The production values of PANEL_GROUP_IDS's first entry and the Foxhole group.
export const adminGroupId = 71;
export const foxholeGroupId = 323;

export const fakeClientId = "cavbot2-smoke";
export const fakeClientSecret = "cavbot2-smoke-secret";

// What /api/me answers besides ok: a 401, a 403, or a dropped connection,
// which the panel turns into its expired, refused and unavailable pages.
// down drops the token endpoint's connection too.
export const forumModes = ["ok", "expired", "refused", "down"] as const;
export type ForumMode = (typeof forumModes)[number];

const codeLifetime = 10 * 60_000;

const personas: { key: string; label: string; user: ForumUser }[] = [
	{
		key: "admin",
		label: "Panel admin",
		user: {
			user_id: 900001,
			username: "Smoke Admin",
			user_group_id: registeredGroupId,
			secondary_group_ids: [adminGroupId],
		},
	},
	{
		key: "foxhole",
		label: "Foxhole manager",
		user: {
			user_id: 900002,
			username: "Smoke Foxhole",
			user_group_id: registeredGroupId,
			secondary_group_ids: [foxholeGroupId],
		},
	},
	{
		key: "member",
		label: "Outsider",
		user: {
			user_id: 900003,
			username: "Smoke Member",
			user_group_id: registeredGroupId,
			secondary_group_ids: [],
		},
	},
];

// The authorize parameters the consent form carries through.
const authorizeParams = [
	"response_type",
	"client_id",
	"redirect_uri",
	"state",
	"scope",
	"code_challenge",
	"code_challenge_method",
];

type Grant = {
	user: ForumUser;
	challenge: string;
	redirectUri: string;
	issued: number;
};

type ForumContext = Context<{ Bindings: HttpBindings }>;

const randomId = () => randomBytes(16).toString("base64url");
const challengeOf = (verifier: string) =>
	createHash("sha256").update(verifier).digest("base64url");

const oauthError = (c: ForumContext, status: 400 | 401 | 403, code: string) =>
	c.json({ error: code }, status);

// Only a request served by @hono/node-server has a socket to drop.
function drop(c: ForumContext) {
	c.env.incoming.socket.destroy();
	return RESPONSE_ALREADY_SENT;
}

export function fakeForum(opts: {
	redirectUri: string;
	log: (line: string) => void;
}) {
	let mode: ForumMode = "ok";
	const codes = new Map<string, Grant>();
	const tokens = new Map<string, ForumUser>();

	// Why the forum would refuse this authorize request, so a wrong
	// PANEL_BASE_URL shows here as it would against the forum.
	const problem = (v: URLSearchParams) => {
		if (v.get("response_type") !== "code") return "response_type must be code";
		if (v.get("client_id") !== fakeClientId) return "unknown client_id";
		if (v.get("redirect_uri") !== opts.redirectUri)
			return `the redirect URI ${JSON.stringify(v.get("redirect_uri"))} does not match the registered ${JSON.stringify(opts.redirectUri)}`;
		if (!v.get("state")) return "no state";
		if (v.get("code_challenge") && v.get("code_challenge_method") !== "S256")
			return "code_challenge_method must be S256";
		return undefined;
	};

	const backTo = (params: Record<string, string>) => {
		const url = new URL(opts.redirectUri);
		for (const [key, value] of Object.entries(params))
			url.searchParams.set(key, value);
		return url.href;
	};

	const app = new Hono<{ Bindings: HttpBindings }>();

	app.get("/oauth2/authorize", (c) => {
		const query = new URL(c.req.url).searchParams;
		const refused = problem(query);
		if (refused) return c.text(`fake forum: ${refused}`, 400);
		return c.html(html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fake forum sign-in</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.4; background: #000; color: #fff; }
button { display: block; width: 100%; margin: .5rem 0; padding: .75rem; font-size: 1rem; text-align: left; cursor: pointer; }
</style>
</head>
<body>
<h1>Fake forum</h1>
<p>Sign in to the cavbot2 panel as:</p>
<form method="post" action="/oauth2/authorize">
${authorizeParams.map((name) => html`<input type="hidden" name="${name}" value="${query.get(name) ?? ""}">`)}
${personas.map(({ key, label, user }) => html`<button type="submit" name="persona" value="${key}">${label}: ${user.username} (groups ${[user.user_group_id, ...user.secondary_group_ids].join(", ")})</button>`)}
<button type="submit" name="deny" value="1">Deny</button>
</form>
</body>
</html>`);
	});

	app.post("/oauth2/authorize", async (c) => {
		const form = new URLSearchParams(await c.req.text());
		const refused = problem(form);
		if (refused) return c.text(`fake forum: ${refused}`, 400);
		const state = form.get("state") ?? "";
		if (form.get("deny")) {
			opts.log("fake forum: consent denied");
			return c.redirect(backTo({ error: "access_denied", state }), 303);
		}
		const persona = personas.find((p) => p.key === form.get("persona"));
		if (!persona) return c.text("fake forum: unknown persona", 400);
		const code = randomId();
		codes.set(code, {
			user: persona.user,
			challenge: form.get("code_challenge") ?? "",
			redirectUri: opts.redirectUri,
			issued: Date.now(),
		});
		opts.log(
			`fake forum: consent given as ${persona.user.username} (${persona.label})`,
		);
		return c.redirect(backTo({ code, state }), 303);
	});

	app.post("/api/oauth2/token", async (c) => {
		if (mode === "down") return drop(c);
		const form = new URLSearchParams(await c.req.text());
		if (
			form.get("client_id") !== fakeClientId ||
			form.get("client_secret") !== fakeClientSecret
		)
			return oauthError(c, 401, "invalid_client");
		if (form.get("grant_type") !== "authorization_code")
			return oauthError(c, 400, "unsupported_grant_type");
		const code = form.get("code") ?? "";
		const grant = codes.get(code);
		codes.delete(code);
		if (
			!grant ||
			Date.now() > grant.issued + codeLifetime ||
			form.get("redirect_uri") !== grant.redirectUri ||
			(grant.challenge &&
				challengeOf(form.get("code_verifier") ?? "") !== grant.challenge)
		)
			return oauthError(c, 400, "invalid_grant");
		const token = randomId();
		tokens.set(token, grant.user);
		return c.json({
			access_token: token,
			token_type: "Bearer",
			expires_in: 3600,
			scope: "user:read user:groups",
		});
	});

	app.get("/api/me", (c) => {
		if (mode === "down") return drop(c);
		if (mode === "expired") return oauthError(c, 401, "invalid_token");
		if (mode === "refused") return oauthError(c, 403, "insufficient_scope");
		const token = /^Bearer (.+)$/.exec(
			c.req.header("Authorization") ?? "",
		)?.[1];
		const user = token && tokens.get(token);
		if (!user) return oauthError(c, 401, "invalid_token");
		return c.json({ me: user });
	});

	return {
		app,
		mode: () => mode,
		setMode(next: ForumMode) {
			mode = next;
			opts.log(`fake forum: mode set to ${next}`);
		},
	};
}
