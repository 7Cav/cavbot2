import { desc, eq, sql } from "drizzle-orm";
import type { Database } from "./db/index.ts";
import { changeLog, joinersGroups } from "./db/schema.ts";
import type { Editor } from "./roleSet.ts";

// The forum groups whose members open the Joiners page (GLOSSARY.md, Joiners
// group).

type Reader = Pick<Database, "select">;

export async function readJoinersGroups(db: Reader) {
	const [row] = await db
		.select({
			groupIds: joinersGroups.groupIds,
			version: joinersGroups.version,
		})
		.from(joinersGroups);
	return row ?? { groupIds: [], version: 0 };
}

// The newest saves, newest first.
export const joinersGroupChanges = (db: Reader, limit = 10) =>
	db
		.select()
		.from(changeLog)
		.where(eq(changeLog.action, "joiners_groups"))
		.orderBy(desc(changeLog.id))
		.limit(limit);

// Saves the groups from a form that loaded them at `version`, with the change
// log entry in the same transaction. A refusal writes nothing.
export async function saveJoinersGroups(
	db: Database,
	posted: { version: number; groupIds: readonly number[] },
	by: Editor,
): Promise<{ saved: number } | { refused: "stale" | "unchanged" }> {
	return db.transaction(async (tx) => {
		const before = await readJoinersGroups(tx);
		if (posted.version !== before.version) return { refused: "stale" };
		const groupIds = [...new Set(posted.groupIds)].sort((a, b) => a - b);
		if (
			groupIds.length === before.groupIds.length &&
			groupIds.every((id) => before.groupIds.includes(id))
		)
			return { refused: "unchanged" };
		// A save between this read and the write moves the version on, so the
		// write matches no row and this save is stale.
		const [written] =
			before.version === 0
				? await tx
						.insert(joinersGroups)
						.values({ groupIds, version: 1 })
						.onConflictDoNothing()
						.returning()
				: await tx
						.update(joinersGroups)
						.set({ groupIds, version: sql`${joinersGroups.version} + 1` })
						.where(eq(joinersGroups.version, before.version))
						.returning();
		if (!written) return { refused: "stale" };
		await tx.insert(changeLog).values({
			...by,
			action: "joiners_groups",
			diff: { joiners_groups: { before: before.groupIds, after: groupIds } },
		});
		return { saved: written.version };
	});
}
