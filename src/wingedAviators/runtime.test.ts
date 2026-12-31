import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
	type ChatInputCommandInteraction,
	DiscordAPIError,
	RESTJSONErrorCodes,
	userMention,
} from "discord.js";
import type { LookupMiss } from "../cavApi.ts";
import { aviatorsOff, runWingedAviator } from "../commands/wingedAviator.ts";
import { wingedAviators as table } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { log } from "../log.ts";
import {
	type AviatorDiscord,
	alreadyAviator,
	comesOnReEnlist,
	createWingedAviators,
	type GameName,
	listPoll,
	neither,
	noMilpac,
	notGiven,
	notTaken,
	nowAviator,
	passEvery,
	readFailed,
	reasons,
	removed,
} from "./runtime.ts";

const arma = "role-arma";
const dcs = "role-dcs";
const rank = "role-rank";
const rank2 = "role-rank-2";
const staff = { id: "999", username: "aviation.staff" };
const byStaff = (sub: string) =>
	`/winged-aviator ${sub} by ${staff.username} (${staff.id})`;

// Primary positions as the 7Cav API serves them.
const active = "Trooper 1/1/A/1-7";
const discharged = "Discharged";
const dishonorable = "Dishonorably Discharged";
const retired = "Retired";

const discordError = (status: number, code: number) =>
	new DiscordAPIError(
		{ code, message: "Discord's own words" },
		code,
		status,
		"PUT",
		"/guilds/1/members/2/roles/3",
		{},
	);

// The runtime over a fake Discord and 7Cav API: role changes are recorded
// as "add|remove <member> <role> <reason>", a member's change throws the
// error set for them, and every sleep waits for wake().
async function scene(
	t: TestContext,
	roleIds: Record<GameName, string | undefined> = {
		Arma: arma,
		DCS: undefined,
	},
) {
	t.mock.method(log, "info", () => {});
	t.mock.method(log, "warn", () => {});
	t.mock.method(log, "error", () => {});
	const db = await testDatabase();
	const calls: string[] = [];
	const errors = new Map<string, unknown>();
	const milpacs = new Map<string, string | LookupMiss>();
	const held = new Map<string, Promise<void>>();
	const sleeps: { ms: number; wake: () => void }[] = [];
	let woken = 0;
	const s = {
		db,
		calls,
		errors,
		// Each member's roles, or undefined while the list is incomplete.
		list: new Map<string, string[]>() as Map<string, string[]> | undefined,
		milpac: (id: string, position: string | LookupMiss) =>
			milpacs.set(id, position),
		// The member's milpac reads wait from now until the returned release.
		holdMilpac(id: string) {
			const { promise, resolve } = Promise.withResolvers<void>();
			held.set(id, promise);
			return () => {
				held.delete(id);
				resolve();
			};
		},
		// Returns the role changes since the last call.
		changes() {
			return calls.splice(0);
		},
		async seed(id: string, roleId = arma) {
			await db.insert(table).values({ roleId, memberId: id });
		},
		async aviators(roleId = arma) {
			const rows = await db.select().from(table);
			return rows
				.filter((r) => r.roleId === roleId)
				.map((r) => r.memberId)
				.sort();
		},
		// Waits until the loops have slept n times in all, and returns each
		// sleep's length.
		async slept(n: number) {
			for (let i = 0; sleeps.length < n && i < 1000; i++)
				await new Promise((resolve) => setImmediate(resolve));
			return sleeps.map((sleep) => sleep.ms);
		},
		wake() {
			for (const sleep of sleeps.slice(woken)) sleep.wake();
			woken = sleeps.length;
		},
	};
	const discord: AviatorDiscord = {
		async setRole(id, roleId, holds, reason) {
			calls.push(`${holds ? "add" : "remove"} ${id} ${roleId} ${reason}`);
			const err = errors.get(id);
			if (err) throw err;
		},
		// A copy, as the member list gives.
		members: () => s.list && new Map(s.list),
		roles: (id) => s.list?.get(id),
		async milpac(id) {
			await held.get(id);
			const found = milpacs.get(id) ?? "not_found";
			return found === "not_found" || found === "failed"
				? found
				: { primary: { positionTitle: found } };
		},
		sleep: (ms) =>
			new Promise((wake) => {
				sleeps.push({ ms, wake });
			}),
	};
	const runtime = createWingedAviators(db, discord, roleIds);
	return Object.assign(s, {
		runtime,
		// discord.js updates its member cache before it emits a member event.
		update(id: string, before: string[], after: string[]) {
			s.list ??= new Map();
			s.list.set(id, after);
			return runtime.memberUpdated(id, before, after);
		},
		join(id: string, roles: string[]) {
			s.list ??= new Map();
			s.list.set(id, roles);
			return runtime.memberJoined(id);
		},
	});
}
type Scene = Awaited<ReturnType<typeof scene>>;

