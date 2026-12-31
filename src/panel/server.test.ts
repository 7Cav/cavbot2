import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import type { getMilpacOwner } from "../cavApi.ts";
import type { Database } from "../db/index.ts";
import { aoRoles, changeLog, recordings } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import type { PanelConfig } from "../env.ts";
import { type Member, reportMember } from "../foxhole/core.ts";
import {
	createFoxholeRuntime,
	type FoxholeRuntime,
} from "../foxhole/runtime.ts";
import {
	readFoxholeGroup,
	readRecords,
	startReport,
	writeReport,
} from "../foxhole/store.ts";
import { log } from "../log.ts";
import { type LadderRoles, readRankLadder } from "../rankLadder.ts";
import { captureFiles, type Speaker } from "../recording/capture.ts";
import { createRecordingFiles, infoPath, mixPath } from "../recording/files.ts";
import { trackPath } from "../recording/tracks.ts";
import { immuneRoles, readRoleSet } from "../roleSet.ts";
import { createHubs, type HubChannel } from "../tempVoice/hubs.ts";
import type { ForumUser } from "./auth.ts";
import type { FoxholeDeps } from "./foxhole.ts";
import type { Role } from "./roles.ts";
import { type PanelDeps, panelHandler } from "./server.ts";

const config: PanelConfig = {
	host: undefined,
	port: 0,
	baseUrl: "https://panel.example",
	clientId: "panel",
	clientSecret: "secret",
	authorizeUrl: "https://forum.example/oauth2/authorize",
	tokenUrl: "https://forum.example/api/oauth2/token",
	userinfoUrl: "https://forum.example/api/me",
	adminGroupIds: [71],
};

const admin: ForumUser = {
	user_id: 1,
	username: "Example.R",
	user_group_id: 2,
	secondary_group_ids: [71],
};
const member: ForumUser = {
	user_id: 2,
	username: "Other.A",
	user_group_id: 2,
	secondary_group_ids: [5],
};

const roles: Role[] = [
	{
		id: "10",
		name: "Command Staff",
		color: 0xc0392b,
		position: 5,
		managed: false,
	},
	{ id: "11", name: "Moderator", color: 0, position: 3, managed: false },
	{ id: "12", name: "Server Booster", color: 0, position: 1, managed: true },
];

// The forum's OAuth2 server, as far as the panel uses it. A code is good
// once, for the verifier whose challenge its authorization carried.
function fakeForum() {
	const codes = new Map<string, { challenge: string; user: ForumUser }>();
	const f = {
		tokens: new Map<string, ForumUser>(),
		down: false,
		// The user pressing Allow on the consent page.
		approve(authorizeUrl: string, user: ForumUser) {
			const q = new URL(authorizeUrl).searchParams;
			assert.equal(q.get("code_challenge_method"), "S256");
			const code = randomUUID();
			codes.set(code, { challenge: q.get("code_challenge") ?? "", user });
			return `code=${code}&state=${q.get("state")}`;
		},
		fetch: async (input: string | URL | Request, init?: RequestInit) => {
			if (f.down) throw new TypeError("fetch failed");
			const url = String(input);
			if (url === config.tokenUrl) {
				const body = new URLSearchParams(String(init?.body));
				const grant = codes.get(body.get("code") ?? "");
				codes.delete(body.get("code") ?? "");
				const verified =
					grant &&
					body.get("client_secret") === config.clientSecret &&
					createHash("sha256")
						.update(body.get("code_verifier") ?? "")
						.digest("base64url") === grant.challenge;
				if (!verified)
					return Response.json({ error: "invalid_grant" }, { status: 400 });
				const token = randomUUID();
				f.tokens.set(token, grant.user);
				return Response.json({ access_token: token, token_type: "Bearer" });
			}
			assert.equal(url, config.userinfoUrl);
			const token = new Headers(init?.headers).get("Authorization")?.slice(7);
			const user = f.tokens.get(token ?? "");
			return user
				? Response.json({ me: user })
				: new Response(null, { status: 401 });
		},
	};
	return f;
}

// A client build: the shell and one hashed asset.
function webBuild() {
	const dir = mkdtempSync(join(tmpdir(), "panel-web-"));
	mkdirSync(join(dir, "assets"));
	writeFileSync(join(dir, "index.html"), "<!doctype html><title>shell</title>");
	writeFileSync(join(dir, "assets", "index-abc123.js"), "export {};");
	return dir;
}

const foxholeMember = (id: string, roleIds: string[]): Member => ({
	id,
	username: `user${id}`,
	globalName: null,
	nick: `Name ${id}`,
	roleIds,
});

// Discord as the Foxhole API sees it: the members, the Foxhole roles as
// ri and re, and role calls that are recorded and wait while held.
function fakeFoxhole() {
	let held: Promise<void> | undefined;
	const f = {
		list: [
			foxholeMember("1", ["ri"]),
			foxholeMember("2", ["ri", "re"]),
			foxholeMember("3", []),
		],
		complete: true,
		connected: true,
		calls: [] as string[],
		hold() {
			let release = () => {};
			held = new Promise((resolve) => {
				release = resolve;
			});
			return () => {
				held = undefined;
				release();
			};
		},
	};
	const members: FoxholeDeps["members"] = () =>
		f.complete
			? {
					status: "complete",
					connected: f.connected,
					members: new Map(f.list.map((m) => [m.id, m])),
				}
			: {
					status: "arriving",
					connected: true,
					partsReceived: 1,
					partsExpected: 3,
				};
	const call = (op: string) => async (memberId: string, roleId: string) => {
		f.calls.push(`${op} ${memberId} ${roleId}`);
		await held;
	};
	const discord = {
		roles: { add: call("add"), remove: call("remove") },
		members: () => {
			const list = members();
			return list.status === "complete" ? list.members : undefined;
		},
		roleIds: () => ({ internal: "ri", external: "re" }),
	};
	return { f, discord, members };
}

// A guild with one category and a voice channel in it.
const guildChannels = new Map<string, HubChannel>([
	["cat", { name: "Arma", type: "category", parentId: null }],
	["vc", { name: "Join Arma", type: "voice", parentId: "cat" }],
]);

const fakeHubs = (db: Database) =>
	createHubs(
		db,
		{
			guild: () => ({
				connected: true,
				maxBitrate: 96000,
				channels: guildChannels,
			}),
			create: async () => "new",
			rename: async () => {},
			delete: async () => {},
		},
		{
			applyHub: () => {},
			removeHub: () => {},
			status: () => ({
				spawned: 2,
				failure: { at: new Date(0), cause: "no_category" },
			}),
		},
	);

