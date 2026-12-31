import type { Database } from "../db/index.ts";
import { log } from "../log.ts";
import type { Editor } from "../roleSet.ts";
import {
	type ActionSpec,
	actionName,
	actionRoles,
	type FoxholeRole,
	type MemberResult,
	type Members,
	type PlannedChange,
	plan,
	type RoleIds,
	reportMember,
	unmatchedOf,
} from "./core.ts";
import {
	clearApprovalForRemoval,
	readRecords,
	startReport,
	writeReport,
} from "./store.ts";

// The one slot every Foxhole action takes (GLOSSARY.md "Foxhole action"),
// from the Foxhole page or a /foxhole command, and the page's actions run
// member by member in the background. Discord comes in through FoxholeDiscord
// (discord.ts), so nothing here imports discord.js.

export type RoleWriter = {
	add(memberId: string, roleId: string, reason: string): Promise<unknown>;
	remove(memberId: string, roleId: string, reason: string): Promise<unknown>;
};

export type FoxholeDiscord = {
	roles: RoleWriter;
	// The members, or undefined until the member list is complete.
	members(): Members | undefined;
	roleIds(): RoleIds;
};

// The action holding the slot, as the page and a refused command show it.
export type Running = {
	name: string;
	// A forum username for a page action, a Discord username for a command.
	startedBy: string;
	done: number;
	total: number;
	// The members not yet reached that it will change, skips left out.
	toChange: number;
	// Set once a page action's report is written. A command has none.
	reportId?: number;
	stopPressedBy?: string;
};

// Report failure text and the commands' ❌ reasons, never Discord's own.
export const failures = {
	missingPermissions:
		"the bot needs Manage Roles and its role above the Foxhole role",
	roleDeleted: "the role may have been deleted",
	rejected: "Discord rejected the change",
} as const;

type Failure = { skip: "left" } | { failure: string; fault: boolean };

// discord.js's DiscordAPIError.code, read without importing discord.js.
const unknownMember = 10007;
const unknownRole = 10011;
const missingPermissions = 50013;

export function failureOf(err: unknown): Failure {
	const code =
		typeof err === "object" && err !== null && "code" in err
			? err.code
			: undefined;
	switch (code) {
		case unknownMember:
			return { skip: "left" };
		case missingPermissions:
			return { failure: failures.missingPermissions, fault: false };
		// A role deleted under a running action is a configuration fault.
		case unknownRole:
			return { failure: failures.roleDeleted, fault: true };
		default:
			return { failure: failures.rejected, fault: true };
	}
}

export type StartSpec = ActionSpec & { retryOf?: number };

export type StartResult =
	| { started: number; ended: Promise<void> }
	| { refused: "running"; running: Running }
	| { refused: "member-list" }
	| { refused: "role-missing"; roles: FoxholeRole[] }
	| { refused: "nobody-to-change" };

export type CommandResult =
	| { refused: "running"; running: Running }
	| { refused: "role-missing"; roles: FoxholeRole[] }
	// failed is the role the command stopped at, after those it changed.
	| {
			changed: FoxholeRole[];
			failed?: { role: FoxholeRole } & Failure;
	  };

// The reason Discord's audit log shows for a page action's role change.
function pageReason(spec: StartSpec, by: Editor) {
	const what =
		spec.kind === "re_add"
			? "re-add of approved Foxholers"
			: spec.kind === "roster_add"
				? `${spec.unit} roster add`
				: spec.kind;
	return `Panel: Foxhole ${what} by ${by.forumUsername} (forum user ${by.forumUserId})`;
}

const missing = (roles: FoxholeRole[], roleIds: RoleIds) =>
	roles.filter((role) => roleIds[role] === undefined);

// Callers have refused an action whose roles the guild lacks.
function roleIdOf(roleIds: RoleIds, role: FoxholeRole) {
	const id = roleIds[role];
	if (id === undefined) throw new Error(`no role ID for ${role}`);
	return id;
}