// Runs /winged-aviator as staff and returns the reply. A member in the
// server comes resolved with their roles, as Discord's member picker sends
// them.
async function run(
	sc: Scene,
	sub: "add" | "remove",
	id: string,
	roles: string[] | null = [],
	game = "Arma",
) {
	let reply = "";
	const interaction = {
		user: staff,
		options: {
			getSubcommand: () => sub,
			getUser: () => ({ id }),
			getString: () => game,
			getMember: () => roles && { roles },
		},
		deferReply: async () => {},
		editReply: async (content: string) => {
			reply = content;
		},
	};
	await runWingedAviator(
		interaction as unknown as ChatInputCommandInteraction,
		sc.runtime,
	);
	return reply;
}

function assertReply(reply: string, marker: string, phrase: string) {
	assert.ok(reply.startsWith(marker), reply);
	assert.ok(reply.includes(phrase), reply);
	assert.ok(reply.includes(userMention("u1")), reply);
}

describe("winged aviators", () => {
	it("gives the role back on a rejoin, unless the milpac shows a discharge", async (t) => {
		const sc = await scene(t);
		for (const [id, position] of [
			["u1", active],
			["u2", discharged],
			["u3", "not_found"],
			["u4", "failed"],
		] as const) {
			await sc.seed(id);
			sc.milpac(id, position);
			await sc.join(id, []);
		}
		await sc.join("u5", []);
		assert.deepEqual(sc.changes(), [
			`add u1 ${arma} ${reasons.rejoin}`,
			`add u3 ${arma} ${reasons.rejoin}`,
		]);
	});

	it("add gives the role and records a member with no discharge", async (t) => {
		const sc = await scene(t);
		sc.milpac("u1", active);
		assertReply(await run(sc, "add", "u1"), "✅", nowAviator);
		assert.deepEqual(sc.changes(), [`add u1 ${arma} ${byStaff("add")}`]);
		assert.deepEqual(await sc.aviators(), ["u1"]);
	});

	it("add refuses a member no milpac names, or whose milpac read fails", async (t) => {
		for (const [position, phrase] of [
			["not_found", noMilpac],
			["failed", readFailed],
		] as const) {
			const sc = await scene(t);
			sc.milpac("u1", position);
			assertReply(await run(sc, "add", "u1"), "❌", phrase);
			assert.deepEqual(sc.changes(), []);
			assert.deepEqual(await sc.aviators(), []);
		}
	});

	it("add records a discharged member without the role", async (t) => {
		for (const roles of [[], [arma]]) {
			const sc = await scene(t);
			sc.milpac("u1", dishonorable);
			assertReply(await run(sc, "add", "u1", roles), "⚠️", comesOnReEnlist);
			assert.deepEqual(
				sc.changes(),
				roles.length ? [`remove u1 ${arma} ${byStaff("add")}`] : [],
			);
			assert.deepEqual(await sc.aviators(), ["u1"]);
		}
	});

	it("add whose role Discord refuses records nobody and hides Discord's words", async (t) => {
		const sc = await scene(t);
		sc.milpac("u1", active);
		sc.errors.set(
			"u1",
			discordError(403, RESTJSONErrorCodes.MissingPermissions),
		);
		const reply = await run(sc, "add", "u1");
		assertReply(reply, "❌", notGiven);
		assert.ok(!reply.includes("Discord's own words"), reply);
		assert.deepEqual(await sc.aviators(), []);
	});

	it("add of a winged aviator says so and gives the role they lack, with or without a milpac", async (t) => {
		for (const position of [active, "not_found"]) {
			const sc = await scene(t);
			await sc.seed("u1");
			sc.milpac("u1", position);
			assertReply(await run(sc, "add", "u1"), "✅", alreadyAviator);
			assert.deepEqual(sc.changes(), [`add u1 ${arma} ${byStaff("add")}`]);
		}
	});

	it("remove takes the role and ends the status, so nothing comes back", async (t) => {
		const sc = await scene(t);
		await sc.seed("u1");
		sc.milpac("u1", active);
		assertReply(await run(sc, "remove", "u1", [arma]), "✅", removed);
		assert.deepEqual(sc.changes(), [`remove u1 ${arma} ${byStaff("remove")}`]);
		assert.deepEqual(await sc.aviators(), []);

		await sc.update("u1", [arma], []);
		await sc.join("u1", []);
		assert.deepEqual(sc.changes(), []);
	});

	it("remove of a member who is neither a winged aviator nor a holder says so", async (t) => {
		const sc = await scene(t);
		assertReply(await run(sc, "remove", "u1", null), "⚠️", neither);
		assert.deepEqual(sc.changes(), []);
	});

	it("remove whose role Discord refuses keeps the status", async (t) => {
		const sc = await scene(t);
		await sc.seed("u1");
		sc.errors.set("u1", discordError(404, RESTJSONErrorCodes.UnknownRole));
		assertReply(await run(sc, "remove", "u1", [arma]), "❌", notTaken);
		assert.deepEqual(await sc.aviators(), ["u1"]);
	});

	it("a discharge takes the role and keeps the status, and a re-enlistment gives it back", async (t) => {
		const sc = await scene(t);
		await sc.seed("u1");
		sc.milpac("u1", discharged);
		await sc.update("u1", [arma, rank], [arma]);
		assert.deepEqual(sc.changes(), [`remove u1 ${arma} ${reasons.discharge}`]);
		// The update the bot's own removal causes.
		await sc.update("u1", [arma], []);
		assert.deepEqual(await sc.aviators(), ["u1"]);

		sc.milpac("u1", active);
		await sc.update("u1", [], [rank]);
		assert.deepEqual(sc.changes(), [`add u1 ${arma} ${reasons.reEnlist}`]);
		await sc.update("u1", [rank], [rank, arma]);
		assert.deepEqual(sc.changes(), []);
	});

	it("a hand removal during a milpac check ends the status and stays", async (t) => {
		for (const position of [discharged, active]) {
			const sc = await scene(t);
			await sc.seed("u1");
			sc.milpac("u1", position);
			const release = sc.holdMilpac("u1");
			const check = sc.update("u1", [arma, rank], [arma]);
			const removal = sc.update("u1", [arma], []);
			release();
			await Promise.all([check, removal]);
			assert.deepEqual(sc.changes(), []);
			assert.deepEqual(await sc.aviators(), []);
		}
	});

	it("a check that waits for the bot's own change runs after it", async (t) => {
		const sc = await scene(t);
		sc.milpac("u1", active);
		await run(sc, "add", "u1");
		sc.changes();
		sc.milpac("u1", discharged);
		const release = sc.holdMilpac("u1");
		const check = sc.update("u1", [rank], [rank2]);
		// The update the bot's own grant causes arrives during the milpac read.
		const own = sc.update("u1", [rank2], [rank2, arma]);
		release();
		await Promise.all([check, own]);
		assert.deepEqual(sc.changes(), [`remove u1 ${arma} ${reasons.discharge}`]);
	});

	it("a retirement or a failed milpac read leaves the role as it is", async (t) => {
		for (const position of [retired, "failed"]) {
			const sc = await scene(t);
			await sc.seed("u1");
			sc.milpac("u1", position);
			await sc.update("u1", [arma, rank], [arma, rank2]);
			assert.deepEqual(sc.changes(), []);
		}
	});

	it("a role given by hand makes a winged aviator, and one taken by hand ends it", async (t) => {
		const sc = await scene(t);
		await sc.update("u1", [rank], [rank, arma]);
		assert.deepEqual(await sc.aviators(), ["u1"]);
		sc.milpac("u1", discharged);
		await sc.update("u1", [rank, arma], [arma]);
		assert.deepEqual(sc.changes(), [`remove u1 ${arma} ${reasons.discharge}`]);

		await sc.update("u2", [], [arma]);
		await sc.update("u2", [arma], []);
		assert.deepEqual(await sc.aviators(), ["u1"]);
		sc.milpac("u2", active);
		await sc.join("u2", []);
		assert.deepEqual(sc.changes(), []);
	});

	it("the startup pass records every holder and gives the role back to those in the server", async (t) => {
		const sc = await scene(t);
		sc.list = undefined;
		await sc.seed("lacks");
		await sc.seed("discharged");
		await sc.seed("left");
		for (const id of ["holder", "lacks", "left"]) sc.milpac(id, active);
		sc.milpac("discharged", discharged);
		sc.milpac("discharged-holder", discharged);

		sc.runtime.start();
		assert.deepEqual(await sc.slept(1), [listPoll]);
		assert.deepEqual(sc.changes(), []);
		sc.list = new Map([
			["holder", [arma]],
			["discharged-holder", [arma]],
			["lacks", []],
			["discharged", []],
			["other", [rank]],
		]);
		sc.wake();
		assert.deepEqual(await sc.slept(2), [listPoll, passEvery]);
		assert.deepEqual(await sc.aviators(), [
			"discharged",
			"discharged-holder",
			"holder",
			"lacks",
			"left",
		]);
		assert.deepEqual(sc.changes().sort(), [
			`add lacks ${arma} ${reasons.startup}`,
			`remove discharged-holder ${arma} ${reasons.discharge}`,
		]);

		// The hourly pass: a read that fails changes nothing, and a holder whose
		// grant was missed is recorded.
		sc.list.set("missed", [arma]);
		sc.milpac("missed", discharged);
		sc.list.set("holder", [arma]);
		sc.list.set("lacks", [arma]);
		sc.list.set("discharged", []);
		sc.list.set("discharged-holder", []);
		sc.milpac("holder", dishonorable);
		sc.milpac("lacks", "failed");
		sc.milpac("discharged", active);
		sc.wake();
		await sc.slept(3);
		assert.deepEqual(sc.changes().sort(), [
			`add discharged ${arma} ${reasons.reEnlist}`,
			`remove holder ${arma} ${reasons.discharge}`,
			`remove missed ${arma} ${reasons.discharge}`,
		]);
	});

	it("a pass leaves out a holder whose role was taken by hand while it ran", async (t) => {
		const sc = await scene(t);
		await sc.seed("blocker");
		sc.milpac("blocker", active);
		sc.milpac("removed", active);
		sc.list = new Map([
			["blocker", [arma]],
			["removed", [arma]],
		]);
		// The blocker's own update holds its lock, so the pass waits there.
		const release = sc.holdMilpac("blocker");
		const blocked = sc.update("blocker", [arma, rank], [arma]);
		sc.runtime.start();
		await new Promise((resolve) => setImmediate(resolve));

		await sc.update("removed", [arma], []);
		release();
		await blocked;
		await sc.slept(1);
		assert.deepEqual(await sc.aviators(), ["blocker"]);
	});

	it("gives each game's role its own winged aviators", async (t) => {
		const sc = await scene(t, { Arma: arma, DCS: dcs });
		sc.milpac("u1", active);
		assertReply(await run(sc, "add", "u1", [], "DCS"), "✅", nowAviator);
		assert.deepEqual(sc.changes(), [`add u1 ${dcs} ${byStaff("add")}`]);
		await sc.seed("u1", arma);

		await sc.update("u1", [arma, dcs], [dcs]);
		assert.deepEqual(await sc.aviators(arma), []);
		assert.deepEqual(await sc.aviators(dcs), ["u1"]);
		await sc.join("u1", []);
		assert.deepEqual(sc.changes(), [`add u1 ${dcs} ${reasons.rejoin}`]);

		// The startup pass records each holder under the role they hold, and a
		// discharge takes both roles.
		sc.milpac("u1", discharged);
		sc.list = undefined;
		sc.runtime.start();
		await sc.slept(2);
		sc.list = new Map([["u1", [arma, dcs]]]);
		sc.wake();
		await sc.slept(4);
		assert.deepEqual(await sc.aviators(arma), ["u1"]);
		assert.deepEqual(sc.changes().sort(), [
			`remove u1 ${arma} ${reasons.discharge}`,
			`remove u1 ${dcs} ${reasons.discharge}`,
		]);
	});

	it("a game with no role refuses the command and tracks nobody", async (t) => {
		const sc = await scene(t);
		sc.milpac("u1", active);
		const reply = await run(sc, "add", "u1", [dcs], "DCS");
		assert.ok(reply.startsWith("❌") && reply.includes(aviatorsOff), reply);
		await sc.seed("u1", dcs);
		await sc.join("u1", []);
		await sc.update("u1", [], [dcs]);
		assert.deepEqual(sc.changes(), []);
		assert.deepEqual(await sc.aviators(dcs), ["u1"]);
	});
});
