import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { foxholeRecords, foxholeReports } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { log } from "../log.ts";
import type { Member } from "./core.ts";
import {
	createFoxholeRuntime,
	type FoxholeDiscord,
	failures,
	type StartResult,
} from "./runtime.ts";
import { latestReport, outcomeOf, readRecords } from "./store.ts";

const by = { forumUserId: 42, forumUsername: "Example.R" };
const roleIds = { internal: "ri", external: "re" };

const member = (id: string, roles: string[] = []): Member => ({
	id,
	username: `user-${id}`,
	globalName: null,
	nick: `Name ${id}`,
	roleIds: roles,
});

const discordError = (code: number) =>
	Object.assign(new Error("refused"), { code });

// The runtime over a fake Discord: role calls are recorded, a member's call
// throws the error set for them, and a held call waits for release().
async function scene(t: TestContext, members: Member[]) {
	t.mock.method(log, "info", () => {});
	t.mock.method(log, "warn", () => {});
	const errorLog = t.mock.method(log, "error", () => {});
	const db = await testDatabase();
	const calls: string[] = [];
	const errors = new Map<string, unknown>();
	// Store writes the fault still refuses.
	let refused = 0;
	const update = db.update.bind(db);
	t.mock.method(db, "update", (...args: Parameters<typeof update>) => {
		if (refused > 0) {
			refused--;
			throw new Error("connection lost");
		}
		return update(...args);
	});
	let held: Promise<void> | undefined;
	let release = () => {};
	const call = (op: string) => async (memberId: string, roleId: string) => {
		calls.push(`${op} ${memberId} ${roleId}`);
		await held;
		const err = errors.get(memberId);
		if (err) throw err;
	};
	const discord: FoxholeDiscord = {
		roles: { add: call("add"), remove: call("remove") },
		members: () => new Map(members.map((m) => [m.id, m])),
		roleIds: () => roleIds,
	};
	return {
		db,
		calls,
		errors,
		// The ERROR lines, each of which goes to Sentry.
		paged: () => errorLog.mock.calls.map((c) => c.arguments),
		discord,
		runtime: createFoxholeRuntime(db, discord),
		// A short store fault: the next n writes fail.
		refuseWrites(n: number) {
			refused = n;
		},
		// Role calls wait from now until release.
		hold() {
			held = new Promise((resolve) => {
				release = () => {
					held = undefined;
					resolve();
				};
			});
			return () => release();
		},
	};
}

function started(result: StartResult) {
	assert.ok("started" in result, JSON.stringify(result));
	return result;
}

const report = async (db: Awaited<ReturnType<typeof testDatabase>>) => {
	const r = await latestReport(db);
	assert.ok(r);
	return r;
};

