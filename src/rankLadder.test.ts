import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Database } from "./db/index.ts";
import { changeLog } from "./db/schema.ts";
import { testDatabase } from "./db/testing.ts";
import {
	type LadderRoles,
	ladderDrift,
	missingRoles,
	rankLadder,
	ranks,
	readRankLadder,
	saveRankRoles,
} from "./rankLadder.ts";

const ladder = rankLadder({
	ranks: { GEN: "gen", SGT: "sgt", PVT: "pvt" },
	discharged: "dis",
});

describe("the rank ladder", () => {
	it("tells a Cav member and their rank from the roles they hold", () => {
		for (const [roleIds, rank, cavMember] of [
			[["pvt", "sgt", "other"], "SGT", true],
			[["pvt"], "PVT", true],
			[["other"], undefined, false],
			[[], undefined, false],
			// A discharged trooper keeps their rank role, and counts for no Cav member.
			[["sgt", "dis"], "SGT", false],
		] as const) {
			assert.equal(ladder.rank(roleIds), rank, roleIds.join());
			assert.equal(ladder.cavMember(roleIds), cavMember, roleIds.join());
		}
	});

	it("reports the rank roles and Discharged role the guild lacks", () => {
		assert.deepEqual(missingRoles(ladder, new Set(["sgt"])), {
			ranks: ["GEN", "PVT"],
			discharged: true,
		});
		assert.deepEqual(
			missingRoles(ladder, new Set(["gen", "sgt", "pvt", "dis"])),
			{
				ranks: [],
				discharged: false,
			},
		);
	});

	it("reports each place where the milpacs ranks differ from the ladder", () => {
		assert.deepEqual(ladderDrift(ranks), []);
		const swapped = ["GEN", "GOA", ...ranks.slice(2)];
		assert.deepEqual(
			ladderDrift([...swapped, "NEW"]).map((d) => [d.code, d.api]),
			[
				["GOA", "GEN"],
				["GEN", "GOA"],
				[undefined, "NEW"],
			],
		);
	});
});

const by = { forumUserId: 42, forumUsername: "Example.R" };
const eligible = new Set(["a", "b", "c", "d"]);
const save = (db: Database, version: number, roles: LadderRoles) =>
	saveRankRoles(
		db,
		{ version, confirmed: null, ...roles },
		{ eligible, members: undefined },
		by,
	);

