import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/index.ts";
import {
	changeLog,
	foxholeGroup,
	foxholeLog,
	foxholeRecords,
	foxholeReports,
	type LoggedMember,
} from "../db/schema.ts";
import type { Editor } from "../roleSet.ts";
import {
	type ActionKind,
	approvedRoles,
	type FoxholeRecord,
	type FoxholeRole,
	heldRoles,
	type Member,
	type Members,
	type Names,
	namesOf,
	type ReportMember,
	type RoleIds,
	reportMember,
	type Unit,
	type Unmatched,
} from "./core.ts";

type Reader = Pick<Database, "select">;

const record = {
	memberId: foxholeRecords.memberId,
	note: foxholeRecords.note,
	approvedInternal: foxholeRecords.approvedInternal,
	approvedExternal: foxholeRecords.approvedExternal,
	displayName: foxholeRecords.displayName,
	username: foxholeRecords.username,
};

// Every Foxhole record by member ID.
export async function readRecords(db: Reader) {
	const rows = await db.select(record).from(foxholeRecords);
	return new Map<string, FoxholeRecord>(rows.map((r) => [r.memberId, r]));
}

// The CHECK keeps a row from standing empty, so a write that would empty
// one deletes it instead.
const drop = (tx: Pick<Database, "delete">, memberIds: string[]) =>
	tx.delete(foxholeRecords).where(inArray(foxholeRecords.memberId, memberIds));

export type NoteRefusal = "stale" | "unchanged" | "not-holder";

// Saves a member's note over the note the form loaded (`before`), with its
// log entry in one transaction. `member` is the member as the member list
// shows them, undefined when it doesn't. A note is started only on a
// Foxhole role holder; a member with a record already keeps theirs whatever
// they hold. An empty note clears it. `saved` is the record after the save,
// null once it holds nothing.
export async function saveNote(
	db: Database,
	posted: { memberId: string; before: string; note: string },
	member: Member | undefined,
	roleIds: RoleIds,
	by: Editor,
): Promise<{ saved: FoxholeRecord | null } | { refused: NoteRefusal }> {
	const { memberId } = posted;
	const note = posted.note.trim();
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select(record)
			.from(foxholeRecords)
			.where(eq(foxholeRecords.memberId, memberId))
			.for("update");
		const stored = row?.note ?? "";
		if (note === stored) return { refused: "unchanged" };
		if (stored !== posted.before) return { refused: "stale" };

		let saved: FoxholeRecord | null = null;
		let names: Names;
		if (!row) {
			if (!member || !heldRoles(member, roleIds).length)
				return { refused: "not-holder" };
			names = namesOf(member);
			// A missing row locks nothing, so a note started meanwhile wins.
			const [written] = await tx
				.insert(foxholeRecords)
				.values({ memberId, note, ...names })
				.onConflictDoNothing()
				.returning(record);
			if (!written) return { refused: "stale" };
			saved = written;
		} else {
			const { displayName, username } = member ? namesOf(member) : row;
			names = { displayName, username };
			if (!note && !approvedRoles(row).length) await drop(tx, [memberId]);
			else {
				const [written] = await tx
					.update(foxholeRecords)
					.set({ note, ...names, updatedAt: sql`now()` })
					.where(eq(foxholeRecords.memberId, memberId))
					.returning(record);
				saved = written ?? null;
			}
		}
		await tx.insert(foxholeLog).values({
			...by,
			action: "note",
			members: [
				{
					id: memberId,
					displayName: names.displayName,
					username: names.username,
				},
			],
			note: { before: stored, after: note },
		});
		return { saved };
	});
}

