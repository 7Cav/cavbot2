import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Database } from "./db/index.ts";
import { changeLog } from "./db/schema.ts";
import { testDatabase } from "./db/testing.ts";
import { immuneRoles, readRoleSet, saveRoleSet } from "./roleSet.ts";

const by = { forumUserId: 42, forumUsername: "Example.R" };
const eligible = new Set(["1", "2", "3"]);
const save = (db: Database, version: number, roleIds: string[]) =>
	saveRoleSet(db, immuneRoles, { version, roleIds }, eligible, by);

describe("saving a role set", () => {
	it("saves each change with who made it, and moves the version on", async () => {
		const db = await testDatabase();
		assert.deepEqual(await save(db, 0, ["2", "1", "2"]), { saved: 1 });
		assert.deepEqual(await save(db, 1, ["3"]), { saved: 2 });

		assert.deepEqual(await readRoleSet(db, immuneRoles), {
			roleIds: ["3"],
			version: 2,
		});
		const entries = await db.select().from(changeLog).orderBy(changeLog.id);
		assert.deepEqual(
			entries.map((e) => [e.forumUserId, e.forumUsername, e.diff]),
			[
				[42, "Example.R", { immune_roles: { before: [], after: ["1", "2"] } }],
				[
					42,
					"Example.R",
					{ immune_roles: { before: ["1", "2"], after: ["3"] } },
				],
			],
		);
	});

	it("refuses a stale form, a role it may not add, and no change, and writes nothing", async () => {
		const db = await testDatabase();
		await save(db, 0, ["1"]);
		for (const [version, roleIds, refused] of [
			[0, ["2"], "stale"],
			[7, ["2"], "stale"],
			[1, ["1", "9"], "ineligible"],
			[1, ["1", "1"], "unchanged"],
		] as const) {
			assert.deepEqual(await save(db, version, [...roleIds]), { refused });
		}
		assert.deepEqual(await readRoleSet(db, immuneRoles), {
			roleIds: ["1"],
			version: 1,
		});
		assert.equal((await db.select().from(changeLog)).length, 1);
	});

	it("keeps a role that is no longer eligible until someone removes it", async () => {
		const db = await testDatabase();
		await save(db, 0, ["1", "3"]);
		// Roles 1 and 3 were deleted.
		const gone = new Set(["2"]);
		assert.deepEqual(
			await saveRoleSet(
				db,
				immuneRoles,
				{ version: 1, roleIds: ["3", "1"] },
				gone,
				by,
			),
			{ refused: "unchanged" },
		);
		assert.deepEqual(
			await saveRoleSet(
				db,
				immuneRoles,
				{ version: 1, roleIds: ["1"] },
				gone,
				by,
			),
			{ saved: 2 },
		);
		assert.deepEqual(
			await saveRoleSet(
				db,
				immuneRoles,
				{ version: 2, roleIds: ["1", "3"] },
				gone,
				by,
			),
			{ refused: "ineligible" },
		);
	});
});
