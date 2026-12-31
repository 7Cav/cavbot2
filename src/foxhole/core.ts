import { env } from "../env.ts";
import type { Rank, RankLadder } from "../rankLadder.ts";

// The Foxhole roles (GLOSSARY.md "Foxhole roles"): the pure model the
// Foxhole page, the runtime and the /foxhole commands share. It reads a
// snapshot of members and records and never Discord or the database.

export const foxholeRoles = ["internal", "external"] as const;
export type FoxholeRole = (typeof foxholeRoles)[number];

export const roleLabels = {
	internal: "Internal",
	external: "External",
} as const satisfies Record<FoxholeRole, string>;

// Each Foxhole role's exact name in the guild.
export const roleNames = {
	internal: `${env.foxholeRoleBaseName} Internal`,
	external: `${env.foxholeRoleBaseName} External`,
} satisfies Record<FoxholeRole, string>;

export type RoleIds = { [R in FoxholeRole]?: string };

// Each Foxhole role's ID by exact name. A name no role or two roles carry
// has none, so a duplicate never picks one silently.
export function findRoleIds(roles: Iterable<{ id: string; name: string }>) {
	const all = [...roles];
	const ids: RoleIds = {};
	for (const role of foxholeRoles) {
		const [only, ...more] = all.filter((r) => r.name === roleNames[role]);
		if (only && !more.length) ids[role] = only.id;
	}
	return ids;
}

export type PurgeScope = FoxholeRole | "both";

// External first, so a purge cut short leaves the Cav members' role half
// done, never the collaborators'.
export const scopeRoles = (scope: PurgeScope): FoxholeRole[] =>
	scope === "both" ? ["external", "internal"] : [scope];

export type Member = {
	id: string;
	username: string;
	globalName: string | null;
	nick: string | null;
	roleIds: readonly string[];
};
export type Members = ReadonlyMap<string, Member>;

export type Names = { displayName: string; username: string };

export const namesOf = (m: Member): Names => ({
	displayName: m.nick || m.globalName || m.username,
	username: m.username,
});

// The Foxhole roles the member holds, Internal first.
export const heldRoles = (m: Member, roleIds: RoleIds) =>
	foxholeRoles.filter((r) => {
		const id = roleIds[r];
		return id !== undefined && m.roleIds.includes(id);
	});

// A member's note and approvals, under the names last seen on a write.
export type FoxholeRecord = Names & {
	memberId: string;
	note: string;
	approvedInternal: boolean;
	approvedExternal: boolean;
};
export type Records = ReadonlyMap<string, FoxholeRecord>;

export const approvedRoles = (r: FoxholeRecord | undefined) =>
	foxholeRoles.filter((role) =>
		role === "internal" ? r?.approvedInternal : r?.approvedExternal,
	);

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Display name ignoring case, then ID.
const byName = (a: Names & { id: string }, b: Names & { id: string }) =>
	compare(a.displayName.toLowerCase(), b.displayName.toLowerCase()) ||
	compare(a.id, b.id);

export type Flag =
	| "no-rank-role"
	| "discharged"
	| "not-in-server"
	| "approved-no-internal"
	| "approved-no-external";

export type HolderRow = Names & {
	id: string;
	holds: FoxholeRole[];
	approved: FoxholeRole[];
	rank: Rank | undefined;
	note: string;
	flags: Flag[];
};

// A member as the holder list shows them. The rank flags apply to an
// Internal holder or a member with an Internal approval; `adding` flags them
// as they will be once they hold that role too.
export function holderRow(
	member: Member,
	record: FoxholeRecord | undefined,
	roleIds: RoleIds,
	ladder: RankLadder,
	adding?: FoxholeRole,
): HolderRow {
	const holds = heldRoles(member, roleIds);
	const approved = approvedRoles(record);
	const rank = ladder.rank(member.roleIds);
	const internal =
		holds.includes("internal") ||
		approved.includes("internal") ||
		adding === "internal";
	const discharged = internal && ladder.discharged(member.roleIds);
	const flags: Flag[] = [];
	if (discharged) flags.push("discharged");
	else if (internal && rank === undefined) flags.push("no-rank-role");
	for (const role of approved)
		if (!holds.includes(role)) flags.push(`approved-no-${role}`);
	return {
		id: member.id,
		...namesOf(member),
		holds,
		approved,
		rank,
		note: record?.note ?? "",
		flags,
	};
}

const leftRow = (record: FoxholeRecord): HolderRow => ({
	id: record.memberId,
	displayName: record.displayName,
	username: record.username,
	holds: [],
	approved: approvedRoles(record),
	rank: undefined,
	note: record.note,
	flags: ["not-in-server"],
});