// Gives each member an approval for each Foxhole role they hold and have no
// approval for, with one log entry. Members who hold no Foxhole role, those
// who left included, are skipped. With nobody to approve it writes nothing,
// and with nobody skipped either it is refused.
export async function approve(
	db: Database,
	memberIds: readonly string[],
	members: Members,
	roleIds: RoleIds,
	by: Editor,
): Promise<{ skipped: string[] } | { refused: "unchanged" }> {
	return db.transaction(async (tx) => {
		const ids = [...new Set(memberIds)];
		const records = await tx
			.select(record)
			.from(foxholeRecords)
			.where(inArray(foxholeRecords.memberId, ids));
		const skipped: string[] = [];
		const logged: LoggedMember[] = [];
		for (const id of ids) {
			const member = members.get(id);
			const held = member ? heldRoles(member, roleIds) : [];
			if (!member || !held.length) {
				skipped.push(id);
				continue;
			}
			const was = records.find((r) => r.memberId === id);
			const roles = held.filter((r) => !approvedRoles(was).includes(r));
			if (!roles.length) continue;
			const names = namesOf(member);
			await tx
				.insert(foxholeRecords)
				.values({
					memberId: id,
					...names,
					approvedInternal: roles.includes("internal"),
					approvedExternal: roles.includes("external"),
				})
				.onConflictDoUpdate({
					target: foxholeRecords.memberId,
					set: {
						...names,
						approvedInternal: sql`${foxholeRecords.approvedInternal} or excluded.approved_internal`,
						approvedExternal: sql`${foxholeRecords.approvedExternal} or excluded.approved_external`,
						updatedAt: sql`now()`,
					},
				});
			logged.push({ id, ...names, roles });
		}
		if (!logged.length)
			return skipped.length ? { skipped } : { refused: "unchanged" };
		await tx
			.insert(foxholeLog)
			.values({ ...by, action: "approve", members: logged });
		return { skipped };
	});
}

// Clears every approval of each approved Foxholer named, with one log entry
// naming them under their records' names. Nobody approved among them is
// refused, and writes nothing.
export async function clearApprovals(
	db: Database,
	memberIds: readonly string[],
	by: Editor,
): Promise<{ cleared: number } | { refused: "unchanged" }> {
	return db.transaction(async (tx) => {
		const ids = [...new Set(memberIds)];
		const before = await tx
			.select(record)
			.from(foxholeRecords)
			.where(inArray(foxholeRecords.memberId, ids))
			.for("update");
		const approved = before.filter((r) => approvedRoles(r).length);
		if (!approved.length) return { refused: "unchanged" };
		const having = (keep: boolean) =>
			approved.filter((r) => !!r.note === keep).map((r) => r.memberId);
		await drop(tx, having(false));
		await tx
			.update(foxholeRecords)
			.set({
				approvedInternal: false,
				approvedExternal: false,
				updatedAt: sql`now()`,
			})
			.where(inArray(foxholeRecords.memberId, having(true)));
		await tx.insert(foxholeLog).values({
			...by,
			action: "clear_approval",
			members: approved.map((r) => ({
				id: r.memberId,
				displayName: r.displayName,
				username: r.username,
				roles: approvedRoles(r),
			})),
		});
		return { cleared: approved.length };
	});
}

// Clears one role's approval after a removal took that role, with no log
// entry of its own: the removal's report records it. True when the member
// had one.
export async function clearApprovalForRemoval(
	db: Database,
	memberId: string,
	role: FoxholeRole,
) {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select(record)
			.from(foxholeRecords)
			.where(eq(foxholeRecords.memberId, memberId))
			.for("update");
		const approved = approvedRoles(row);
		if (!approved.includes(role)) return false;
		if (!row?.note && approved.length === 1) await drop(tx, [memberId]);
		else
			await tx
				.update(foxholeRecords)
				.set({
					[role === "internal" ? "approvedInternal" : "approvedExternal"]:
						false,
					updatedAt: sql`now()`,
				})
				.where(eq(foxholeRecords.memberId, memberId));
		return true;
	});
}

export type Report = typeof foxholeReports.$inferSelect;

// Starts an action's report with every planned member pending, and returns
// its ID.
export async function startReport(
	db: Database,
	start: {
		kind: ActionKind;
		roles: FoxholeRole[];
		unit?: Unit["name"];
		retryOf?: number;
		members: readonly (Names & {
			id: string;
			role: FoxholeRole;
			trooper?: string;
		})[];
		unmatched?: Unmatched[];
	},
	by: Editor,
) {
	const [row] = await db
		.insert(foxholeReports)
		.values({
			...by,
			kind: start.kind,
			roles: start.roles,
			unit: start.unit,
			retryOf: start.retryOf,
			members: start.members.map((m) => reportMember(m, { result: "pending" })),
			unmatched: start.unmatched,
		})
		.returning({ id: foxholeReports.id });
	if (!row) throw new Error("the report insert returned no row");
	return row.id;
}