// `runtime` stands in for parts of the Foxhole runtime.
async function scene(
	t: TestContext,
	runtime?: (db: Database) => Partial<FoxholeRuntime>,
) {
	for (const level of ["info", "warn", "error"] as const)
		t.mock.method(log, level, () => {});
	const db = await testDatabase();
	const forum = fakeForum();
	const clock = { now: 0 };
	const foxhole = fakeFoxhole();
	// Each ladder the spawned channels were given.
	const applied: LadderRoles[] = [];
	const joiners: { list: ReturnType<PanelDeps["joiners"]> } = {
		list: { status: "complete", connected: true, members: [] },
	};
	const recordingsDir = mkdtempSync(join(tmpdir(), "panel-recordings-"));
	t.after(() => rmSync(recordingsDir, { recursive: true }));
	// What the 7Cav API answers for each forum username.
	const milpacs = new Map<string, Awaited<ReturnType<typeof getMilpacOwner>>>();
	const server = createServer(
		panelHandler({
			config,
			db,
			roles: () => roles,
			connected: () => foxhole.f.connected,
			members: () => [["10"], ["10", "11"], ["11"]],
			sections: () => [],
			joiners: () => joiners.list,
			foxhole: {
				runtime: {
					...createFoxholeRuntime(db, foxhole.discord),
					...runtime?.(db),
				},
				members: foxhole.members,
				roleIds: foxhole.discord.roleIds,
				roster: async () => "failed",
			},
			hubs: fakeHubs(db),
			recordings: {
				dir: recordingsDir,
				remove: createRecordingFiles(db, {
					dir: recordingsDir,
					mix: async () => {},
				}).remove,
				milpacOwner: async (username) => milpacs.get(username) ?? "not_found",
			},
			voice: {
				applyRankRoles: async (ladder) => {
					applied.push(ladder.roles);
				},
			},
			version: "1.2.3",
			fetch: forum.fetch,
			now: () => clock.now,
			webDir: webBuild(),
		}),
	);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	// A browser with its own cookies. Its requests are same-origin.
	const browser = () => {
		const jar = new Map<string, string>();
		const go = async (
			path: string,
			init: {
				method?: string;
				form?: Record<string, string>;
				json?: unknown;
				headers?: Record<string, string>;
			} = {},
		) => {
			const body = init.form
				? new URLSearchParams(init.form)
				: init.json === undefined
					? undefined
					: JSON.stringify(init.json);
			const res = await fetch(origin + path, {
				method: init.method ?? (body ? "POST" : "GET"),
				redirect: "manual",
				headers: {
					"Sec-Fetch-Site": "same-origin",
					...(init.json !== undefined && {
						"Content-Type": "application/json",
					}),
					...init.headers,
					Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
				},
				body,
			});
			for (const set of res.headers.getSetCookie()) {
				const [pair = ""] = set.split(";");
				const [name = "", value = ""] = pair.split("=");
				if (/Max-Age=0/.test(set)) jar.delete(name);
				else jar.set(name, value);
			}
			const bytes = Buffer.from(await res.arrayBuffer());
			const text = bytes.toString();
			return {
				status: res.status,
				location: res.headers.get("location") ?? "",
				cache: res.headers.get("cache-control") ?? "",
				headers: res.headers,
				bytes,
				text,
				json: () => JSON.parse(text),
			};
		};
		const save = (version: number, roleIds: string[]) =>
			go("/api/immune-roles", { method: "PUT", json: { version, roleIds } });
		const signIn = async (user: ForumUser, next = "/settings") => {
			const start = await go("/auth/start", { form: { next } });
			assert.equal(start.status, 303);
			assert.ok(start.location.startsWith(config.authorizeUrl));
			return go(`/auth/callback?${forum.approve(start.location, user)}`);
		};
		return { go, save, signIn };
	};
	return {
		db,
		forum,
		clock,
		browser,
		origin,
		applied,
		joiners,
		recordingsDir,
		milpacs,
		fx: foxhole.f,
	};
}