describe("saving the rank roles", () => {
	it("uses the role IDs in code until the first save, and only the saved roles after", async () => {
		const db = await testDatabase();
		const before = await readRankLadder(db);
		assert.equal(before.version, 0);
		const codeSgt = before.ladder.roles.ranks.SGT ?? "";
		assert.equal(before.ladder.rank([codeSgt]), "SGT");
		assert.ok(before.ladder.discharged([before.ladder.roles.discharged ?? ""]));

		assert.deepEqual(
			await saveRankRoles(
				db,
				{ version: 0, confirmed: null, ranks: { SGT: "a" }, discharged: "" },
				{ eligible: new Set(["a", codeSgt]), members: undefined },
				by,
			),
			{ saved: 1 },
		);
		const after = await readRankLadder(db);
		assert.equal(after.version, 1);
		assert.equal(after.ladder.rank(["a"]), "SGT");
		assert.equal(after.ladder.rank([codeSgt]), undefined);
		assert.equal(after.ladder.roles.discharged, null);
	});

	it("logs each save with who made it and only the fields it changed", async () => {
		const db = await testDatabase();
		const saved = await readRankLadder(db);
		const roles = { ...saved.ladder.roles.ranks, SGT: "a", PVT: undefined };
		await save(db, 0, {
			ranks: roles,
			discharged: saved.ladder.roles.discharged,
		});
		await save(db, 1, { ranks: { ...roles, SGT: "b" }, discharged: "c" });

		const entries = await db.select().from(changeLog).orderBy(changeLog.id);
		assert.deepEqual(
			entries.map((e) => [e.forumUsername, e.action, e.diff]),
			[
				[
					"Example.R",
					"rank_roles",
					{
						SGT: { before: saved.ladder.roles.ranks.SGT, after: "a" },
						PVT: { before: saved.ladder.roles.ranks.PVT, after: null },
					},
				],
				[
					"Example.R",
					"rank_roles",
					{
						SGT: { before: "a", after: "b" },
						discharged: { before: saved.ladder.roles.discharged, after: "c" },
					},
				],
			],
		);
	});

	it("refuses a stale form, a role it may not place, a role in two places and no change, and writes nothing", async () => {
		const db = await testDatabase();
		await save(db, 0, { ranks: { SGT: "a" }, discharged: "b" });
		for (const [version, roles, refused] of [
			[0, { ranks: { SGT: "c" }, discharged: "b" }, "stale"],
			[7, { ranks: { SGT: "c" }, discharged: "b" }, "stale"],
			[1, { ranks: { SGT: "a", PVT: "z" }, discharged: "b" }, "ineligible"],
			[1, { ranks: { SGT: "a", PVT: "a" }, discharged: "b" }, "duplicate"],
			[1, { ranks: { SGT: "a" }, discharged: "a" }, "duplicate"],
			[1, { ranks: { SGT: "a" }, discharged: "b" }, "unchanged"],
		] as const) {
			assert.deepEqual(await save(db, version, roles), { refused });
		}
		const stored = await readRankLadder(db);
		assert.equal(stored.version, 1);
		assert.deepEqual(stored.ladder.roles, {
			ranks: { SGT: "a" },
			discharged: "b",
		});
		assert.equal((await db.select().from(changeLog)).length, 1);
	});

	it("keeps a role that is no longer eligible on its rank, and never moves it to another", async () => {
		const db = await testDatabase();
		await save(db, 0, { ranks: { SGT: "a", PVT: "b" }, discharged: null });
		// Role a was deleted.
		const gone = new Set(["b", "c"]);
		const resave = (ranks: LadderRoles["ranks"]) =>
			saveRankRoles(
				db,
				{ version: 1, confirmed: null, ranks, discharged: null },
				{ eligible: gone, members: undefined },
				by,
			);
		assert.deepEqual(await resave({ PVT: "a" }), { refused: "ineligible" });
		assert.deepEqual(await resave({ SGT: "a", PVT: "c" }), { saved: 2 });
	});

	it("saves a change that stops members counting as Cav members only once the admin confirms that count", async () => {
		const db = await testDatabase();
		await save(db, 0, { ranks: { SGT: "a", PVT: "b" }, discharged: null });
		const attempt = (
			roles: LadderRoles,
			members?: string[][],
			confirmed?: number | null,
		) =>
			saveRankRoles(
				db,
				{ version: 1, confirmed, ...roles },
				{ eligible, members },
				by,
			);
		const holders = [["a"], ["a", "c"], ["b"], ["d"]];
		const clearSgt = { ranks: { PVT: "b" }, discharged: null };

		// Clearing SGT drops its two holders, and setting c as the Discharged
		// role drops the SGT who holds it.
		assert.deepEqual(await attempt(clearSgt, holders), { dropped: 2 });
		assert.deepEqual(
			await attempt(
				{ ranks: { SGT: "a", PVT: "b" }, discharged: "c" },
				holders,
			),
			{ dropped: 1 },
		);
		// Without the member list the count is unknown.
		assert.deepEqual(await attempt(clearSgt), { dropped: null });
		// A count the admin saw that no longer holds asks again.
		assert.deepEqual(await attempt(clearSgt, holders, 1), { dropped: 2 });
		assert.deepEqual(await attempt(clearSgt, undefined, 2), { dropped: null });
		assert.equal((await readRankLadder(db)).version, 1);

		// A role moved to another rank, or a new rank, drops nobody, so it saves.
		assert.deepEqual(
			await attempt({
				ranks: { SGT: "d", PVT: "b", CPL: "a" },
				discharged: null,
			}),
			{ saved: 2 },
		);
		// Clearing CPL drops a's two holders, and the admin confirmed two.
		assert.deepEqual(
			await saveRankRoles(
				db,
				{
					version: 2,
					confirmed: 2,
					ranks: { SGT: "d", PVT: "b" },
					discharged: null,
				},
				{ eligible, members: holders },
				by,
			),
			{ saved: 3 },
		);
	});
});
