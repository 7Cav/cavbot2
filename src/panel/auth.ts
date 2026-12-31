import { createHash, randomBytes } from "node:crypto";
import { type } from "arktype";
import type { PanelConfig } from "../env.ts";
import type { DiscordAccount } from "./recordings.ts";

// Sign-in through the forum's OAuth2, and the group check on every request
// (GLOSSARY.md: Panel session, Pending sign-in, Group check).

// Hono adds the __Host- prefix, which forces Secure and Path=/. Secure
// stays on for local runs, since browsers treat localhost as secure.
export const sessionCookie = "panel_session";
export const signinCookie = "panel_signin";
export const cookieOptions = {
	prefix: "host",
	httpOnly: true,
	sameSite: "Lax",
} as const;

// The forum's authorization code lives five minutes, so a slower callback
// would fail at the exchange anyway.
const pendingLifetime = 5 * 60_000;
// The forum's access token lives two hours, and no refresh token is kept.
const sessionLifetime = 2 * 60 * 60_000;
// Anyone can start a sign-in, so the pending ones are bounded.
const maxPending = 1000;
// nginx's default request line limit.
const maxNextLength = 8 << 10;
const forumTimeout = 10_000;

// 128 random bits, safe in a cookie as they are.
const newId = () => randomBytes(16).toString("base64url");

const ForumUser = type({
	user_id: "number",
	username: "string",
	user_group_id: "number",
	secondary_group_ids: "number[]",
});
export type ForumUser = typeof ForumUser.infer;
const Me = type({ me: ForumUser });
const Token = type({ access_token: "string" });

export type Session = {
	accessToken: string;
	signedIn: number;
	// From this request's group check.
	user: ForumUser;
	admin: boolean;
	foxholeManager: boolean;
	// In one of the Joiners groups.
	joinersViewer: boolean;
	// From the sign-in, or from a later look by the Recordings page.
	discord: Promise<DiscordAccount>;
	// When that look began.
	discordLookedAt: number;
};

type Pending = {
	state: string;
	verifier: string;
	started: number;
	// The panel address the sign-in comes back to.
	next: string;
};

// In memory, so a restart ends every session.
export function createSessions(now: () => number) {
	const pending = new Map<string, Pending>();
	const active = new Map<string, Session>();
	const prune = () => {
		const at = now();
		for (const [id, p] of pending)
			if (at >= p.started + pendingLifetime) pending.delete(id);
		for (const [id, s] of active)
			if (at >= s.signedIn + sessionLifetime) active.delete(id);
	};
	return {
		// Undefined at the cap, which only a flood reaches.
		addPending(p: Omit<Pending, "started">) {
			prune();
			if (pending.size >= maxPending) return undefined;
			const id = newId();
			pending.set(id, { ...p, started: now() });
			return id;
		},
		// Consumed whatever the callback's outcome, so it answers once.
		takePending(id: string) {
			const p = pending.get(id);
			pending.delete(id);
			return p && now() < p.started + pendingLifetime ? p : undefined;
		},
		add(s: Omit<Session, "signedIn" | "discordLookedAt">) {
			prune();
			const id = newId();
			active.set(id, { ...s, signedIn: now(), discordLookedAt: now() });
			return id;
		},
		get(id: string): Session | "expired" | undefined {
			const s = active.get(id);
			if (!s || now() < s.signedIn + sessionLifetime) return s;
			active.delete(id);
			return "expired";
		},
		end(id: string) {
			active.delete(id);
		},
	};
}

// The address a sign-in comes back to: `raw` when it is a path on the
// panel's own origin, else "/". It starts with one "/", since "//" names
// another host, and holds only printable ASCII with no "\", which a browser
// reads as "/". A fragment comes back only when it is a plain ID.
export function returnPath(raw: string) {
	if (raw.length > maxNextLength) return "/";
	const [path = "", fragment] = raw.split(/#(.*)/s);
	if (!/^\/(?!\/)[\x21-\x7e]*$/.test(path) || path.includes("\\")) return "/";
	return fragment && /^[\w-]+$/.test(fragment) ? `${path}#${fragment}` : path;
}

// The forum user a save is recorded against.
export const editor = (session: Session) => ({
	forumUserId: session.user.user_id,
	forumUsername: session.user.username,
});

// Whether the user's primary or a secondary forum group is one of these.
export const inGroups = (user: ForumUser, groupIds: readonly number[]) =>
	[user.user_group_id, ...user.secondary_group_ids].some((id) =>
		groupIds.includes(id),
	);

export type GroupCheck =
	| { outcome: "passed"; user: ForumUser }
	| { outcome: "expired" | "refused" }
	| { outcome: "unavailable"; err: unknown };

export type Exchange =
	| { token: string }
	| { refused: number }
	| { unavailable: unknown };

export function forumClient(config: PanelConfig, fetcher: typeof fetch) {
	const redirectUri = `${config.baseUrl}/auth/callback`;
	const call = (url: string, init: RequestInit) =>
		fetcher(url, { ...init, signal: AbortSignal.timeout(forumTimeout) });
	return {
		// The forum verifies PKCE when a request carries it, so the panel
		// sends it though it is a confidential client.
		authorizeUrl(state: string, verifier: string) {
			const url = new URL(config.authorizeUrl);
			for (const [key, value] of Object.entries({
				response_type: "code",
				client_id: config.clientId,
				redirect_uri: redirectUri,
				scope: "user:read user:groups",
				state,
				code_challenge: createHash("sha256")
					.update(verifier)
					.digest("base64url"),
				code_challenge_method: "S256",
			}))
				url.searchParams.set(key, value);
			return url.href;
		},

		// The forum reads the client's credentials from the body. It treats
		// HTTP Basic as a guest.
		async exchange(code: string, verifier: string): Promise<Exchange> {
			try {
				const res = await call(config.tokenUrl, {
					method: "POST",
					headers: { Accept: "application/json" },
					body: new URLSearchParams({
						grant_type: "authorization_code",
						code,
						redirect_uri: redirectUri,
						code_verifier: verifier,
						client_id: config.clientId,
						client_secret: config.clientSecret,
					}),
				});
				if (!res.ok) {
					// An unread body holds its connection.
					await res.body?.cancel();
					return res.status < 500
						? { refused: res.status }
						: { unavailable: `token answered ${res.status}` };
				}
				const body = Token(await res.json());
				if (body instanceof type.errors) return { unavailable: body.summary };
				return { token: body.access_token };
			} catch (err) {
				return { unavailable: err };
			}
		},

		// 401 is a token the forum no longer takes, 403 a forum that won't say
		// who the user is. Any other failure keeps the session.
		async groupCheck(token: string): Promise<GroupCheck> {
			try {
				const res = await call(config.userinfoUrl, {
					headers: {
						Authorization: `Bearer ${token}`,
						Accept: "application/json",
					},
				});
				if (!res.ok) {
					await res.body?.cancel();
					if (res.status === 401) return { outcome: "expired" };
					if (res.status === 403) return { outcome: "refused" };
					return {
						outcome: "unavailable",
						err: `userinfo answered ${res.status}`,
					};
				}
				const body = Me(await res.json());
				if (body instanceof type.errors)
					return { outcome: "unavailable", err: body.summary };
				return { outcome: "passed", user: body.me };
			} catch (err) {
				return { outcome: "unavailable", err };
			}
		},
	};
}

export function newSignin() {
	return { state: newId(), verifier: randomBytes(32).toString("base64url") };
}