describe("the panel", () => {
	it("signs a forum user in and comes back to the page they asked for", async (t) => {
		const { browser, origin } = await scene(t);
		const b = browser();
		assert.equal((await b.go("/api/session")).status, 401);

		const back = await b.signIn(admin, "/settings?x=1");
		assert.equal(back.status, 303);
		assert.equal(back.location, "/settings?x=1");
		// A proxy may forward a form chunked, with no Content-Length.
		const chunked = await new Promise<number | undefined>((resolve, reject) => {
			const req = request(`${origin}/auth/start`, {
				method: "POST",
				headers: {
					"Sec-Fetch-Site": "same-origin",
					"Content-Type": "application/x-www-form-urlencoded",
					"Transfer-Encoding": "chunked",
				},
			});
			req.on("response", (res) => resolve(res.resume().statusCode));
			req.on("error", reject);
			req.end("next=%2Fsettings");
		});
		assert.equal(chunked, 303);
		const session = await b.go("/api/session");
		assert.deepEqual(session.json(), {
			username: admin.username,
			admin: true,
			foxholeManager: false,
			joinersViewer: false,
		});
		const ids = (await b.go("/api/settings"))
			.json()
			.choices.map((r: { id: string }) => r.id);
		// Highest first, and a managed role can't be chosen.
		assert.deepEqual(ids, ["10", "11"]);
	});

	it("refuses a callback this browser didn't start, or that it already answered", async (t) => {
		const { browser, forum } = await scene(t);
		const b = browser();
		const start = await b.go("/auth/start", { form: { next: "/settings" } });
		const approved = forum.approve(start.location, admin);

		const stranger = await browser().go(`/auth/callback?${approved}`);
		assert.equal(stranger.location, "/signin?cause=not-started");
		const forged = await b.go(
			`/auth/callback?${approved.replace(/state=.*/, "state=forged")}`,
		);
		assert.equal(forged.location, "/signin?cause=mismatch&next=%2Fsettings");
		const again = await b.go(`/auth/callback?${approved}`);
		assert.equal(again.location, "/signin?cause=not-started");
		assert.equal((await b.go("/api/session")).status, 401);
	});

	it("lets only panel admins read the settings and the metrics, or save", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(member);
		assert.deepEqual((await b.go("/api/session")).json(), {
			username: member.username,
			admin: false,
			foxholeManager: false,
			joinersViewer: false,
		});
		assert.equal((await b.go("/api/settings")).status, 403);
		assert.equal((await b.go("/api/metrics")).status, 403);
		assert.equal((await b.go("/api/hubs")).status, 403);
		assert.equal((await b.go("/api/joiners")).status, 403);
		assert.equal((await b.save(0, ["10"])).status, 403);
		const rankSave = await b.go("/api/rank-roles", {
			method: "PUT",
			json: { version: 0, ranks: {}, discharged: null, confirmed: null },
		});
		assert.equal(rankSave.status, 403);
		const groupSave = await b.go("/api/foxhole-group", {
			method: "PUT",
			json: { version: 0, groupId: 5 },
		});
		assert.equal(groupSave.status, 403);
		const aoSave = await b.go("/api/ao-roles", {
			method: "PUT",
			json: { version: 0, roleIds: ["10"] },
		});
		assert.equal(aoSave.status, 403);
		const recordingSave = await b.go("/api/recording-roles", {
			method: "PUT",
			json: { version: 0, roleIds: ["10"] },
		});
		assert.equal(recordingSave.status, 403);
		const joinersSave = await b.go("/api/joiners-groups", {
			method: "PUT",
			json: { version: 0, groupIds: [5] },
		});
		assert.equal(joinersSave.status, 403);
		const register = await b.go("/api/hubs/register", {
			json: { channelId: "vc", baseString: "Arma" },
		});
		assert.equal(register.status, 403);
		assert.deepEqual(await db.select().from(changeLog), []);
		assert.deepEqual(await readRoleSet(db, immuneRoles), {
			roleIds: [],
			version: 0,
		});
		assert.equal((await readRankLadder(db)).version, 0);
		assert.equal((await readFoxholeGroup(db)).version, 0);
	});

	it("opens the Foxhole page to the Foxhole group's members from the request after a save names it", async (t) => {
		const { browser } = await scene(t);
		const a = browser();
		const m = browser();
		await a.signIn(admin);
		await m.signIn(member);
		const saveGroup = (version: number, groupId: number) =>
			a.go("/api/foxhole-group", { method: "PUT", json: { version, groupId } });
		assert.equal((await a.go("/api/foxhole")).status, 200);
		assert.equal((await m.go("/api/foxhole")).status, 403);

		assert.deepEqual((await saveGroup(0, 5)).json(), { saved: 1 });
		assert.equal((await m.go("/api/session")).json().foxholeManager, true);
		assert.equal((await m.go("/api/foxhole")).status, 200);
		assert.equal((await m.go("/api/settings")).status, 403);

		const stale = await saveGroup(0, 7);
		assert.equal(stale.status, 409);
		assert.deepEqual(stale.json(), { refused: "stale" });
		const unchanged = await saveGroup(1, 5);
		assert.equal(unchanged.status, 422);
		assert.deepEqual(unchanged.json(), { refused: "unchanged" });
		const { foxholeGroup } = (await a.go("/api/settings")).json();
		assert.equal(foxholeGroup.groupId, 5);
		assert.deepEqual(
			foxholeGroup.changes.map((c: { before: number; after: number }) => [
				c.before,
				c.after,
			]),
			[[323, 5]],
		);
	});

	it("opens the Joiners page to a Joiners group's members from the request after a save names it", async (t) => {
		const { browser } = await scene(t);
		const a = browser();
		const m = browser();
		await a.signIn(admin);
		await m.signIn(member);
		const save = (version: number, groupIds: number[]) =>
			a.go("/api/joiners-groups", {
				method: "PUT",
				json: { version, groupIds },
			});
		assert.equal((await a.go("/api/joiners")).status, 200);

		assert.deepEqual((await save(0, [12, 5, 5])).json(), { saved: 1 });
		assert.equal((await m.go("/api/session")).json().joinersViewer, true);
		assert.equal((await m.go("/api/joiners")).status, 200);
		assert.equal((await m.go("/api/foxhole")).status, 403);

		assert.deepEqual((await save(0, [7])).json(), { refused: "stale" });
		assert.deepEqual((await save(1, [12, 5])).json(), { refused: "unchanged" });
		assert.equal((await save(1, [0])).status, 400);
		assert.deepEqual((await save(1, [12])).json(), { saved: 2 });
		assert.equal((await m.go("/api/joiners")).status, 403);
		const { joinersGroups } = (await a.go("/api/settings")).json();
		assert.deepEqual(joinersGroups.groupIds, [12]);
		assert.deepEqual(
			joinersGroups.changes.map((c: { added: string[]; removed: string[] }) => [
				c.added,
				c.removed,
			]),
			[
				[[], ["5"]],
				[["5", "12"], []],
			],
		);
	});

	it("lists the joiners by the AO roles the server still has, highest first", async (t) => {
		const { browser, db, joiners } = await scene(t);
		await db
			.insert(aoRoles)
			.values({ roleIds: ["11", "deleted", "10"], version: 1 });
		joiners.list = {
			status: "complete",
			connected: false,
			members: [
				{
					id: "1",
					displayName: "Ng.T",
					username: "tng",
					joinedAt: Date.now(),
					roleIds: ["11"],
				},
			],
		};
		const b = browser();
		await b.signIn(admin);
		const page = (await b.go("/api/joiners")).json();
		assert.equal(page.connected, false);
		assert.deepEqual(
			page.aos.map((r: { name: string; members: { id: string }[] }) => [
				r.name,
				r.members.map((m) => m.id),
			]),
			[
				["Command Staff", []],
				["Moderator", ["1"]],
			],
		);

		joiners.list = {
			status: "arriving",
			connected: true,
			partsReceived: 1,
			partsExpected: 3,
		};
		const partial = await b.go("/api/joiners");
		assert.equal(partial.status, 503);
		assert.equal(partial.json().memberList.partsReceived, 1);
	});

	it("still answers for Settings, Foxhole and the frame while the gateway connection is down, and says so", async (t) => {
		const { browser, fx } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		for (const path of ["/api/settings", "/api/foxhole", "/api/frame"])
			for (const connected of [true, false]) {
				fx.connected = connected;
				const page = await b.go(path);
				assert.equal(page.status, 200);
				assert.equal(page.json().connected, connected, path);
			}
	});

	it("refuses a save another site sent", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		// The cross-site check covers the API too, for a body of a form's
		// content type.
		const save = await b.go("/api/immune-roles", {
			method: "PUT",
			headers: { "Sec-Fetch-Site": "cross-site", "Content-Type": "text/plain" },
			json: { version: 0, roleIds: ["10"] },
		});
		assert.equal(save.status, 403);
		assert.deepEqual(await readRoleSet(db, immuneRoles), {
			roleIds: [],
			version: 0,
		});
	});

	it("saves the immune roles, and refuses a save from a stale page", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const save = await b.save(0, ["10"]);
		assert.deepEqual(save.json(), { saved: 1 });
		const [entry] = await db.select().from(changeLog);
		assert.equal(entry?.forumUserId, admin.user_id);
		const settings = (await b.go("/api/settings")).json();
		assert.equal(settings.version, 1);
		assert.deepEqual(settings.immune, ["10"]);
		assert.deepEqual(settings.changes[0].added, ["Command Staff"]);

		const stale = await b.save(0, ["11"]);
		assert.equal(stale.status, 409);
		assert.deepEqual(stale.json(), { refused: "stale" });
		assert.deepEqual(await readRoleSet(db, immuneRoles), {
			roleIds: ["10"],
			version: 1,
		});
	});

	it("saves the recording roles, and shows them with their change log", async (t) => {
		const { browser } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const save = await b.go("/api/recording-roles", {
			method: "PUT",
			json: { version: 0, roleIds: ["11"] },
		});
		assert.deepEqual(save.json(), { saved: 1 });
		const settings = (await b.go("/api/settings")).json();
		assert.deepEqual(settings.recordingRoles.roleIds, ["11"]);
		assert.deepEqual(settings.recordingRoles.changes[0].added, ["Moderator"]);
		assert.deepEqual(settings.immune, []);
	});

	it("saves the rank roles once the admin confirms the members it drops", async (t) => {
		const { browser, applied } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const put = (json: object) =>
			b.go("/api/rank-roles", { method: "PUT", json });
		const clearSgt = { version: 1, ranks: {}, discharged: null };

		// Nobody holds the role IDs in code, so the first save drops nobody.
		const first = { ranks: { SGT: "10" }, discharged: "" };
		assert.deepEqual((await put({ version: 0, ...first })).json(), {
			saved: 1,
		});
		assert.deepEqual((await put(clearSgt)).json(), {
			dropped: 2,
		});
		const sgt = { ranks: { SGT: "10" }, discharged: null };
		assert.deepEqual(applied, [sgt]);
		assert.deepEqual((await put({ ...clearSgt, confirmed: 2 })).json(), {
			saved: 2,
		});
		assert.deepEqual(applied, [sgt, { ranks: {}, discharged: null }]);

		const { rankRoles, holders } = (await b.go("/api/settings")).json();
		assert.deepEqual(holders, { "10": 2, "11": 2 });
		assert.equal(rankRoles.version, 2);
		assert.deepEqual(rankRoles.changes[0].fields, [
			{ field: "SGT", before: "Command Staff", after: null },
		]);
	});

	it("serves the client's pages, and lets a browser keep a hashed asset", async (t) => {
		const { browser } = await scene(t);
		const b = browser();
		const page = await b.go("/settings?x=1");
		assert.equal(page.status, 200);
		assert.equal(page.text, "<!doctype html><title>shell</title>");
		assert.equal(page.cache, "no-cache");
		const asset = await b.go("/assets/index-abc123.js");
		assert.equal(asset.status, 200);
		assert.match(asset.cache, /immutable/);
		assert.equal((await b.go("/assets/index-old999.js")).status, 404);
		assert.equal((await b.go("/api/nothing")).status, 404);
	});

	it("tells anyone whether a recording is running, and nothing else of it", async (t) => {
		const { browser, db } = await scene(t);
		const status = async () => {
			const res = await browser().go("/recording-status");
			assert.equal(res.cache, "no-store");
			return res.status === 200 ? res.json() : res.status;
		};
		const recording = {
			channelId: "c",
			channelName: "Arma 1",
			starterId: "s",
			starterName: "Starter",
			recorderId: "r",
		};
		await db
			.insert(recordings)
			.values({ ...recording, stoppedAt: new Date(), ended: "member" });
		assert.deepEqual(await status(), { recording: false });
		await db.insert(recordings).values(recording);
		assert.deepEqual(await status(), { recording: true });
		// A redirect would pass curl -f in the deploy's wait, which then ends.
		await db.$client.close();
		assert.equal(await status(), 503);
	});

	it("keeps the session while the forum is down, and ends it when the forum refuses the token or two hours pass", async (t) => {
		const { browser, forum, clock } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		forum.down = true;
		assert.equal((await b.go("/api/settings")).status, 502);
		forum.down = false;
		assert.equal((await b.go("/api/settings")).status, 200);

		clock.now += 2 * 60 * 60_000;
		const expired = await b.go("/api/settings");
		assert.equal(expired.status, 401);
		assert.deepEqual(expired.json(), { cause: "expired" });

		await b.signIn(admin);
		forum.tokens.clear();
		const refused = await b.go("/api/settings");
		assert.deepEqual(refused.json(), { cause: "expired" });
		assert.deepEqual((await b.go("/api/settings")).json(), {});
	});
});

