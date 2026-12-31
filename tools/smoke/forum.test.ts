import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { type TestContext, test } from "node:test";
import { serve } from "@hono/node-server";
import type { PanelConfig } from "../../src/env.ts";
import { forumClient, inGroups, newSignin } from "../../src/panel/auth.ts";
import {
	adminGroupId,
	fakeClientId,
	fakeClientSecret,
	fakeForum,
	foxholeGroupId,
} from "./forum.ts";

const baseUrl = "http://localhost:8080";

// The fake on a real socket, since down drops the connection, and the
// panel's own forum client pointed at it.
async function start(t: TestContext, panelBaseUrl = baseUrl) {
	const forum = fakeForum({
		redirectUri: `${baseUrl}/auth/callback`,
		log: () => {},
	});
	const origin = await new Promise<string>((resolve) => {
		const server = serve(
			{ fetch: forum.app.fetch, port: 0, hostname: "127.0.0.1" },
			(info: AddressInfo) => resolve(`http://127.0.0.1:${info.port}`),
		);
		t.after(() => server.close());
	});
	const config: PanelConfig = {
		host: undefined,
		port: 8080,
		baseUrl: panelBaseUrl,
		clientId: fakeClientId,
		clientSecret: fakeClientSecret,
		authorizeUrl: `${origin}/oauth2/authorize`,
		tokenUrl: `${origin}/api/oauth2/token`,
		userinfoUrl: `${origin}/api/me`,
		adminGroupIds: [adminGroupId],
	};
	const client = forumClient(config, fetch);

	// Opens the consent page as a browser would, picks the persona, and
	// returns where the forum sends the browser back.
	async function consent(verifier: string, persona: string) {
		const authorize = new URL(client.authorizeUrl("the-state", verifier));
		const page = await fetch(authorize);
		assert.equal(page.status, 200, await page.text());
		const form = new URLSearchParams(authorize.searchParams);
		form.set("persona", persona);
		const res = await fetch(`${origin}/oauth2/authorize`, {
			method: "POST",
			body: form,
			redirect: "manual",
		});
		assert.equal(res.status, 303);
		return new URL(res.headers.get("location") ?? "");
	}

	async function codeFor(verifier: string, persona = "admin") {
		const code = (await consent(verifier, persona)).searchParams.get("code");
		assert.ok(code);
		return code;
	}

	async function signIn(persona: string) {
		const { verifier } = newSignin();
		const exchanged = await client.exchange(
			await codeFor(verifier, persona),
			verifier,
		);
		assert.ok("token" in exchanged, JSON.stringify(exchanged));
		return exchanged.token;
	}

	return { forum, client, consent, codeFor, signIn };
}

test("each persona signs in with the access its groups give", async (t) => {
	const { client, consent, signIn } = await start(t);
	for (const [persona, admin, foxhole] of [
		["admin", true, false],
		["foxhole", false, true],
		["member", false, false],
	] as const) {
		const check = await client.groupCheck(await signIn(persona));
		assert.equal(check.outcome, "passed", persona);
		assert.ok(check.outcome === "passed");
		assert.equal(inGroups(check.user, [adminGroupId]), admin, persona);
		assert.equal(inGroups(check.user, [foxholeGroupId]), foxhole, persona);
	}
	const back = await consent(newSignin().verifier, "admin");
	assert.equal(back.origin + back.pathname, `${baseUrl}/auth/callback`);
	assert.equal(back.searchParams.get("state"), "the-state");
});

test("a redirect URI other than the registered one is refused", async (t) => {
	const { client } = await start(t, "http://localhost");
	const res = await fetch(client.authorizeUrl("the-state", "verifier"));
	await res.body?.cancel();
	assert.equal(res.status, 400);
});

test("a code needs its PKCE verifier and works once", async (t) => {
	const { client, codeFor } = await start(t);
	const { verifier } = newSignin();

	const wrong = await client.exchange(
		await codeFor(verifier),
		newSignin().verifier,
	);
	assert.deepEqual(wrong, { refused: 400 });

	const code = await codeFor(verifier);
	assert.ok("token" in (await client.exchange(code, verifier)));
	assert.deepEqual(await client.exchange(code, verifier), { refused: 400 });
});

test("each mode answers the group check as the forum state it names", async (t) => {
	const { forum, client, codeFor, signIn } = await start(t);
	const token = await signIn("admin");

	for (const [mode, outcome] of [
		["expired", "expired"],
		["refused", "refused"],
		["ok", "passed"],
	] as const) {
		forum.setMode(mode);
		assert.equal((await client.groupCheck(token)).outcome, outcome, mode);
	}

	// No answer at all, so the panel's fetch throws rather than reads a status.
	const { verifier } = newSignin();
	const code = await codeFor(verifier);
	forum.setMode("down");
	const check = await client.groupCheck(token);
	assert.ok(check.outcome === "unavailable" && check.err instanceof Error);
	const exchanged = await client.exchange(code, verifier);
	assert.ok(
		"unavailable" in exchanged && exchanged.unavailable instanceof Error,
	);
});