// The holder list: every Foxhole role holder and approved Foxholer, those
// who left the server under their last-seen names. Beside it the no-role
// view: members with a note and neither a role nor an approval.
export function holderList(
	members: Members,
	records: Records,
	roleIds: RoleIds,
	ladder: RankLadder,
) {
	const holders: HolderRow[] = [];
	const noRole: HolderRow[] = [];
	for (const member of members.values()) {
		const row = holderRow(member, records.get(member.id), roleIds, ladder);
		if (row.holds.length || row.approved.length) holders.push(row);
		else if (row.note) noRole.push(row);
	}
	for (const record of records.values()) {
		if (members.has(record.memberId)) continue;
		const row = leftRow(record);
		if (row.approved.length) holders.push(row);
		else if (row.note) noRole.push(row);
	}
	return { holders: holders.sort(byName), noRole: noRole.sort(byName) };
}

export const maxPasteLines = 2000;
// A line matching more members than this asks for an @username or ID, so a
// short list never hides the right member.
export const maxChoices = 5;

export type MatchedBy = "id" | "username" | "nickname" | "global-name";

type Outcome =
	| { result: "gets" }
	| { result: "holding" }
	// sameAs is the line that named this member first.
	| { result: "same-member"; sameAs: number };

export type Match = { memberId: string; matchedBy: MatchedBy } & Outcome;

export type PastedLine = { line: number; text: string } & (
	| { result: "no-such-id" | "no-match" }
	| Match
	| { result: "pick"; choices: Match[] }
	| { result: "too-many"; matches: number }
);

const mention = /^<@!?(.+)>$/;
const snowflake = /^\d{15,}$/;

function matchedBy(m: Member, name: string): MatchedBy | undefined {
	const same = (have: string | null) =>
		!!have && have.toLowerCase() === name.toLowerCase();
	if (m.id === name) return "id";
	if (same(m.username)) return "username";
	if (same(m.nick)) return "nickname";
	if (same(m.globalName)) return "global-name";
}

function matchLine(members: Members, line: string) {
	const id = mention.exec(line)?.[1];
	if (id !== undefined) {
		const m = members.get(id);
		return { byId: true, matches: m ? [{ member: m, by: "id" as const }] : [] };
	}
	const name = line.replace(/^@/, "");
	const matches = [...members.values()].flatMap((member) => {
		const by = matchedBy(member, name);
		return by ? [{ member, by }] : [];
	});
	return { byId: snowflake.test(name), matches };
}

// Reads the Add members paste box against the member list, for an add of
// `role`. Blank lines count in the numbering. A pick row's choices are
// weighed against the lines that match one member; the picks themselves are
// the client's.
export function matchLines(
	text: string,
	members: Members,
	roleIds: RoleIds,
	role: FoxholeRole,
): { lines: PastedLine[] } | { refused: "too-many-lines" } {
	const read = text.split("\n").flatMap((raw, i) => {
		const line = raw.trim();
		return line
			? [{ line: i + 1, text: line, ...matchLine(members, line) }]
			: [];
	});
	if (read.length > maxPasteLines) return { refused: "too-many-lines" };

	const claimed = new Map<string, number>();
	const outcome = (m: Member): Outcome => {
		const first = claimed.get(m.id);
		if (first !== undefined) return { result: "same-member", sameAs: first };
		return heldRoles(m, roleIds).includes(role)
			? { result: "holding" }
			: { result: "gets" };
	};
	const single = new Map<number, Match>();
	for (const r of read) {
		const [only, ...more] = r.matches;
		if (!only || more.length) continue;
		single.set(r.line, {
			memberId: only.member.id,
			matchedBy: only.by,
			...outcome(only.member),
		});
		if (!claimed.has(only.member.id)) claimed.set(only.member.id, r.line);
	}
	const lines = read.map(({ line, text, byId, matches }): PastedLine => {
		const one = single.get(line);
		if (one) return { line, text, ...one };
		if (!matches.length)
			return { line, text, result: byId ? "no-such-id" : "no-match" };
		if (matches.length > maxChoices)
			return { line, text, result: "too-many", matches: matches.length };
		const choices = matches.map(({ member, by }) => ({
			memberId: member.id,
			matchedBy: by,
			...outcome(member),
		}));
		return { line, text, result: "pick", choices };
	});
	return { lines };
}

// A validated internal unit (GLOSSARY.md). The registry is the safety
// boundary: only a query here ever reaches the 7Cav API.
export const units = [{ name: "D/ACD", query: "D/ACD" }] as const;
export type Unit = (typeof units)[number];
export const findUnit = (name: string): Unit | undefined =>
	units.find((u) => u.name === name);