// Writes a report's members as they stand, and with `end` ends it. Each
// write carries every member, so a later one repairs one that failed. An
// ended report changes no more.
export async function writeReport(
	db: Database,
	reportId: number,
	members: ReportMember[],
	end?: { outcome: "done" } | { outcome: "stopped"; stoppedBy: string },
) {
	await db
		.update(foxholeReports)
		.set({
			members,
			...(end && {
				endedAt: sql`now()`,
				outcome: end.outcome,
				stoppedBy: end.outcome === "stopped" ? end.stoppedBy : null,
			}),
		})
		.where(
			and(eq(foxholeReports.id, reportId), isNull(foxholeReports.endedAt)),
		);
}

// How a report's action stands. One never ended that isn't the action
// running now was cut off by a restart, or by an end write that failed.
export const outcomeOf = (
	report: Pick<Report, "id" | "endedAt" | "outcome">,
	liveReportId: number | undefined,
) =>
	report.outcome ??
	(report.id === liveReportId ? ("running" as const) : ("restart" as const));

export async function latestReport(db: Reader): Promise<Report | undefined> {
	const [row] = await db
		.select()
		.from(foxholeReports)
		.orderBy(desc(foxholeReports.id))
		.limit(1);
	return row;
}

export type LogEntry =
	| { type: "save"; at: Date; save: typeof foxholeLog.$inferSelect }
	| { type: "report"; at: Date; report: Report };

// The Foxhole change log: saves and reports, newest first.
export async function recentLog(db: Reader, limit = 10): Promise<LogEntry[]> {
	const [saves, reports] = await Promise.all([
		db.select().from(foxholeLog).orderBy(desc(foxholeLog.id)).limit(limit),
		db
			.select()
			.from(foxholeReports)
			.orderBy(desc(foxholeReports.id))
			.limit(limit),
	]);
	return [
		...saves.map((save) => ({ type: "save" as const, at: save.at, save })),
		...reports.map((report) => ({
			type: "report" as const,
			at: report.startedAt,
			report,
		})),
	]
		.sort((a, b) => b.at.getTime() - a.at.getTime())
		.slice(0, limit);
}

export const defaultFoxholeGroupId = 323;

// The Foxhole group, 323 at version 0 until a panel admin saves one.
export async function readFoxholeGroup(db: Reader) {
	const [row] = await db
		.select({ groupId: foxholeGroup.groupId, version: foxholeGroup.version })
		.from(foxholeGroup);
	return row ?? { groupId: defaultFoxholeGroupId, version: 0 };
}

// The newest saves of the Foxhole group, newest first.
export const foxholeGroupChanges = (db: Reader, limit = 10) =>
	db
		.select()
		.from(changeLog)
		.where(eq(changeLog.action, "foxhole_group"))
		.orderBy(desc(changeLog.id))
		.limit(limit);

// Saves the Foxhole group from a form that loaded it at `version`, with the
// change log entry in the same transaction. A refusal writes nothing.
export async function saveFoxholeGroup(
	db: Database,
	posted: { version: number; groupId: number },
	by: Editor,
): Promise<{ saved: number } | { refused: "stale" | "unchanged" }> {
	return db.transaction(async (tx) => {
		const before = await readFoxholeGroup(tx);
		if (posted.version !== before.version) return { refused: "stale" };
		if (posted.groupId === before.groupId) return { refused: "unchanged" };
		const { groupId } = posted;
		// A save between this read and the write moves the version on, so the
		// write matches no row and this save is stale.
		const [written] =
			before.version === 0
				? await tx
						.insert(foxholeGroup)
						.values({ groupId, version: 1 })
						.onConflictDoNothing()
						.returning()
				: await tx
						.update(foxholeGroup)
						.set({ groupId, version: sql`${foxholeGroup.version} + 1` })
						.where(eq(foxholeGroup.version, before.version))
						.returning();
		if (!written) return { refused: "stale" };
		await tx.insert(changeLog).values({
			...by,
			action: "foxhole_group",
			diff: { foxhole_group: { before: before.groupId, after: groupId } },
		});
		return { saved: written.version };
	});
}
