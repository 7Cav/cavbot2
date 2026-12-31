import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Database } from "../db/index.ts";
import { changeLog, foxholeLog, foxholeReports } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { type Member, reportMember } from "./core.ts";
import {
	approve,
	clearApprovalForRemoval,
	clearApprovals,
	latestReport,
	outcomeOf,
	readFoxholeGroup,
	readRecords,
	recentLog,
	saveFoxholeGroup,
	saveNote,
	startReport,
	writeReport,
} from "./store.ts";

const by = { forumUserId: 42, forumUsername: "Example.R" };
const roleIds = { internal: "ri", external: "re" };

const member = (id: string, roleIds: string[], nick?: string): Member => ({
	id,
	username: `user-${id}`,
	globalName: null,
	nick: nick ?? null,
	roleIds,
});
const holder = member("1", ["ri"], "Holder");

const note = (
	db: Database,
	before: string,
	text: string,
	m: Member | undefined = holder,
) =>
	saveNote(db, { memberId: m?.id ?? "1", before, note: text }, m, roleIds, by);

const logActions = async (db: Database) =>
	(await db.select().from(foxholeLog).orderBy(foxholeLog.id)).map(
		(e) => e.action,
	);

describe("saving a note", () => {
	it("starts, edits and clears a note, logging each with the member's names", async () => {
		const db = await testDatabase();
		const first = await note(db, "", " first ");
		assert.ok("saved" in first);
		assert.equal(first.saved?.note, "first");
		await note(db, "first", "second", member("1", ["ri"], "Renamed"));
		assert.equal((await readRecords(db)).get("1")?.displayName, "Renamed");
		assert.deepEqual(await note(db, "second", ""), { saved: null });
		assert.equal((await readRecords(db)).size, 0);

		const entries = await db.select().from(foxholeLog).orderBy(foxholeLog.id);
		assert.deepEqual(
			entries.map((e) => [e.note, e.members[0]?.displayName]),
			[
				[{ before: "", after: "first" }, "Holder"],
				[{ before: "first", after: "second" }, "Renamed"],
				[{ before: "second", after: "" }, "Holder"],
			],
		);
	});

	it("refuses no change, a stale form, and a new note on a member holding no Foxhole role, and writes nothing", async () => {
		const db = await testDatabase();
		await note(db, "", "kept");
		for (const [before, text, m, refused] of [
			["", "kept", holder, "unchanged"],
			["other", "kept ", holder, "unchanged"],
			["", "new", holder, "stale"],
			["", "new", member("2", []), "not-holder"],
		] as const) {
			assert.deepEqual(await note(db, before, text, m), { refused }, text);
		}
		assert.deepEqual(
			await saveNote(
				db,
				{ memberId: "3", before: "", note: "gone" },
				undefined,
				roleIds,
				by,
			),
			{ refused: "not-holder" },
		);
		assert.equal((await readRecords(db)).get("1")?.note, "kept");
		assert.deepEqual(await logActions(db), ["note"]);
	});

	it("lets a note on a member with a record change after they lose the role or leave", async () => {
		const db = await testDatabase();
		await note(db, "", "kept");
		const left = await saveNote(
			db,
			{ memberId: "1", before: "kept", note: "left" },
			undefined,
			roleIds,
			by,
		);
		assert.ok("saved" in left);
		assert.equal((await readRecords(db)).get("1")?.displayName, "Holder");
	});
});

describe("approvals", () => {
	const members = new Map(
		[member("1", ["ri", "re"]), member("2", ["re"]), member("3", [])].map(
			(m) => [m.id, m],
		),
	);

	it("approves each role a member holds, skips members holding none, and keeps their note", async () => {
		const db = await testDatabase();
		await note(db, "", "kept", members.get("1"));
		assert.deepEqual(
			await approve(db, ["1", "2", "3", "9", "1"], members, roleIds, by),
			{ skipped: ["3", "9"] },
		);
		const records = await readRecords(db);
		assert.deepEqual(
			[...records.values()].map((r) => [
				r.memberId,
				r.note,
				r.approvedInternal,
				r.approvedExternal,
			]),
			[
				["1", "kept", true, true],
				["2", "", false, true],
			],
		);
		// Everyone approved already, and nobody skipped.
		assert.deepEqual(await approve(db, ["1", "2"], members, roleIds, by), {
			refused: "unchanged",
		});
		// Nobody to approve, but someone skipped: no entry.
		assert.deepEqual(await approve(db, ["3"], members, roleIds, by), {
			skipped: ["3"],
		});
		assert.deepEqual(await logActions(db), ["note", "approve"]);
	});

	it("clears every approval of the approved Foxholers named, keeping a note's record", async () => {
		const db = await testDatabase();
		await note(db, "", "kept", members.get("1"));
		await approve(db, ["1", "2"], members, roleIds, by);
		assert.deepEqual(await clearApprovals(db, ["1", "2", "3"], by), {
			cleared: 2,
		});
		assert.deepEqual(
			[...(await readRecords(db)).values()].map((r) => [
				r.memberId,
				r.approvedInternal || r.approvedExternal,
			]),
			[["1", false]],
		);
		assert.deepEqual(await clearApprovals(db, ["1", "2"], by), {
			refused: "unchanged",
		});
		assert.deepEqual(await logActions(db), [
			"note",
			"approve",
			"clear_approval",
		]);
	});

	it("clears only the removed role's approval after a removal, with no log entry", async () => {
		const db = await testDatabase();
		await approve(db, ["1", "2"], members, roleIds, by);
		assert.equal(await clearApprovalForRemoval(db, "1", "internal"), true);
		assert.equal(await clearApprovalForRemoval(db, "1", "internal"), false);
		assert.equal(await clearApprovalForRemoval(db, "2", "external"), true);
		const records = await readRecords(db);
		assert.deepEqual(
			[...records.values()].map((r) => [
				r.memberId,
				r.approvedInternal,
				r.approvedExternal,
			]),
			[["1", false, true]],
		);
		assert.deepEqual(await logActions(db), ["approve"]);
	});
});