export type RosterRow = {
	trooper: string;
	memberId: string | undefined;
	result: "gets" | "holding" | "not-in-server" | "no-discord";
};

// A roster add's preview, by forum username.
export function rosterRows(
	troopers: Iterable<{ username: string; discordId?: string | null }>,
	members: Members,
	roleIds: RoleIds,
) {
	return [...troopers]
		.map(({ username, discordId }): RosterRow => {
			const memberId = discordId?.trim() || undefined;
			const m = memberId ? members.get(memberId) : undefined;
			const result = !memberId
				? "no-discord"
				: !m
					? "not-in-server"
					: heldRoles(m, roleIds).includes("internal")
						? "holding"
						: "gets";
			return { trooper: username, memberId, result };
		})
		.sort(
			(a, b) =>
				compare(a.trooper.toLowerCase(), b.trooper.toLowerCase()) ||
				compare(a.memberId ?? "", b.memberId ?? ""),
		);
}

// A roster add's trooper as its Confirm posts them: their forum username,
// and the Discord ID their milpac names, if any.
export type RosterTrooper = { trooper: string; memberId?: string };

// An add's pasted line that adds nobody, and why. sameAs is the line that
// named the member first, and matches counts the members a line matched.
export type UnmatchedLine = { line: number; text: string } & (
	| { reason: "no-match" | "no-such-id" }
	| { reason: "same-member"; sameAs: number }
	| { reason: "too-many" | "none-picked"; matches: number }
);

// What a Confirm sets aside, which its report keeps beside the members: an
// add's lines that add nobody, and a roster add's troopers with no Discord
// account.
export type Unmatched =
	| UnmatchedLine
	| { trooper: string; reason: "no-discord" };

export type ActionKind = "add" | "removal" | "roster_add" | "purge" | "re_add";

// One member's change of one role, as a purge's or re-add's Confirm posts it.
export type RoleChange = { id: string; role: FoxholeRole };

// What a preview plans and a Confirm posts. A Confirm's memberIds, troopers
// or pairs are what its preview showed, and the action changes only those.
export type ActionSpec =
	| {
			kind: "add";
			role: FoxholeRole;
			memberIds: readonly string[];
			unmatched?: readonly UnmatchedLine[];
	  }
	| {
			kind: "roster_add";
			unit: Unit["name"];
			troopers: readonly RosterTrooper[];
	  }
	| {
			kind: "removal";
			role: FoxholeRole;
			memberIds: readonly string[];
			// The approved Foxholers the preview named, whose approval for the
			// role a successful removal clears.
			clearApprovals?: readonly string[];
	  }
	| { kind: "purge"; scope: PurgeScope; pairs?: readonly RoleChange[] }
	| { kind: "re_add"; pairs?: readonly RoleChange[] };

// With pairs posted, a purge or re-add needs only the roles they name, so a
// Retry runs on after the scope's other role is deleted.
const posted = (roles: FoxholeRole[], pairs?: readonly RoleChange[]) =>
	pairs ? roles.filter((r) => pairs.some((p) => p.role === r)) : roles;

export const actionRoles = (spec: ActionSpec): FoxholeRole[] => {
	switch (spec.kind) {
		case "add":
		case "removal":
			return [spec.role];
		case "roster_add":
			return ["internal"];
		case "purge":
			return posted(scopeRoles(spec.scope), spec.pairs);
		case "re_add":
			return posted([...foxholeRoles], spec.pairs);
	}
};

const grants = (kind: ActionKind) => kind !== "removal" && kind !== "purge";

// The action as the page and the commands name it, from what a report holds.
export function actionName(
	kind: ActionKind,
	roles: readonly FoxholeRole[],
	unit?: string | null,
) {
	const label =
		roles.length === 2
			? "Internal and External"
			: roles.map((r) => roleLabels[r]).join("");
	switch (kind) {
		case "add":
			return `Add ${label}`;
		case "removal":
			return `Remove ${label}`;
		case "purge":
			return `Purge ${label}`;
		case "re_add":
			return "Re-add approved Foxholers";
		case "roster_add":
			return `${unit} roster add`;
	}
}

// A roster add's "left" may be a trooper who never joined, so the page says
// "not in the server" for it.
export type SkipReason = "not-holding" | "holding" | "left";

export type PlannedChange = Names & {
	id: string;
	role: FoxholeRole;
	// A roster add's trooper's forum username.
	trooper?: string;
	// Set when the snapshot shows the change has nothing to do.
	skip?: SkipReason;
	clearApproval?: true;
};

const distinct = (ids: readonly string[]) => [...new Set(ids)];

