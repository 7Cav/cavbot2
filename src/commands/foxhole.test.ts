import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { type ChatInputCommandInteraction, userMention } from "discord.js";
import { testDatabase } from "../db/testing.ts";
import { roleNames } from "../foxhole/core.ts";
import { createFoxholeRuntime, failures } from "../foxhole/runtime.ts";
import { log } from "../log.ts";
import {
	actionRunning,
	added,
	bulkaddInternal,
	moved,
	notChanged,
	notInServer,
	removed,
	roleMissing,
	runFoxhole,
} from "./foxhole.ts";

const target = "500";
const roleIds = { internal: "ri", external: "re" };

async function scene(t: TestContext) {
	t.mock.method(log, "info", () => {});
	t.mock.method(log, "warn", () => {});
	t.mock.method(log, "error", () => {});
	const s = {
		calls: [] as string[],
		// The error a call for a role ID throws.
		errors: new Map<string, unknown>(),
		roleIds: { ...roleIds } as { internal?: string; external?: string },
		held: undefined as Promise<void> | undefined,
	};
	const call = (op: string) => async (memberId: string, roleId: string) => {
		s.calls.push(`${op} ${memberId} ${roleId}`);
		await s.held;
		if (s.errors.has(roleId)) throw s.errors.get(roleId);
	};
	const runtime = createFoxholeRuntime(await testDatabase(), {
		roles: { add: call("add"), remove: call("remove") },
		members: () =>
			new Map([
				[
					target,
					{
						id: target,
						username: "rookie",
						globalName: null,
						nick: null,
						roleIds: [],
					},
				],
			]),
		roleIds: () => s.roleIds,
	});
	return Object.assign(s, { runtime });
}
type Scene = Awaited<ReturnType<typeof scene>>;

// Runs /foxhole <sub> and returns its reply.
async function foxhole(sc: Scene, sub: string, role = "both", inServer = true) {
	let reply = "";
	const interaction = {
		user: { id: "999", username: "sergeant" },
		options: {
			getSubcommand: () => sub,
			getUser: () => ({ id: target, username: "rookie" }),
			getMember: () => (inServer ? { roles: [] } : null),
			getString: () => role,
		},
		deferReply: async () => {},
		editReply: async (content: string) => {
			reply = content;
		},
	};
	await runFoxhole(
		interaction as unknown as ChatInputCommandInteraction,
		sc.runtime,
	);
	return reply;
}

function assertReply(reply: string, marker: string, ...phrases: string[]) {
	assert.ok(reply.startsWith(marker), reply);
	for (const phrase of phrases) assert.ok(reply.includes(phrase), reply);
}

describe("/foxhole", () => {
	it("adds and removes each role named, and names them", async (t) => {
		const sc = await scene(t);
		assertReply(
			await foxhole(sc, "add"),
			"✅",
			added,
			roleNames.internal,
			roleNames.external,
			userMention(target),
		);
		assertReply(await foxhole(sc, "remove", "external"), "✅", removed);
		assert.deepEqual(sc.calls, [
			`add ${target} ri`,
			`add ${target} re`,
			`remove ${target} re`,
		]);
	});

	it("changes nothing when it refuses", async (t) => {
		const cases = [
			{
				name: "a member not in the server",
				inServer: false,
				phrase: notInServer,
			},
			{
				name: "a role the server lacks",
				setup: (sc: Scene) => {
					sc.roleIds = { internal: "ri" };
				},
				phrase: `${roleMissing} ${roleNames.external}`,
			},
		];
		for (const c of cases) {
			const sc = await scene(t);
			c.setup?.(sc);
			assertReply(await foxhole(sc, "add", "both", c.inServer), "❌", c.phrase);
			assert.deepEqual(sc.calls, [], c.name);
		}
	});

	it("refuses while another Foxhole action runs, naming it", async (t) => {
		const sc = await scene(t);
		let release = () => {};
		sc.held = new Promise((resolve) => {
			release = resolve;
		});
		const page = await sc.runtime.start(
			{ kind: "add", role: "internal", memberIds: [target] },
			{ forumUserId: 42, forumUsername: "Example.R" },
		);
		assert.ok("started" in page);

		const reply = await foxhole(sc, "add", "external");
		assertReply(reply, "❌", actionRunning, "Add Internal", "Example.R");
		release();
		await page.ended;
		assert.deepEqual(sc.calls, [`add ${target} ri`]);
	});

	it("says why Discord refused, and what it changed first", async (t) => {
		const sc = await scene(t);
		sc.errors.set("re", Object.assign(new Error("x"), { code: 50013 }));
		assertReply(
			await foxhole(sc, "add"),
			"❌",
			notChanged,
			roleNames.external,
			failures.missingPermissions,
			`${added} ${roleNames.internal}`,
		);
	});

	it("leaves the moved commands to the Foxhole page, changing nothing", async (t) => {
		const sc = await scene(t);
		for (const sub of ["bulkadd", "purge"])
			assertReply(await foxhole(sc, sub), "❌", moved);
		let reply = "";
		await bulkaddInternal.execute({
			reply: async ({ content }: { content: string }) => {
				reply = content;
			},
		} as unknown as ChatInputCommandInteraction);
		assertReply(reply, "❌", moved);
		assert.deepEqual(sc.calls, []);
	});
});