describe("reports", () => {
	const planned = ["a", "b"].map((id) => ({
		id,
		displayName: id,
		username: id,
		role: "internal" as const,
	}));

	it("records each member's result and how the action ended, once", async () => {
		const db = await testDatabase();
		const id = await startReport(
			db,
			{ kind: "removal", roles: ["internal"], members: planned },
			by,
		);
		const [a, b] = planned.map((m) => reportMember(m, { result: "pending" }));
		assert.ok(a && b);
		const failed = reportMember(b, { result: "failed", failure: "no access" });
		await writeReport(db, id, [a, failed], {
			outcome: "stopped",
			stoppedBy: "Other.R",
		});
		await writeReport(db, id, [a, { ...b, result: "changed" }], {
			outcome: "done",
		});

		const report = await latestReport(db);
		assert.ok(report);
		assert.deepEqual(
			report.members.map((m) => [m.id, m.result]),
			[
				["a", "pending"],
				["b", "failed"],
			],
		);
		assert.deepEqual(
			[report.outcome, report.stoppedBy, outcomeOf(report, undefined)],
			["stopped", "Other.R", "stopped"],
		);
	});

	it("merges saves and reports into one log, newest first", async () => {
		const db = await testDatabase();
		const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
		const save = { ...by, action: "note" as const, members: [] };
		await db.insert(foxholeLog).values([
			{ ...save, at: at(1) },
			{ ...save, at: at(3) },
		]);
		await db.insert(foxholeReports).values({
			...by,
			kind: "re_add",
			roles: ["internal"],
			members: [],
			startedAt: at(2),
		});
		assert.deepEqual(
			(await recentLog(db, 2)).map((e) => [e.type, e.at]),
			[
				["save", at(3)],
				["report", at(2)],
			],
		);
	});
});

describe("the Foxhole group", () => {
	it("is 323 until saved, and each save moves the version on with a change log entry", async () => {
		const db = await testDatabase();
		assert.deepEqual(await readFoxholeGroup(db), { groupId: 323, version: 0 });
		assert.deepEqual(
			await saveFoxholeGroup(db, { version: 0, groupId: 400 }, by),
			{ saved: 1 },
		);
		assert.deepEqual(
			await saveFoxholeGroup(db, { version: 1, groupId: 323 }, by),
			{ saved: 2 },
		);
		const entries = await db.select().from(changeLog).orderBy(changeLog.id);
		assert.deepEqual(
			entries.map((e) => [e.action, e.diff]),
			[
				["foxhole_group", { foxhole_group: { before: 323, after: 400 } }],
				["foxhole_group", { foxhole_group: { before: 400, after: 323 } }],
			],
		);
	});

	it("refuses a stale form and no change, and writes nothing", async () => {
		const db = await testDatabase();
		assert.deepEqual(
			await saveFoxholeGroup(db, { version: 0, groupId: 323 }, by),
			{ refused: "unchanged" },
		);
		await saveFoxholeGroup(db, { version: 0, groupId: 400 }, by);
		for (const [version, groupId, refused] of [
			[0, 500, "stale"],
			[1, 400, "unchanged"],
		] as const) {
			assert.deepEqual(await saveFoxholeGroup(db, { version, groupId }, by), {
				refused,
			});
		}
		assert.deepEqual(await readFoxholeGroup(db), { groupId: 400, version: 1 });
		assert.equal((await db.select().from(changeLog)).length, 1);
	});
});