// An action's role changes over one snapshot, in the order it makes them:
// an add and a roster add in the order given, a removal by name, a purge
// External then Internal (the holders, or the pairs posted), a re-add
// Internal approvals then External, each by name. A member who left is
// named from their record.
export function plan(
	spec: ActionSpec,
	members: Members,
	records: Records,
	roleIds: RoleIds,
): PlannedChange[] {
	const change = (id: string, role: FoxholeRole): PlannedChange => {
		const m = members.get(id);
		const record = records.get(id);
		const names = m
			? namesOf(m)
			: record
				? { displayName: record.displayName, username: record.username }
				: { displayName: id, username: "" };
		const holds = m ? heldRoles(m, roleIds).includes(role) : false;
		const skip: SkipReason | undefined = !m
			? "left"
			: grants(spec.kind) === holds
				? holds
					? "holding"
					: "not-holding"
				: undefined;
		return { id, ...names, role, ...(skip && { skip }) };
	};
	const sorted = (changes: PlannedChange[]) => changes.sort(byName);

	let changes: PlannedChange[];
	switch (spec.kind) {
		case "add":
			changes = distinct(spec.memberIds).map((id) => change(id, spec.role));
			break;
		case "roster_add": {
			const troopers = new Map<string, string>();
			for (const { trooper, memberId } of spec.troopers)
				if (memberId && !troopers.has(memberId))
					troopers.set(memberId, trooper);
			changes = [...troopers].map(([id, trooper]) => ({
				...change(id, "internal"),
				trooper,
			}));
			break;
		}
		case "removal": {
			const clear = new Set(spec.clearApprovals);
			changes = sorted(
				distinct(spec.memberIds).map((id) => ({
					...change(id, spec.role),
					...(clear.has(id) && { clearApproval: true as const }),
				})),
			);
			break;
		}
		case "purge": {
			const { pairs } = spec;
			changes = scopeRoles(spec.scope).flatMap((role) =>
				sorted(
					(pairs
						? distinct(pairs.filter((p) => p.role === role).map((p) => p.id))
						: [...members.values()]
								.filter((m) => heldRoles(m, roleIds).includes(role))
								.map((m) => m.id)
					).map((id) => change(id, role)),
				),
			);
			break;
		}
		case "re_add":
			changes = foxholeRoles.flatMap((role) =>
				sorted(
					[...records.values()]
						.filter((r) => approvedRoles(r).includes(role))
						.map((r) => change(r.memberId, role)),
				),
			);
			break;
	}
	if (spec.kind === "re_add" && spec.pairs) {
		const key = (c: RoleChange) => `${c.role} ${c.id}`;
		const posted = new Set(spec.pairs.map(key));
		return changes.filter((c) => posted.has(key(c)));
	}
	return changes;
}

export const unmatchedOf = (spec: ActionSpec): Unmatched[] =>
	spec.kind === "add"
		? [...(spec.unmatched ?? [])]
		: spec.kind === "roster_add"
			? spec.troopers.flatMap(({ trooper, memberId }) =>
					memberId ? [] : [{ trooper, reason: "no-discord" as const }],
				)
			: [];

export type MemberResult =
	| { result: "pending" }
	| { result: "changed"; approvalCleared?: boolean }
	| { result: "skipped"; skip: SkipReason }
	// failure is the reason in plain words, never Discord's own text.
	| { result: "failed"; failure: string };

export type ReportMember = Names & {
	id: string;
	role: FoxholeRole;
	trooper?: string;
} & MemberResult;

// A planned member's line in its report.
export const reportMember = (
	{
		id,
		displayName,
		username,
		role,
		trooper,
	}: Names & { id: string; role: FoxholeRole; trooper?: string },
	result: MemberResult,
): ReportMember => ({
	id,
	displayName,
	username,
	role,
	...(trooper !== undefined && { trooper }),
	...result,
});

// The members a Retry acts on: those the action failed on, then those it
// never reached, each in the order it set out to change them.
export const misses = (members: readonly ReportMember[]) => [
	...members.filter((m) => m.result === "failed"),
	...members.filter((m) => m.result === "pending"),
];

// A rough time for a number of role changes at one a second: seconds under a
// minute, minutes and seconds to the nearest 5 under ten, then whole minutes.
export function estimate(changes: number) {
	const seconds = changes;
	if (seconds < 60) return { seconds, text: `${seconds} s` };
	if (seconds < 600) {
		const rounded = Math.floor((seconds + 2) / 5) * 5;
		const min = Math.floor(rounded / 60);
		const s = rounded % 60;
		return { seconds, text: s ? `${min} min ${s} s` : `${min} min` };
	}
	return { seconds, text: `${Math.floor((seconds + 30) / 60)} min` };
}
