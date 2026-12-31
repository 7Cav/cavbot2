import { type } from "arktype";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { searchRosterByPosition } from "../cavApi.ts";
import type { Database } from "../db/index.ts";
import {
	type ActionSpec,
	actionName,
	actionRoles,
	approvedRoles,
	estimate,
	type FoxholeRole,
	findUnit,
	foxholeRoles,
	type HolderRow,
	heldRoles,
	holderList,
	holderRow,
	matchLines,
	maxPasteLines,
	misses,
	type PastedLine,
	plan,
	type ReportMember,
	type RoleIds,
	type RosterRow,
	rosterRows,
	type Unmatched,
	units,
} from "../foxhole/core.ts";
import type { readMembers } from "../foxhole/discord.ts";
import type { FoxholeRuntime } from "../foxhole/runtime.ts";
import {
	approve,
	clearApprovals,
	type LogEntry,
	latestReport,
	outcomeOf,
	type Report,
	readRecords,
	recentLog,
	saveNote,
} from "../foxhole/store.ts";
import { log } from "../log.ts";
import { readRankLadder } from "../rankLadder.ts";
import { editor } from "./auth.ts";
import { json } from "./body.ts";
import type { PanelEnv } from "./server.ts";

// The Foxhole page's API (GLOSSARY.md "Foxhole roles"), mounted at
// /api/foxhole. A preview plans an action over the member list, and its
// Confirm posts what the preview showed: the member IDs, a roster add's
// troopers, or a purge's and a re-add's role changes.

export type FoxholeDeps = {
	runtime: FoxholeRuntime;
	members: typeof readMembers;
	roleIds: () => RoleIds;
	roster: typeof searchRosterByPosition;
};

const Role = type("'internal' | 'external'");
const Scope = type("'internal' | 'external' | 'both'");
const Unit = type.enumerated(...units.map((u) => u.name));
const Ids = type("string[]");
const Pairs = type({ id: "string", role: Role }).array();
const Troopers = type({ trooper: "string", "memberId?": "string" }).array();
const UnmatchedLines = type({
	line: "number.integer",
	text: "string",
	reason: "'no-match' | 'no-such-id'",
})
	.or({
		line: "number.integer",
		text: "string",
		reason: "'same-member'",
		sameAs: "number.integer",
	})
	.or({
		line: "number.integer",
		text: "string",
		reason: "'too-many' | 'none-picked'",
		matches: "number.integer",
	})
	.array()
	.atMostLength(maxPasteLines);
const retry = { "retryOf?": "number.integer > 0" } as const;

const PreviewBody = type({ kind: "'add'", role: Role, text: "string" })
	.or({ kind: "'removal'", role: Role, memberIds: Ids })
	// With troopers, a Retry's misses and no roster fetch.
	.or({ kind: "'roster_add'", unit: Unit, "troopers?": Troopers })
	.or({ kind: "'purge'", scope: Scope, "pairs?": Pairs })
	.or({ kind: "'re_add'", "pairs?": Pairs });
export type PreviewBody = typeof PreviewBody.infer;

const ActionBody = type({
	kind: "'add'",
	role: Role,
	memberIds: Ids,
	"unmatched?": UnmatchedLines,
	...retry,
})
	.or({
		kind: "'removal'",
		role: Role,
		memberIds: Ids,
		"clearApprovals?": Ids,
		...retry,
	})
	.or({ kind: "'roster_add'", unit: Unit, troopers: Troopers, ...retry })
	.or({ kind: "'purge'", scope: Scope, pairs: Pairs, ...retry })
	.or({ kind: "'re_add'", pairs: Pairs, ...retry });

const NoteBody = type({ before: "string", note: "string" });
const ApprovalsBody = type({ op: "'approve' | 'clear'", memberIds: Ids });
const StopBody = type({ reportId: "number.integer" });

const count = <T>(items: readonly T[], keep: (item: T) => boolean) =>
	items.filter(keep).length;

function tally(members: readonly ReportMember[], unmatched: Unmatched[]) {
	const of = (result: ReportMember["result"]) =>
		count(members, (m) => m.result === result);
	return {
		changed: of("changed"),
		// A roster add skips a trooper with no Discord account before it starts.
		skipped: of("skipped") + count(unmatched, (u) => u.reason === "no-discord"),
		failed: of("failed"),
		notAttempted: of("pending"),
		addedNobody: count(unmatched, (u) => "line" in u),
	};
}