describe("the Foxhole API", () => {
	type Browser = ReturnType<Awaited<ReturnType<typeof scene>>["browser"]>;
	const post = (b: Browser, path: string, json: unknown) =>
		b.go(`/api/foxhole/${path}`, { json });

	// The page once no action is running.
	async function settled(b: Browser) {
		for (let i = 0; i < 200; i++) {
			const page = (await b.go("/api/foxhole")).json();
			if (page.running === null) return page;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		assert.fail("the action never ended");
	}

	it("refuses a write from someone who is neither a Foxhole manager nor a panel admin", async (t) => {
		const { browser, db, fx } = await scene(t);
		const b = browser();
		await b.signIn(member);
		const approval = await post(b, "approvals", {
			op: "approve",
			memberIds: ["1"],
		});
		assert.equal(approval.status, 403);
		const action = await post(b, "actions", {
			kind: "purge",
			scope: "internal",
			pairs: [{ id: "1", role: "internal" }],
		});
		assert.equal(action.status, 403);
		assert.deepEqual(fx.calls, []);
		assert.equal((await readRecords(db)).size, 0);
	});

	it("saves a note over the note the page loaded, and says when clearing it takes the member off the page", async (t) => {
		const { browser, fx } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const put = (before: string, note: string) =>
			b.go("/api/foxhole/notes/1", { method: "PUT", json: { before, note } });

		assert.deepEqual((await put("", "Artillery")).json(), {
			saved: "Artillery",
			offPage: false,
		});
		const stale = await put("", "Logi");
		assert.equal(stale.status, 409);
		assert.deepEqual(stale.json(), { refused: "stale" });

		fx.list[0] = foxholeMember("1", []);
		assert.deepEqual((await put("Artillery", "")).json(), {
			saved: "",
			offPage: true,
		});
	});

	it("approves the selected holders and answers with those it skipped", async (t) => {
		const { browser } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const approve = (memberIds: string[]) =>
			post(b, "approvals", { op: "approve", memberIds });

		assert.deepEqual((await approve(["1", "3"])).json(), { skipped: ["3"] });
		const again = await approve(["1"]);
		assert.equal(again.status, 409);
		assert.deepEqual(again.json(), { refused: "nobody-to-change" });
		const { holders } = (await b.go("/api/foxhole")).json();
		assert.deepEqual(
			holders.map((h: { id: string; approved: string[] }) => [
				h.id,
				h.approved,
			]),
			[
				["1", ["internal"]],
				["2", []],
			],
		);
	});

	it("changes only the posted members its re-plan still holds", async (t) => {
		const { browser, fx } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		// 2 holds Internal but wasn't posted, and 3 holds nothing.
		const confirm = await post(b, "actions", {
			kind: "purge",
			scope: "internal",
			pairs: [
				{ id: "1", role: "internal" },
				{ id: "3", role: "internal" },
			],
		});
		assert.equal(confirm.status, 200);
		const { latestReport } = await settled(b);
		assert.equal(latestReport.id, confirm.json().started);
		assert.equal(latestReport.outcome, "done");
		assert.deepEqual(fx.calls, ["remove 1 ri"]);
	});

	it("refuses a Confirm that changes nobody or comes while an action runs, and a Stop from a stale page", async (t) => {
		const { browser, fx } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const nobody = await post(b, "actions", {
			kind: "removal",
			role: "internal",
			memberIds: ["3"],
		});
		assert.equal(nobody.status, 409);
		assert.deepEqual(nobody.json(), { refused: "nobody-to-change" });

		const release = fx.hold();
		const first = await post(b, "actions", {
			kind: "purge",
			scope: "both",
			pairs: [
				{ id: "2", role: "external" },
				{ id: "1", role: "internal" },
				{ id: "2", role: "internal" },
			],
		});
		const reportId = first.json().started;
		const second = await post(b, "actions", {
			kind: "add",
			role: "external",
			memberIds: ["1"],
		});
		assert.equal(second.status, 409);
		assert.deepEqual(second.json(), { refused: "running" });

		const stale = await post(b, "stop", { reportId: reportId - 1 });
		assert.equal(stale.status, 409);
		assert.deepEqual(stale.json(), { refused: "stale" });
		assert.equal((await post(b, "stop", { reportId })).status, 200);
		release();
		const { latestReport } = await settled(b);
		assert.equal(latestReport.outcome, "stopped");
		assert.equal(latestReport.stoppedBy, admin.username);
		assert.equal(fx.calls.length, 1);
	});

	it("offers a stopped purge's missed roles to a Retry after a newer action", async (t) => {
		const { browser, fx } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const release = fx.hold();
		const purge = await post(b, "actions", {
			kind: "purge",
			scope: "both",
			pairs: [
				{ id: "2", role: "external" },
				{ id: "1", role: "internal" },
				{ id: "2", role: "internal" },
			],
		});
		const reportId = purge.json().started;
		await post(b, "stop", { reportId });
		release();
		await settled(b);
		const add = await post(b, "actions", {
			kind: "add",
			role: "external",
			memberIds: ["3"],
		});
		assert.equal(add.status, 200);

		const { latestReport, log } = await settled(b);
		assert.equal(latestReport.id, add.json().started);
		const entry = log.find((e: { id: number }) => e.id === reportId);
		assert.deepEqual(
			entry.members.map((m: { id: string; role: string; result: string }) => [
				m.id,
				m.role,
				m.result,
			]),
			[
				["2", "external", "changed"],
				["1", "internal", "pending"],
				["2", "internal", "pending"],
			],
		);
		assert.deepEqual(entry.retry, {
			kind: "purge",
			scope: "both",
			pairs: [
				{ id: "1", role: "internal" },
				{ id: "2", role: "internal" },
			],
		});
	});

	it("keeps a stopped roster add's forum names through its Retry", async (t) => {
		const { browser, fx } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const release = fx.hold();
		const roster = await post(b, "actions", {
			kind: "roster_add",
			unit: "D/ACD",
			troopers: [
				{ trooper: "Three.T", memberId: "3" },
				{ trooper: "One.O", memberId: "1" },
				{ trooper: "Nine.N", memberId: "9" },
				{ trooper: "None.N" },
			],
		});
		await post(b, "stop", { reportId: roster.json().started });
		release();
		const { latestReport } = await settled(b);
		assert.equal(latestReport.counts.skipped, 1);
		assert.deepEqual(latestReport.unmatched, [
			{ trooper: "None.N", reason: "no-discord" },
		]);
		assert.deepEqual(latestReport.retry, {
			kind: "roster_add",
			unit: "D/ACD",
			troopers: [
				{ trooper: "One.O", memberId: "1" },
				{ trooper: "Nine.N", memberId: "9" },
			],
		});

		const preview = await post(b, "preview", latestReport.retry);
		assert.deepEqual(
			preview
				.json()
				.changes.map((c: { trooper: string; skip?: string }) => [
					c.trooper,
					c.skip,
				]),
			[
				["One.O", "holding"],
				["Nine.N", "left"],
			],
		);
	});

	it("shows an action that ends while the page loads as ended, not cut off", async (t) => {
		let reportId = 0;
		const member = {
			id: "1",
			displayName: "a",
			username: "a",
			role: "internal" as const,
		};
		// The action ends after the page has read the reports: its end write
		// is under way once the slot reads empty.
		// This relies on PGlite running queries in the order they are issued.
		const { browser, db } = await scene(t, (db) => ({
			liveReportId: () => undefined,
			status: () => {
				void writeReport(
					db,
					reportId,
					[reportMember(member, { result: "changed" })],
					{
						outcome: "done",
					},
				);
				return undefined;
			},
		}));
		const b = browser();
		await b.signIn(admin);
		reportId = await startReport(
			db,
			{
				kind: "purge",
				roles: ["internal"],
				members: [member],
			},
			{ forumUserId: 1, forumUsername: admin.username },
		);
		const page = (await b.go("/api/foxhole")).json();
		assert.equal(page.running, null);
		assert.equal(page.latestReport.outcome, "done");
		assert.equal(page.log[0].outcome, "done");
	});

	it("shows an action that starts while the page reads a cut-off report as running", async (t) => {
		let started: number | undefined;
		const members = [
			{ id: "1", displayName: "a", username: "a", role: "internal" as const },
		];
		const by = { forumUserId: 1, forumUsername: admin.username };
		// A cut-off report makes the page read the reports twice, and a new
		// action starts in between. This relies on PGlite running queries in
		// the order they are issued.
		const { browser, db } = await scene(t, (db) => ({
			liveReportId: () => started,
			status: () => {
				if (started === undefined) {
					void startReport(
						db,
						{ kind: "purge", roles: ["internal"], members },
						by,
					).then((id) => {
						started = id;
					});
					return undefined;
				}
				return {
					name: "Purge Internal",
					startedBy: admin.username,
					done: 0,
					total: 1,
					toChange: 1,
					reportId: started,
				};
			},
		}));
		const b = browser();
		await b.signIn(admin);
		await startReport(db, { kind: "purge", roles: ["internal"], members }, by);
		const page = (await b.go("/api/foxhole")).json();
		assert.equal(page.latestReport.id, started);
		assert.equal(page.latestReport.outcome, "running");
		assert.equal(page.running?.reportId, started);
	});

	it("answers 503 while the member list is partial, with the running action still shown and stoppable", async (t) => {
		const { browser, fx } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const release = fx.hold();
		const { started } = (
			await post(b, "actions", {
				kind: "purge",
				scope: "internal",
				pairs: [
					{ id: "1", role: "internal" },
					{ id: "2", role: "internal" },
				],
			})
		).json();
		fx.complete = false;
		const page = await b.go("/api/foxhole");
		assert.equal(page.status, 503);
		assert.partialDeepStrictEqual(page.json(), {
			memberList: { status: "arriving" },
			running: { reportId: started },
			latestReport: { id: started, outcome: "running" },
			log: [{ id: started, outcome: "running" }],
		});
		assert.equal((await post(b, "stop", { reportId: started })).status, 200);
		release();
		assert.equal((await settled(b)).latestReport.outcome, "stopped");

		const preview = await post(b, "preview", {
			kind: "purge",
			scope: "internal",
		});
		assert.equal(preview.status, 503);
		assert.deepEqual(preview.json(), { refused: "member-list" });
	});
});

describe("the hubs API", () => {
	const settings = {
		baseString: "Arma",
		permissionSource: "category",
		moderatorRoleIds: ["10"],
		userLimit: 0,
		bitrate: 64000,
		deleteDelayMinutes: 0,
		enabled: true,
		renamingAllowed: true,
		lockingAllowed: false,
	};

	it("shows each hub with its change log, and keeps the log of a removed one", async (t) => {
		const { browser } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const post = (path: string, json: unknown) =>
			b.go(`/api/hubs/${path}`, { json });
		const page = async () => (await b.go("/api/hubs")).json();

		assert.deepEqual((await page()).voiceChannels, [
			{ id: "vc", name: "Join Arma", category: "Arma" },
		]);
		const { saved: id } = (
			await post("register", { channelId: "vc", baseString: " Arma " })
		).json();
		assert.equal(
			(await post("update", { id, version: 1, settings })).status,
			200,
		);
		const stale = await post("update", { id, version: 1, settings });
		assert.equal(stale.status, 409);
		assert.deepEqual(stale.json(), { refused: "stale" });
		await post("moderators", { version: 0, roleIds: ["11"] });

		const view = await page();
		assert.deepEqual(view.voiceChannels, []);
		assert.deepEqual(view.moderators.roleIds, ["11"]);
		const [hub] = view.hubs;
		assert.partialDeepStrictEqual(hub, {
			...settings,
			id,
			version: 2,
			channelName: "Join Arma",
			category: "Arma",
			broken: false,
			spawned: 2,
			failure: { at: new Date(0).toISOString() },
		});
		// A role and a channel by name, though the log stores their IDs.
		assert.deepEqual(hub.changes[0].fields, [
			{ field: "moderator_roles", before: null, after: "Command Staff" },
		]);
		assert.deepEqual(hub.changes[1].fields[0], {
			field: "hub_channel",
			before: null,
			after: "Join Arma",
		});

		assert.deepEqual((await post("remove", { id, version: 2 })).json(), {
			removed: id,
		});
		const after = await page();
		assert.deepEqual(after.hubs, []);
		assert.partialDeepStrictEqual(after.removed[0], {
			id,
			baseString: "Arma",
			channelName: "Join Arma",
			by: admin.username,
		});
		assert.deepEqual(
			after.removed[0].changes.map((c: { action: string }) => c.action),
			["remove_hub", "update_hub", "register_hub"],
		);
	});

	it("refuses a body outside the form's bounds", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const status = async (path: string, json: unknown) =>
			(await b.go(`/api/hubs/${path}`, { json })).status;
		const register = (baseString: string) =>
			status("register", { channelId: "vc", baseString });
		assert.equal(await register("  "), 400);
		assert.equal(await register("x".repeat(91)), 400);
		// Two UTF-16 units each, and one character.
		assert.equal(await register("🚦".repeat(90)), 200);
		for (const wrong of [
			{ userLimit: 100 },
			{ bitrate: 7999 },
			{ deleteDelayMinutes: 241 },
			{ permissionSource: "none" },
		])
			assert.equal(
				await status("update", {
					id: 1,
					version: 1,
					settings: { ...settings, ...wrong },
				}),
				400,
			);
		assert.equal((await db.select().from(changeLog)).length, 1);
	});
});

