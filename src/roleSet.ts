import { desc, eq, sql } from "drizzle-orm";
import type { Database } from "./db/index.ts";
import * as schema from "./db/schema.ts";

// A set of roles a panel admin sets for the whole server, each in a table of
// one row. Its change log entries carry its action, which also keys the diff.
export type RoleSet = {
	table: typeof schema.immuneRoles;
	action: "immune_roles" | "moderator_roles" | "ao_roles" | "recording_roles";
};

// The roles whose holders /warn refuses (GLOSSARY.md, Immune role).
export const immuneRoles: RoleSet = {
	table: schema.immuneRoles,
	action: "immune_roles",
};

// The moderator roles of every hub (GLOSSARY.md, Moderator role). Each hub
// adds its own.
export const moderatorRoles: RoleSet = {
	table: schema.moderatorRoles,
	action: "moderator_roles",
};

// The roles the Joiners page counts new members by (GLOSSARY.md, AO role).
export const aoRoles: RoleSet = {
	table: schema.aoRoles,
	action: "ao_roles",
};

// The roles whose holders may use /record (GLOSSARY.md, Recording role).
export const recordingRoles: RoleSet = {
	table: schema.recordingRoles,
	action: "recording_roles",
};

type Reader = Pick<Database, "select">;

export async function readRoleSet(db: Reader, { table }: RoleSet) {
	const [row] = await db
		.select({ roleIds: table.roleIds, version: table.version })
		.from(table);
	return row ?? { roleIds: [], version: 0 };
}

// The forum user a save is recorded against.
export type Editor = { forumUserId: number; forumUsername: string };

export type Refusal = "stale" | "ineligible" | "unchanged";

export const sameSet = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((id) => b.includes(id));

// The posted roles once each, or undefined when one may not be added. A
// posted role must be eligible, or already stored: a deleted role stays until
// someone removes it.
export function acceptedRoles(
	posted: readonly string[],
	stored: readonly string[],
	eligible: ReadonlySet<string>,
) {
	const roleIds = [...new Set(posted)].sort();
	return roleIds.every((id) => eligible.has(id) || stored.includes(id))
		? roleIds
		: undefined;
}

// Saves a role set from a form that loaded it at `version`, with the change
// log entry in the same transaction. A refusal writes nothing.
export async function saveRoleSet(
	db: Database,
	{ table, action }: RoleSet,
	posted: { version: number; roleIds: readonly string[] },
	eligible: ReadonlySet<string>,
	by: Editor,
): Promise<{ saved: number } | { refused: Refusal }> {
	return db.transaction(async (tx) => {
		const before = await readRoleSet(tx, { table, action });
		if (posted.version !== before.version) return { refused: "stale" };
		const roleIds = acceptedRoles(posted.roleIds, before.roleIds, eligible);
		if (!roleIds) return { refused: "ineligible" };
		if (sameSet(roleIds, before.roleIds)) return { refused: "unchanged" };

		// A save that lands between this read and the write moves the version
		// on, so the write matches no row and this save is stale.
		const [written] =
			before.version === 0
				? await tx
						.insert(table)
						.values({ roleIds, version: 1 })
						.onConflictDoNothing()
						.returning()
				: await tx
						.update(table)
						.set({ roleIds, version: sql`${table.version} + 1` })
						.where(eq(table.version, before.version))
						.returning();
		if (!written) return { refused: "stale" };
		await tx.insert(schema.changeLog).values({
			...by,
			action,
			diff: {
				[action]: { before: before.roleIds.toSorted(), after: roleIds },
			},
		});
		return { saved: written.version };
	});
}

// The newest saves of a role set, newest first.
export const roleSetChanges = (db: Database, { action }: RoleSet, limit = 10) =>
	db
		.select()
		.from(schema.changeLog)
		.where(eq(schema.changeLog.action, action))
		.orderBy(desc(schema.changeLog.id))
		.limit(limit);
