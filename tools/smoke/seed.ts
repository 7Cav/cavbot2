import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { changeLog, foxholeGroup } from "../../src/db/schema.ts";
import {
	readJoinersGroups,
	saveJoinersGroups,
} from "../../src/joinersGroups.ts";
import { foxholeGroupId } from "./forum.ts";

const by = { forumUserId: 0, forumUsername: "smoke up" };

// Saves the Foxhole manager persona's group as the Foxhole group and no
// Joiners groups, so a save from an earlier run doesn't move where the
// personas land. src/foxhole/store.ts has the panel's save, but it imports
// src/env.ts, which reads the bot's env at import.
export async function seedPersonaGroups(dsn: string) {
	const client = postgres(dsn, { max: 1, onnotice: () => {} });
	const db = drizzle({ client });
	try {
		await db.transaction(async (tx) => {
			const [row] = await tx.select().from(foxholeGroup);
			// No row is group 323, the persona's.
			if (!row || row.groupId === foxholeGroupId) return;
			await tx.update(foxholeGroup).set({
				groupId: foxholeGroupId,
				version: sql`${foxholeGroup.version} + 1`,
			});
			await tx.insert(changeLog).values({
				...by,
				action: "foxhole_group",
				diff: { foxhole_group: { before: row.groupId, after: foxholeGroupId } },
			});
		});
		const joiners = await readJoinersGroups(db);
		if (joiners.groupIds.length)
			await saveJoinersGroups(
				db,
				{ version: joiners.version, groupIds: [] },
				by,
			);
	} finally {
		await client.end();
	}
}