describe("the Recordings API", () => {
	const ann = { id: "801", name: "SGT.Example.A" };
	const startedAt = new Date("2026-10-01T19:00:00Z");
	const stoppedAt = new Date("2026-10-01T20:30:00Z");
	const mixed = "0123456789";
	const milpac = (user: ForumUser, discordId: string) => ({
		user: { userId: String(user.user_id) },
		discordId,
	});

	// The member is 700 on Discord, and the admin 701.
	async function recordingScene(t: TestContext) {
		const s = await scene(t);
		s.milpacs.set(member.username, milpac(member, "700"));
		s.milpacs.set(admin.username, milpac(admin, "701"));
		const folder = (id: number) => join(s.recordingsDir, String(id));
		return Object.assign(s, {
			folder,
			// A recording the member started, with its files.
			async record(
				row: Partial<typeof recordings.$inferInsert> = {},
				speakers: Speaker[] = [ann],
			) {
				const [added] = await s.db
					.insert(recordings)
					.values({
						channelId: "900",
						channelName: "1-7 Büro/Ops",
						starterId: "700",
						starterName: "CPL.Sample.B",
						recorderId: "r1",
						startedAt,
						stoppedAt,
						ended: "empty",
						files: "ready",
						speakers,
						...row,
					})
					.returning();
				assert.ok(added);
				const dir = folder(added.id);
				mkdirSync(dir);
				writeFileSync(mixPath(dir), mixed);
				writeFileSync(infoPath(dir), "the info");
				for (const { id } of speakers)
					writeFileSync(trackPath(dir, id), `track of ${id}`);
				return added.id;
			},
			async signedIn(user: ForumUser) {
				const b = s.browser();
				await b.signIn(user);
				return b;
			},
			rows: () => s.db.select().from(recordings).orderBy(recordings.id),
		});
	}
	type Browser = Awaited<
		ReturnType<Awaited<ReturnType<typeof recordingScene>>["signedIn"]>
	>;
	const listOf = async (b: Browser) =>
		(await b.go("/api/recordings"))
			.json()
			.recordings.map((r: { id: number; mine: boolean }) => [r.id, r.mine]);

	// The files in a zip, by name, as unzip extracts them.
	function unzipped(t: TestContext, zip: Buffer) {
		const dir = mkdtempSync(join(tmpdir(), "panel-unzip-"));
		t.after(() => rmSync(dir, { recursive: true }));
		writeFileSync(join(dir, "a.zip"), zip);
		execFileSync("unzip", ["-q", "a.zip", "-d", "out"], {
			cwd: dir,
			env: { ...process.env, LC_ALL: "C.UTF-8" },
		});
		return Object.fromEntries(
			readdirSync(join(dir, "out")).map((name) => [
				name,
				readFileSync(join(dir, "out", name), "utf8"),
			]),
		);
	}

	it("gives a member the recordings they started, and a panel admin every one", async (t) => {
		const s = await recordingScene(t);
		const first = await s.record();
		const second = await s.record({
			starterId: "701",
			startedAt: new Date(+startedAt + 1),
		});
		assert.deepEqual(await listOf(await s.signedIn(member)), [[first, true]]);
		const a = await s.signedIn(admin);
		assert.deepEqual(await listOf(a), [
			[second, true],
			[first, false],
		]);
		assert.equal((await a.go(`/api/recordings/${first}/mix`)).text, mixed);
		const visitor = s.browser();
		for (const path of ["", `/${first}`, `/${first}/mix`, `/${first}/tracks`])
			assert.equal((await visitor.go(`/api/recordings${path}`)).status, 401);
	});

	it("answers for another's recording as for one that does not exist", async (t) => {
		const s = await recordingScene(t);
		const theirs = await s.record({ starterId: "701", shareKey: "k" });
		const b = await s.signedIn(member);
		for (const [method, path] of [
			["GET", ""],
			["GET", "/mix"],
			["GET", "/tracks"],
			["DELETE", ""],
			["POST", "/share"],
			["DELETE", "/share"],
		]) {
			const call = (id: number | string) =>
				b.go(`/api/recordings/${id}${path}`, { method });
			const [answer, missing, huge] = [
				await call(theirs),
				await call(theirs + 1),
				await call("99999999999"),
			];
			assert.equal(answer.status, 404, `${method} ${path}`);
			assert.equal(answer.text, missing.text);
			assert.equal(answer.text, huge.text);
		}
		assert.equal((await s.rows())[0]?.shareKey, "k");
		assert.ok(existsSync(s.folder(theirs)));
	});

	it("says why it can't tell which recordings are a member's, and looks again when that can change", async (t) => {
		const s = await recordingScene(t);
		const id = await s.record();
		for (const [answer, account, status, again] of [
			["failed", "unchecked", 503, true],
			["unreadable", "unchecked", 503, true],
			[milpac(member, ""), "no_discord", 404, true],
			["not_found", "no_milpac", 404, false],
			// The username's last owner.
			[milpac(admin, "700"), "no_milpac", 404, false],
		] as const) {
			s.milpacs.set(member.username, answer);
			const b = await s.signedIn(member);
			const list = (await b.go("/api/recordings")).json();
			assert.deepEqual(list, { account, recordings: [] });
			const one = await b.go(`/api/recordings/${id}`);
			assert.equal(one.status, status);
			assert.deepEqual(one.json(), { account });

			s.milpacs.set(member.username, milpac(member, "700"));
			s.clock.now += 29_999;
			const early = await b.go(`/api/recordings/${id}`);
			assert.deepEqual(early.json(), { account });
			s.clock.now += 1;
			const found = await b.go(`/api/recordings/${id}`);
			assert.equal(found.status, again ? 200 : status, String(account));
		}
	});

	it("tells what each recording has, and offers only the downloads that are there", async (t) => {
		const s = await recordingScene(t);
		const b = await s.signedIn(member);
		const speaking = (id: number) =>
			writeFileSync(
				captureFiles(s.folder(id)).speakers,
				`${JSON.stringify({ stream: 1, ...ann })}\n{"stream":2,"id"`,
			);
		const running = await s.record(
			{ files: "building", stoppedAt: null, ended: null, speakers: [] },
			[],
		);
		speaking(running);
		const building = await s.record({ files: "building", speakers: [] });
		speaking(building);
		const ready = await s.record({ ended: "member", stoppedByName: "Name" });
		const noMix = await s.record({ files: "mix_failed" });
		rmSync(mixPath(s.folder(noMix)));
		const silent = await s.record({}, []);
		rmSync(mixPath(s.folder(silent)));

		for (const [id, want, mix, tracks] of [
			[running, { files: "building", stoppedAt: null, keptUntil: null }, 0, 0],
			[building, { files: "building" }, 0, 0],
			[ready, { ended: "member", stoppedByName: "Name" }, 1, 1],
			[noMix, { files: "mix_failed" }, 0, 1],
			[silent, { files: "ready" }, 0, 0],
		] as const) {
			const path = `/api/recordings/${id}`;
			const facts = (await b.go(path)).json();
			assert.partialDeepStrictEqual(facts, {
				channelName: "1-7 Büro/Ops",
				starterName: "CPL.Sample.B",
				startedAt: startedAt.toISOString(),
				speakers: id === silent ? [] : [ann.name],
				shareKey: null,
				...want,
			});
			const got = [await b.go(`${path}/mix`), await b.go(`${path}/tracks`)];
			assert.deepEqual(
				got.map((res) => res.status),
				[mix ? 200 : 404, tracks ? 200 : 404],
			);
			assert.deepEqual(
				[facts.mixBytes, facts.tracksBytes],
				got.map((res) => (res.status === 200 ? res.bytes.length : null)),
			);
		}
		const { lengthMs, keptUntil } = (
			await b.go(`/api/recordings/${ready}`)
		).json();
		assert.equal(lengthMs, 90 * 60_000);
		assert.equal(keptUntil, "2026-10-31T20:30:00.000Z");
	});

	it("zips the info file and the tracks, each under its speaker's name", async (t) => {
		const s = await recordingScene(t);
		const id = await s.record({}, [
			{ id: "1", name: "Zoë 日本" },
			{ id: "2", name: "SGT.Example.A" },
			{ id: "3", name: "sgt.example.a" },
			{ id: "4", name: "SGT.Example.A (2)" },
		]);
		const b = await s.signedIn(member);
		const zip = await b.go(`/api/recordings/${id}/tracks`);
		assert.equal(zip.headers.get("content-type"), "application/zip");
		assert.deepEqual(unzipped(t, zip.bytes), {
			"Zoë 日本.ogg": "track of 1",
			"SGT.Example.A.ogg": "track of 2",
			"sgt.example.a (2).ogg": "track of 3",
			"SGT.Example.A (2) (2).ogg": "track of 4",
			"info.txt": "the info",
		});
	});

	it("sends any part of the mix, under the channel's name and the start", async (t) => {
		const s = await recordingScene(t);
		const id = await s.record();
		const b = await s.signedIn(member);
		const get = (Range: string) =>
			b.go(`/api/recordings/${id}/mix`, { headers: { Range } });
		const part = await get("bytes=2-4");
		assert.equal(part.status, 206);
		assert.equal(part.text, "234");
		assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
		assert.equal((await get("bytes=7-")).text, "789");
		assert.equal((await get("bytes=10-")).status, 416);

		const whole = await b.go(`/api/recordings/${id}/mix`);
		assert.equal(whole.headers.get("content-type"), "audio/ogg");
		assert.equal(whole.headers.get("accept-ranges"), "bytes");
		assert.equal(
			whole.headers.get("content-disposition"),
			"attachment; filename=\"1-7 B_ro_Ops 2026-10-01 1900z.ogg\"; filename*=UTF-8''1-7%20B%C3%BCro_Ops%202026-10-01%201900z.ogg",
		);
	});

	it("stops reading when the browser leaves a download", {
		skip: process.platform !== "linux" && "reads /proc",
	}, async (t) => {
		const s = await recordingScene(t);
		const id = await s.record();
		const dir = s.folder(id);
		for (const path of [mixPath(dir), trackPath(dir, ann.id)])
			truncateSync(path, 2 ** 28);
		await s.db.update(recordings).set({ shareKey: "k" });
		const open = () =>
			readdirSync("/proc/self/fd").filter((fd) => {
				try {
					return readlinkSync(`/proc/self/fd/${fd}`).startsWith(dir);
				} catch {
					return false;
				}
			}).length;
		const until = async (done: () => boolean) => {
			for (let i = 0; i < 200 && !done(); i++)
				await new Promise((resolve) => setTimeout(resolve, 5));
		};
		for (const file of ["mix", "tracks"]) {
			const leave = new AbortController();
			// A download left open keeps the test process from ever exiting.
			t.after(() => leave.abort());
			const res = await fetch(`${s.origin}/api/shared/${file}?key=k`, leave);
			await res.body?.getReader().read();
			// The zip sends a track's header before the track's file is open.
			await until(() => open() === 1);
			assert.equal(open(), 1, file);
			leave.abort();
			await until(() => open() === 0);
			assert.equal(open(), 0, file);
		}
	});

	it("fails a zip download when a track goes away during it, with one warning", async (t) => {
		const s = await recordingScene(t);
		const id = await s.record({ shareKey: "k" }, [ann, { ...ann, id: "802" }]);
		truncateSync(trackPath(s.folder(id), ann.id), 2 ** 26);
		const warn = t.mock.method(log, "warn", () => {});
		const printed = (["error", "info"] as const).map((level) =>
			t.mock.method(console, level, () => {}),
		);
		const res = await fetch(`${s.origin}/api/shared/tracks?key=k`);
		rmSync(trackPath(s.folder(id), "802"));
		await assert.rejects(res.arrayBuffer());
		assert.deepEqual(
			warn.mock.calls.map(
				({ arguments: [msg] }: { arguments: unknown[] }) => msg,
			),
			["recording_download_failed"],
		);
		assert.deepEqual(
			printed.map((m) => m.mock.callCount()),
			[0, 0],
		);
	});

	it("deletes a recording for its starter, but not while it runs or its files are built", async (t) => {
		const s = await recordingScene(t);
		const info = t.mock.method(log, "info", () => {});
		const id = await s.record({ files: "building", stoppedAt: null });
		const b = await s.signedIn(member);
		const remove = () => b.go(`/api/recordings/${id}`, { method: "DELETE" });
		const refusals = [];
		refusals.push(await remove());
		await s.db.update(recordings).set({ stoppedAt });
		refusals.push(await remove());
		assert.deepEqual(
			refusals.map((res) => [res.status, res.json()]),
			[
				[409, { refused: "running" }],
				[409, { refused: "building" }],
			],
		);
		assert.ok(existsSync(s.folder(id)));

		await s.db.update(recordings).set({ files: "ready" });
		const forged = await b.go(`/api/recordings/${id}`, {
			method: "DELETE",
			headers: { "Sec-Fetch-Site": "cross-site" },
		});
		assert.equal(forged.status, 403);
		assert.deepEqual((await remove()).json(), { deleted: id });
		assert.deepEqual(await s.rows(), []);
		assert.ok(!existsSync(s.folder(id)));
		const told = info.mock.calls.filter(
			({ arguments: [msg] }: { arguments: unknown[] }) =>
				msg === "recording_deleted",
		);
		assert.equal(told.length, 1);
		assert.partialDeepStrictEqual(told[0]?.arguments, [
			"recording_deleted",
			{ recording_id: id, forum_user_id: member.user_id },
		]);
	});

	it("shares a recording by a link that needs no sign-in, until it is turned off or the recording is gone", async (t) => {
		const s = await recordingScene(t);
		const logged = (["info", "warn", "error"] as const).map((level) =>
			t.mock.method(log, level, () => {}),
		);
		// The name of one the bot never learned is their Discord ID.
		const unnamed = ["802", "803"].map((id) => ({ id, name: id }));
		const id = await s.record({}, [ann, ...unnamed]);
		const b = await s.signedIn(member);
		const share = async (method = "POST") =>
			(await b.go(`/api/recordings/${id}/share`, { method })).json().shareKey;
		const visitor = s.browser();
		const open = (key: string, file = "") =>
			visitor.go(`/api/shared${file}?key=${key}`);
		const wrong = await open("wrong");
		assert.equal(wrong.status, 404);
		const isWrong = async (key: string) => {
			for (const file of ["", "/mix", "/tracks"]) {
				const answer = await open(key, file);
				assert.deepEqual([answer.status, answer.text], [404, wrong.text]);
			}
		};
		await isWrong("");

		const key = await share();
		assert.ok(Buffer.from(key, "base64url").length >= 16);
		assert.equal(await share(), key);
		const page = await open(key);
		assert.equal(page.headers.get("referrer-policy"), "no-referrer");
		assert.equal(page.cache, "no-store");
		const zip = await open(key, "/tracks");
		assert.deepEqual(page.json(), {
			channelName: "1-7 Büro/Ops",
			starterName: "CPL.Sample.B",
			startedAt: startedAt.toISOString(),
			stoppedAt: stoppedAt.toISOString(),
			lengthMs: 90 * 60_000,
			keptUntil: "2026-10-31T20:30:00.000Z",
			ended: "empty",
			speakers: [ann.name, "Unknown speaker", "Unknown speaker"],
			mixBytes: mixed.length,
			tracksBytes: zip.bytes.length,
		});
		// The info file holds Discord IDs.
		assert.deepEqual(unzipped(t, zip.bytes), {
			[`${ann.name}.ogg`]: `track of ${ann.id}`,
			"Unknown speaker.ogg": "track of 802",
			"Unknown speaker (2).ogg": "track of 803",
		});
		assert.equal((await open(key, "/mix")).text, mixed);

		assert.equal(await share("DELETE"), null);
		await isWrong(key);
		const next = await share();
		assert.notEqual(next, key);
		await isWrong(key);
		assert.equal((await open(next)).status, 200);
		await b.go(`/api/recordings/${id}`, { method: "DELETE" });
		await isWrong(next);

		const lines = JSON.stringify(
			logged.flatMap((level) => level.mock.calls.map((c) => c.arguments)),
		);
		assert.ok(!lines.includes(key) && !lines.includes(next));
	});

	it("shares nothing before there are files to download", async (t) => {
		const s = await recordingScene(t);
		const id = await s.record({ files: "building", stoppedAt: null });
		const b = await s.signedIn(member);
		const res = await b.go(`/api/recordings/${id}/share`, { method: "POST" });
		assert.equal(res.status, 409);
		assert.deepEqual(res.json(), { refused: "building" });
		assert.equal((await s.rows())[0]?.shareKey, null);
	});
});