// The preview a Retry opens: the report's misses, in the action that
// missed them. None while it runs, with nothing missed, or for a unit no
// longer in the registry.
function retryOf(report: Report): PreviewBody | null {
	const missed = misses(report.members);
	const ids = [...new Set(missed.map((m) => m.id))];
	const pairs = missed.map(({ id, role }) => ({ id, role }));
	const [role] = report.roles;
	if (!ids.length || !role) return null;
	switch (report.kind) {
		case "add":
			// A line holding an ID matches that member alone.
			return { kind: "add", role, text: ids.join("\n") };
		case "removal":
			return { kind: "removal", role, memberIds: ids };
		case "roster_add": {
			const unit = report.unit ? findUnit(report.unit) : undefined;
			// A report from before forum names were kept has its Discord names.
			const troopers = missed.map((m) => ({
				trooper: m.trooper ?? m.displayName,
				memberId: m.id,
			}));
			return unit ? { kind: "roster_add", unit: unit.name, troopers } : null;
		}
		case "purge":
			return {
				kind: "purge",
				scope: report.roles.length > 1 ? "both" : role,
				pairs,
			};
		case "re_add":
			return { kind: "re_add", pairs };
	}
}

function reportView(report: Report, live: number | undefined) {
	const outcome = outcomeOf(report, live);
	return {
		id: report.id,
		name: actionName(report.kind, report.roles, report.unit),
		by: report.forumUsername,
		outcome,
		counts: tally(report.members, report.unmatched),
		kind: report.kind,
		roles: report.roles,
		unit: report.unit,
		retryOf: report.retryOf,
		startedAt: report.startedAt.toISOString(),
		endedAt: report.endedAt?.toISOString() ?? null,
		stoppedBy: report.stoppedBy,
		members: report.members,
		unmatched: report.unmatched,
		retry: outcome === "running" ? null : retryOf(report),
	};
}

const logView = (entry: LogEntry, live: number | undefined) =>
	entry.type === "save"
		? {
				type: "save" as const,
				id: entry.save.id,
				at: entry.at.toISOString(),
				by: entry.save.forumUsername,
				action: entry.save.action,
				members: entry.save.members,
				note: entry.save.note,
			}
		: {
				type: "report" as const,
				at: entry.at.toISOString(),
				...reportView(entry.report, live),
			};

// The running action, the latest report and the change log. None of them
// needs the member list.
async function readActivity(db: Database, runtime: FoxholeRuntime) {
	const reports = () => Promise.all([latestReport(db), recentLog(db)]);
	let [latest, entries] = await reports();
	let live = runtime.liveReportId();
	let running = runtime.status();
	// An action that ended after the read above wrote its end before it
	// freed the slot, so a second read shows it ended. One that started
	// during that read is live in the runtime read after it.
	if (latest && latest.endedAt === null && latest.id !== live) {
		[latest, entries] = await reports();
		live = runtime.liveReportId();
		running = runtime.status();
	}
	return {
		running: running
			? { ...running, left: estimate(running.toChange).text }
			: null,
		latestReport: latest ? reportView(latest, live) : null,
		// The two reads can straddle an action's end, so the log shows the
		// latest report as read for latestReport.
		log: entries.map((e) =>
			logView(
				latest && e.type === "report" && e.report.id === latest.id
					? { ...e, report: latest }
					: e,
				live,
			),
		),
	};
}

// What a re-add would do with each role's approvals, and the approvals a
// re-add's Confirm posts.
function reAddOf(holders: readonly HolderRow[]) {
	const line = (role: FoxholeRole) => {
		const approved = holders.filter((h) => h.approved.includes(role));
		const left = count(approved, (h) => h.flags.includes("not-in-server"));
		const holding = count(approved, (h) => h.holds.includes(role));
		return { holding, notHolding: approved.length - holding - left, left };
	};
	return {
		internal: line("internal"),
		external: line("external"),
		pairs: holders.flatMap((h) =>
			h.approved.map((role) => ({ id: h.id, role })),
		),
	};
}