describe("the Foxhole runtime", () => {
	it("runs one action at a time, from the page or a command", async (t) => {
		const sc = await scene(t, [member("1"), member("2")]);
		const add = { kind: "add", role: "internal", memberIds: ["1"] } as const;
		const release = sc.hold();
		const first = started(await sc.runtime.start(add, by));

		const second = await sc.runtime.start(add, by);
		assert.ok("refused" in second && second.refused === "running");
		assert.equal(second.running.startedBy, by.forumUsername);
		const command = await sc.runtime.command({
			kind: "add",
			memberId: "2",
			roles: ["internal"],
			by: { id: "9", username: "sergeant" },
		});
		assert.ok("refused" in command && command.refused === "running");
		release();
		await first.ended;

		const commandRun = sc.runtime.command({
			kind: "add",
			memberId: "2",
			roles: ["internal"],
			by: { id: "9", username: "sergeant" },
		});
		const page = await sc.runtime.start({ ...add, memberIds: ["2"] }, by);
		assert.ok("refused" in page && page.refused === "running");
		assert.equal(page.running.startedBy, "sergeant");
		assert.deepEqual(await commandRun, { changed: ["internal"] });
		assert.deepEqual(sc.calls, ["add 1 ri", "add 2 ri"]);
		assert.equal(sc.runtime.status(), undefined);
	});

	it("writes no report when nobody is to change", async (t) => {
		const sc = await scene(t, [member("1", ["ri"])]);
		const result = await sc.runtime.start(
			{ kind: "add", role: "internal", memberIds: ["1"] },
			by,
		);
		assert.deepEqual(result, { refused: "nobody-to-change" });
		assert.deepEqual(await sc.db.select().from(foxholeReports), []);
		assert.equal(sc.runtime.status(), undefined);
	});

	it("keeps in the report what its Confirm set aside, and a roster trooper's forum name", async (t) => {
		const sc = await scene(t, [member("1")]);
		await started(
			await sc.runtime.start(
				{
					kind: "roster_add",
					unit: "D/ACD",
					troopers: [
						{ trooper: "One.O", memberId: "1" },
						{ trooper: "Two.T", memberId: "2" },
						{ trooper: "None.N" },
					],
				},
				by,
			),
		).ended;
		const roster = await report(sc.db);
		assert.deepEqual(
			roster.members.map((m) => [m.id, m.trooper, m.result]),
			[
				["1", "One.O", "changed"],
				["2", "Two.T", "skipped"],
			],
		);
		assert.deepEqual(roster.unmatched, [
			{ trooper: "None.N", reason: "no-discord" },
		]);

		const lines = [
			{ line: 2, text: "zz", reason: "no-match" },
			{ line: 3, text: "one", reason: "same-member", sameAs: 1 },
		] as const;
		await started(
			await sc.runtime.start(
				{ kind: "add", role: "external", memberIds: ["1"], unmatched: lines },
				by,
			),
		).ended;
		assert.deepEqual((await report(sc.db)).unmatched, lines);
	});

	it("needs only the roles a purge's posted changes name", async (t) => {
		const sc = await scene(t, [member("1", ["ri"])]);
		sc.discord.roleIds = () => ({ internal: "ri" });
		const purge = (role: "internal" | "external") =>
			sc.runtime.start(
				{ kind: "purge", scope: "both", pairs: [{ id: "1", role }] },
				by,
			);
		assert.deepEqual(await purge("external"), {
			refused: "role-missing",
			roles: ["external"],
		});
		// The role's name is configuration, so on-call hears of it.
		assert.equal(sc.paged().length, 1);
		await started(await purge("internal")).ended;
		assert.deepEqual(sc.calls, ["remove 1 ri"]);
	});

	it("stops after the change in flight, naming who pressed Stop first", async (t) => {
		const sc = await scene(t, [member("1"), member("2"), member("3")]);
		const release = sc.hold();
		const run = started(
			await sc.runtime.start(
				{ kind: "add", role: "external", memberIds: ["1", "2", "3"] },
				by,
			),
		);
		assert.equal(sc.runtime.stop(run.started + 1, "Other.P"), false);
		assert.equal(sc.runtime.stop(run.started, "Stopper.S"), true);
		assert.equal(sc.runtime.stop(run.started, "Late.L"), true);
		release();
		await run.ended;

		const r = await report(sc.db);
		assert.equal(outcomeOf(r, sc.runtime.liveReportId()), "stopped");
		assert.equal(r.stoppedBy, "Stopper.S");
		assert.deepEqual(
			r.members.map((m) => [m.id, m.result]),
			[
				["1", "changed"],
				["2", "pending"],
				["3", "pending"],
			],
		);
		assert.deepEqual(sc.calls, ["add 1 re"]);
	});

	it("skips a member who left and fails one Discord refuses, with the reason", async (t) => {
		const sc = await scene(t, [
			member("1"),
			member("2"),
			member("3"),
			member("4"),
		]);
		sc.errors.set("1", discordError(10007));
		sc.errors.set("2", discordError(50013));
		const deleted = discordError(10011);
		sc.errors.set("3", deleted);
		sc.errors.set("4", discordError(500));
		const run = started(
			await sc.runtime.start(
				{ kind: "add", role: "internal", memberIds: ["1", "2", "3", "4"] },
				by,
			),
		);
		await run.ended;

		const r = await report(sc.db);
		assert.equal(r.outcome, "done");
		assert.deepEqual(
			r.members.map(({ id, result, ...rest }) => ({
				id,
				result,
				why: "skip" in rest ? rest.skip : "failure" in rest ? rest.failure : "",
			})),
			[
				{ id: "1", result: "skipped", why: "left" },
				{ id: "2", result: "failed", why: failures.missingPermissions },
				{ id: "3", result: "failed", why: failures.roleDeleted },
				{ id: "4", result: "failed", why: failures.rejected },
			],
		);
		// One ERROR line for the action, with the deleted role as its first fault.
		assert.deepEqual(
			sc.paged().map(([, fields]) => fields?.err),
			[deleted],
		);
	});

	it("goes on through a short store fault, and the report is whole once the store is back", async (t) => {
		const sc = await scene(t, [member("1"), member("2"), member("3")]);
		const { add } = sc.discord.roles;
		// The store drops out after member 1's write, for the writes of 2 and 3.
		let beforeFault: string[] = [];
		sc.discord.roles.add = async (memberId, roleId, reason) => {
			if (memberId === "2") {
				beforeFault = (await report(sc.db)).members.map((m) => m.result);
				sc.refuseWrites(2);
			}
			return add(memberId, roleId, reason);
		};
		const run = started(
			await sc.runtime.start(
				{ kind: "add", role: "internal", memberIds: ["1", "2", "3"] },
				by,
			),
		);
		await run.ended;

		assert.deepEqual(beforeFault, ["changed", "pending", "pending"]);
		assert.deepEqual(sc.calls, ["add 1 ri", "add 2 ri", "add 3 ri"]);
		const r = await report(sc.db);
		assert.equal(r.outcome, "done");
		assert.deepEqual(
			r.members.map((m) => [m.id, m.result]),
			[
				["1", "changed"],
				["2", "changed"],
				["3", "changed"],
			],
		);
	});

	it("clears the removed role's approval only where the removal went through", async (t) => {
		const sc = await scene(t, [member("1", ["ri", "re"]), member("2", ["ri"])]);
		await sc.db.insert(foxholeRecords).values([
			{
				memberId: "1",
				displayName: "Name 1",
				username: "user-1",
				approvedInternal: true,
				approvedExternal: true,
			},
			{
				memberId: "2",
				displayName: "Name 2",
				username: "user-2",
				approvedInternal: true,
			},
		]);
		sc.errors.set("2", discordError(50013));
		const run = started(
			await sc.runtime.start(
				{
					kind: "removal",
					role: "internal",
					memberIds: ["1", "2"],
					clearApprovals: ["1", "2"],
				},
				by,
			),
		);
		await run.ended;

		const records = await readRecords(sc.db);
		assert.equal(records.get("1")?.approvedInternal, false);
		assert.equal(records.get("1")?.approvedExternal, true);
		assert.equal(records.get("2")?.approvedInternal, true);
		const r = await report(sc.db);
		assert.deepEqual(
			r.members.map((m) => [
				m.id,
				m.result,
				m.result === "changed" && m.approvalCleared === true,
			]),
			[
				["1", "changed", true],
				["2", "failed", false],
			],
		);
	});

	it("reads a report never ended as running only while its action runs", async (t) => {
		const sc = await scene(t, [member("1")]);
		const release = sc.hold();
		const run = started(
			await sc.runtime.start(
				{ kind: "add", role: "internal", memberIds: ["1"] },
				by,
			),
		);
		const r = await report(sc.db);
		assert.equal(outcomeOf(r, sc.runtime.liveReportId()), "running");
		const restarted = createFoxholeRuntime(sc.db, sc.discord);
		assert.equal(outcomeOf(r, restarted.liveReportId()), "restart");
		release();
		await run.ended;
	});
});