const grants = (kind: StartSpec["kind"]) =>
	kind !== "removal" && kind !== "purge";

type Settled = Exclude<MemberResult, { result: "pending" }>;

export function createFoxholeRuntime(db: Database, discord: FoxholeDiscord) {
	let current: Running | undefined;

	const change = (
		grant: boolean,
		memberId: string,
		roleId: string,
		reason: string,
	) =>
		grant
			? discord.roles.add(memberId, roleId, reason)
			: discord.roles.remove(memberId, roleId, reason);

	// A removal that went through clears the approval its preview named. A
	// clear that fails leaves the approval, and the row flags it.
	async function cleared(reportId: number, planned: PlannedChange) {
		if (!planned.clearApproval) return false;
		return clearApprovalForRemoval(db, planned.id, planned.role).catch(
			(err: unknown) => {
				log.error("foxhole_approval_not_cleared", {
					report_id: reportId,
					member_id: planned.id,
					err,
				});
				return false;
			},
		);
	}

	// Changes each planned member in turn, writing the report after each,
	// until all are through or someone presses Stop. The change in flight
	// always finishes. A progress write that fails doesn't stop the role
	// changes: the next write carries every member.
	async function run(
		grant: boolean,
		changes: PlannedChange[],
		roleIds: RoleIds,
		reason: string,
		slot: Running & { reportId: number },
	) {
		const { reportId } = slot;
		const counts = { changed: 0, skipped: 0, failed: 0, faults: 0 };
		const members = changes.map((c) => reportMember(c, { result: "pending" }));
		let firstFault: unknown;
		const settle = async (planned: PlannedChange): Promise<Settled> => {
			if (planned.skip) return { result: "skipped", skip: planned.skip };
			try {
				await change(
					grant,
					planned.id,
					roleIdOf(roleIds, planned.role),
					reason,
				);
			} catch (err) {
				const failure = failureOf(err);
				if ("skip" in failure) return { result: "skipped", skip: "left" };
				if (failure.fault) {
					counts.faults++;
					firstFault ??= err;
				}
				return { result: "failed", failure: failure.failure };
			}
			return (await cleared(reportId, planned))
				? { result: "changed", approvalCleared: true }
				: { result: "changed" };
		};
		try {
			for (const [index, planned] of changes.entries()) {
				if (slot.stopPressedBy !== undefined) break;
				const outcome = await settle(planned);
				counts[outcome.result]++;
				members[index] = reportMember(planned, outcome);
				await writeReport(db, reportId, members).catch((err: unknown) =>
					log.error("foxhole_report_write_failed", {
						report_id: reportId,
						err,
					}),
				);
				slot.done++;
				if (!planned.skip) slot.toChange--;
			}
			const stoppedBy = slot.stopPressedBy;
			await writeReport(
				db,
				reportId,
				members,
				stoppedBy === undefined
					? { outcome: "done" }
					: { outcome: "stopped", stoppedBy },
			);
			const fields = {
				report_id: reportId,
				action: slot.name,
				outcome: stoppedBy === undefined ? "done" : "stopped",
				...counts,
				not_attempted: changes.length - slot.done,
			};
			log.info("foxhole_action_ended", fields);
			if (counts.faults)
				log.error("foxhole_action_failed", { ...fields, err: firstFault });
			else if (counts.failed) log.warn("foxhole_action_failed", fields);
		} catch (err) {
			// The report stays unended, which reads as cut off (outcomeOf).
			log.error("foxhole_action_crashed", { report_id: reportId, err });
		} finally {
			current = undefined;
		}
	}

	return {
		// Starts a page action on the members its preview showed. Refused, it
		// writes nothing; otherwise it returns once the report is written and
		// runs on in the background. `ended` is for tests.
		async start(spec: StartSpec, by: Editor): Promise<StartResult> {
			if (current) return { refused: "running", running: { ...current } };
			const members = discord.members();
			if (!members) return { refused: "member-list" };
			const roleIds = discord.roleIds();
			const roles = actionRoles(spec);
			const absent = missing(roles, roleIds);
			if (absent.length) {
				// The names are configuration, so on-call hears of it. A command's
				// refusal tells only its member.
				log.error("foxhole_role_missing", { kind: spec.kind, roles: absent });
				return { refused: "role-missing", roles: absent };
			}

			const unit = spec.kind === "roster_add" ? spec.unit : undefined;
			const slot: Running = {
				name: actionName(spec.kind, roles, unit),
				startedBy: by.forumUsername,
				done: 0,
				total: 0,
				toChange: 0,
			};
			current = slot;
			try {
				const changes = plan(spec, members, await readRecords(db), roleIds);
				if (!changes.some((c) => !c.skip)) {
					current = undefined;
					return { refused: "nobody-to-change" };
				}
				const reportId = await startReport(
					db,
					{
						kind: spec.kind,
						roles,
						unit,
						retryOf: spec.retryOf,
						members: changes,
						unmatched: unmatchedOf(spec),
					},
					by,
				);
				const live = Object.assign(slot, {
					reportId,
					total: changes.length,
					toChange: changes.filter((c) => !c.skip).length,
				});
				log.info("foxhole_action_started", {
					report_id: reportId,
					action: slot.name,
					members: changes.length,
					forum_user_id: by.forumUserId,
					username: by.forumUsername,
				});
				const reason = pageReason(spec, by);
				const ended = run(grants(spec.kind), changes, roleIds, reason, live);
				return { started: reportId, ended };
			} catch (err) {
				current = undefined;
				throw err;
			}
		},

		// Stops the page action whose report has this ID after the change in
		// flight. The first press names who stopped it. False when that action
		// isn't the one running, so a Stop from a stale page stops nothing.
		stop(reportId: number, forumUsername: string) {
			if (current?.reportId === undefined || current.reportId !== reportId)
				return false;
			current.stopPressedBy ??= forumUsername;
			return true;
		},

		status: (): Running | undefined => current && { ...current },

		// The report of the action running now, for store.outcomeOf.
		liveReportId: () => current?.reportId,

		// A /foxhole add or remove on one member, holding the slot for its role
		// calls. It stops at the first role that fails.
		async command(one: {
			kind: "add" | "removal";
			memberId: string;
			roles: FoxholeRole[];
			by: { id: string; username: string };
		}): Promise<CommandResult> {
			if (current) return { refused: "running", running: { ...current } };
			const roleIds = discord.roleIds();
			const absent = missing(one.roles, roleIds);
			if (absent.length) return { refused: "role-missing", roles: absent };

			const typed = one.kind === "add" ? "add" : "remove";
			const reason = `/foxhole ${typed} by ${one.by.username} (${one.by.id})`;
			const slot: Running = {
				name: actionName(one.kind, one.roles),
				startedBy: one.by.username,
				done: 0,
				total: one.roles.length,
				toChange: one.roles.length,
			};
			current = slot;
			const changed: FoxholeRole[] = [];
			try {
				for (const role of one.roles) {
					try {
						await change(
							one.kind === "add",
							one.memberId,
							roleIdOf(roleIds, role),
							reason,
						);
					} catch (err) {
						const failure = failureOf(err);
						const fields = { member_id: one.memberId, role, typed, err };
						if ("fault" in failure && failure.fault)
							log.error("foxhole_command_failed", fields);
						else log.warn("foxhole_command_failed", fields);
						return { changed, failed: { role, ...failure } };
					}
					changed.push(role);
					slot.done++;
					slot.toChange--;
				}
				return { changed };
			} finally {
				current = undefined;
			}
		},
	};
}

export type FoxholeRuntime = ReturnType<typeof createFoxholeRuntime>;