export function foxholeApi(
	db: Database,
	deps: FoxholeDeps,
	...gate: MiddlewareHandler<PanelEnv>[]
) {
	const logRefusal = (c: Context<PanelEnv>, refusal: string) =>
		log.info("panel_save_refused", {
			form: "foxhole",
			path: c.req.path,
			refusal,
			username: c.var.session.user.username,
			forum_user_id: c.var.session.user.user_id,
		});
	const refuse = <R extends string, S extends ContentfulStatusCode>(
		c: Context<PanelEnv>,
		refused: R,
		status: S,
	) => {
		logRefusal(c, refused);
		return c.json({ refused }, status);
	};
	const roleMissing = (c: Context<PanelEnv>, roles: FoxholeRole[]) => {
		logRefusal(c, "role-missing");
		return c.json({ refused: "role-missing" as const, roles }, 422);
	};

	return (
		new Hono<PanelEnv>()
			.use(...gate)
			// The page. A partial member list answers 503 with its progress in
			// place of the lists, and the client asks again.
			.get("/", async (c) => {
				const list = deps.members();
				if (list.status !== "complete")
					return c.json(
						{
							refused: "member-list" as const,
							memberList: list,
							...(await readActivity(db, deps.runtime)),
						},
						503,
					);
				const roleIds = deps.roleIds();
				const [records, { ladder }, activity] = await Promise.all([
					readRecords(db),
					readRankLadder(db),
					readActivity(db, deps.runtime),
				]);
				const { holders, noRole } = holderList(
					list.members,
					records,
					roleIds,
					ladder,
				);
				return c.json(
					{
						connected: list.connected,
						holders,
						noRole,
						counts: {
							all: holders.length,
							internal: count(holders, (h) => h.holds.includes("internal")),
							external: count(holders, (h) => h.holds.includes("external")),
							approved: count(holders, (h) => h.approved.length > 0),
							flagged: count(holders, (h) => h.flags.length > 0),
							noRole: noRole.length,
						},
						reAdd: reAddOf(holders),
						missingRoles: foxholeRoles.filter((r) => !roleIds[r]),
						...activity,
					},
					200,
				);
			})
			.put("/notes/:memberId", json(NoteBody), async (c) => {
				const list = deps.members();
				if (list.status !== "complete") return refuse(c, "member-list", 503);
				const memberId = c.req.param("memberId");
				const member = list.members.get(memberId);
				const roleIds = deps.roleIds();
				const result = await saveNote(
					db,
					{ memberId, ...c.req.valid("json") },
					member,
					roleIds,
					editor(c.var.session),
				);
				if ("refused" in result)
					return result.refused === "stale"
						? refuse(c, result.refused, 409)
						: refuse(c, result.refused, 422);
				log.info("panel_foxhole_note_saved", {
					member_id: memberId,
					username: c.var.session.user.username,
					forum_user_id: c.var.session.user.user_id,
				});
				// An emptied record of a member holding no role leaves both lists.
				const offPage =
					!result.saved && !(member && heldRoles(member, roleIds).length);
				return c.json({ saved: result.saved?.note ?? "", offPage }, 200);
			})
			.post("/approvals", json(ApprovalsBody), async (c) => {
				const { op, memberIds } = c.req.valid("json");
				const by = editor(c.var.session);
				if (op === "clear") {
					const result = await clearApprovals(db, memberIds, by);
					if ("refused" in result) return refuse(c, "nobody-to-change", 409);
					log.info("panel_foxhole_approvals_cleared", {
						members: result.cleared,
						username: by.forumUsername,
						forum_user_id: by.forumUserId,
					});
					return c.json({ cleared: result.cleared }, 200);
				}
				// Approving reads who holds which role, so it needs every member.
				const list = deps.members();
				if (list.status !== "complete") return refuse(c, "member-list", 503);
				const result = await approve(
					db,
					memberIds,
					list.members,
					deps.roleIds(),
					by,
				);
				if ("refused" in result) return refuse(c, "nobody-to-change", 409);
				log.info("panel_foxhole_approved", {
					members: memberIds.length - result.skipped.length,
					skipped: result.skipped.length,
					username: by.forumUsername,
					forum_user_id: by.forumUserId,
				});
				return c.json({ skipped: result.skipped }, 200);
			})
			// What an action would change. Its Confirm posts the IDs of
			// `changes` (a purge's and a re-add's with their roles), a roster
			// add's troopers, or for an add the lines' members, the picks and
			// the lines that add nobody.
			.post("/preview", json(PreviewBody), async (c) => {
				const body = c.req.valid("json");
				const list = deps.members();
				if (list.status !== "complete") return refuse(c, "member-list", 503);
				const { members } = list;
				const roleIds = deps.roleIds();
				const records = await readRecords(db);

				let spec: ActionSpec;
				let lines: PastedLine[] | null = null;
				let roster: RosterRow[] | null = null;
				switch (body.kind) {
					case "add": {
						const read = matchLines(body.text, members, roleIds, body.role);
						if ("refused" in read) return refuse(c, read.refused, 422);
						lines = read.lines;
						const ids = lines.flatMap((l) =>
							"memberId" in l ? [l.memberId] : [],
						);
						spec = { kind: "add", role: body.role, memberIds: ids };
						break;
					}
					case "removal": {
						// Only the approvals of members losing the role are cleared.
						const clear = body.memberIds.filter((id) => {
							const m = members.get(id);
							return (
								m &&
								heldRoles(m, roleIds).includes(body.role) &&
								approvedRoles(records.get(id)).includes(body.role)
							);
						});
						spec = { ...body, clearApprovals: clear };
						break;
					}
					case "roster_add": {
						if (body.troopers) {
							spec = {
								kind: "roster_add",
								unit: body.unit,
								troopers: body.troopers,
							};
							break;
						}
						const unit = findUnit(body.unit);
						const fetched = unit ? await deps.roster(unit.query) : "not_found";
						if (typeof fetched === "string") {
							// cavApi has logged the failure itself.
							log.warn("foxhole_roster_failed", {
								unit: body.unit,
								reason: fetched,
							});
							return refuse(c, "roster-failed", 502);
						}
						const troopers = Object.values(fetched.profiles).map((p) => ({
							username: p.user.username,
							discordId: p.discordId,
						}));
						if (!troopers.length) {
							log.error("foxhole_roster_failed", {
								unit: body.unit,
								reason: "empty",
							});
							return refuse(c, "roster-failed", 502);
						}
						roster = rosterRows(troopers, members, roleIds);
						spec = {
							kind: "roster_add",
							unit: body.unit,
							troopers: roster.map(({ trooper, memberId }) => ({
								trooper,
								...(memberId && { memberId }),
							})),
						};
						break;
					}
					default:
						spec = body;
				}

				const roles = actionRoles(spec);
				const absent = roles.filter((r) => !roleIds[r]);
				if (absent.length) return roleMissing(c, absent);

				const changes = plan(spec, members, records, roleIds);
				const changing = count(changes, (ch) => !ch.skip);
				const { ladder } = await readRankLadder(db);
				const adding =
					spec.kind === "add"
						? spec.role
						: spec.kind === "roster_add"
							? "internal"
							: undefined;
				const named = new Set([
					...changes.map((ch) => ch.id),
					...(lines ?? []).flatMap((l) =>
						l.result === "pick"
							? l.choices.map((ch) => ch.memberId)
							: "memberId" in l
								? [l.memberId]
								: [],
					),
				]);
				const rows: Record<string, HolderRow> = {};
				for (const id of named) {
					const m = members.get(id);
					if (m)
						rows[id] = holderRow(m, records.get(id), roleIds, ladder, adding);
				}
				return c.json(
					{
						kind: spec.kind,
						roles,
						unit: spec.kind === "roster_add" ? spec.unit : null,
						changes,
						counts: { change: changing, skip: changes.length - changing },
						estimate: estimate(changing),
						members: rows,
						lines,
						roster,
					},
					200,
				);
			})
			// The Confirm. The action changes only what was posted that its
			// re-plan holds, and runs on after this answers.
			.post("/actions", json(ActionBody), async (c) => {
				const result = await deps.runtime.start(
					c.req.valid("json"),
					editor(c.var.session),
				);
				if ("started" in result)
					return c.json({ started: result.started }, 200);
				switch (result.refused) {
					case "running":
					case "nobody-to-change":
						return refuse(c, result.refused, 409);
					case "member-list":
						return refuse(c, result.refused, 503);
					case "role-missing":
						return roleMissing(c, result.roles);
				}
			})
			// A Stop from a page whose report isn't the running action's is stale.
			.post("/stop", json(StopBody), (c) => {
				const { reportId } = c.req.valid("json");
				if (!deps.runtime.stop(reportId, c.var.session.user.username))
					return refuse(c, "stale", 409);
				log.info("panel_foxhole_stop_pressed", {
					report_id: reportId,
					username: c.var.session.user.username,
					forum_user_id: c.var.session.user.user_id,
				});
				return c.json({ stopping: reportId }, 200);
			})
	);
}
