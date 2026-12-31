import { desc, eq, sql } from "drizzle-orm";
import type { Database } from "./db/index.ts";
import { changeLog, rankRoles } from "./db/schema.ts";
import type { Editor, Refusal } from "./roleSet.ts";

// The rank ladder (GLOSSARY.md): the one model that tells whether a member
// is a Cav member and how senior they are. The ranks and their order live in
// code. The rank roles and the Discharged role are a panel admin's to set,
// and a guild with nothing saved uses the role IDs in code.

// Most senior first. AR, the reservist rank granted in place of retirement,
// sits just below PVT. The milpacs API lists the same order, which the
// startup check compares (ladderDrift).
export const ranks = [
	"GOA",
	"GEN",
	"LTG",
	"MG",
	"BG",
	"COL",
	"LTC",
	"MAJ",
	"CPT",
	"1LT",
	"2LT",
	"CW5",
	"CW4",
	"CW3",
	"CW2",
	"WO1",
	"CSM",
	"SGM",
	"1SG",
	"MSG",
	"SFC",
	"SSG",
	"SGT",
	"CPL",
	"SPC",
	"PFC",
	"PVT",
	"AR",
	"RCT",
] as const;
export type Rank = (typeof ranks)[number];

// Each rank's rank role by ID. A rank left out has none.
export type RankRoles = { [R in Rank]?: string };

// The rank roles and the Discharged role, as a save stores them.
export type LadderRoles = { ranks: RankRoles; discharged: string | null };

const defaultRoles: LadderRoles = {
	ranks: {
		GOA: "899324897925414993",
		GEN: "899325051936079892",
		LTG: "899325154402914315",
		MG: "899325397391523920",
		BG: "899325493600473088",
		COL: "899325943179538432",
		LTC: "899326048590766100",
		MAJ: "899326126936190986",
		CPT: "899326238685024267",
		"1LT": "899326360185610271",
		"2LT": "899326460974759966",
		CW5: "899326766664003604",
		CW4: "899326840487940137",
		CW3: "899326922381746206",
		CW2: "899327005122764852",
		WO1: "899327096697024572",
		CSM: "879186756937846796",
		SGM: "899327773091459213",
		"1SG": "899327878615957535",
		MSG: "899328027538907216",
		SFC: "899328106366660638",
		SSG: "899328187820044359",
		SGT: "899328273752928318",
		CPL: "899328353511813160",
		SPC: "899328418766815283",
		PFC: "899328498013966417",
		PVT: "899328617081864202",
		AR: "899328738335027250",
		RCT: "899328824871882752",
	},
	// The forum's Discharged role.
	discharged: "437749895785480193",
};

export type RankLadder = ReturnType<typeof rankLadder>;

// The ladder never changes once built, so a reader may keep one.
export function rankLadder(roles: LadderRoles) {
	const discharged = (roleIds: readonly string[]) =>
		roles.discharged !== null && roleIds.includes(roles.discharged);

	// The place on the ladder of the most senior rank whose rank role the member
	// holds, discharged or not. 0 is the top, and -1 is no rank.
	const place = (roleIds: readonly string[]) =>
		ranks.findIndex((r) => {
			const id = roles.ranks[r];
			return id !== undefined && roleIds.includes(id);
		});

	return {
		roles,
		// The rank whose rank role this is.
		rankOf: (roleId: string) => ranks.find((r) => roles.ranks[r] === roleId),
		place,
		rank: (roleIds: readonly string[]) => ranks[place(roleIds)],
		discharged,
		// Holds a rank role and not the Discharged role.
		cavMember: (roleIds: readonly string[]) =>
			!discharged(roleIds) && place(roleIds) >= 0,
	};
}

type Reader = Pick<Database, "select">;

// The stored ladder and the version of its last save. With nothing saved, at
// version 0, that is the role IDs in code. From the first save on the code's
// IDs never apply again.
export async function readRankLadder(db: Reader) {
	const [row] = await db
		.select({
			ranks: rankRoles.ranks,
			discharged: rankRoles.dischargedRoleId,
			version: rankRoles.version,
		})
		.from(rankRoles);
	if (!row) return { ladder: rankLadder(defaultRoles), version: 0 };
	const { version, ...roles } = row;
	return { ladder: rankLadder(roles), version };
}

export type RankRolesRefusal = Refusal | "duplicate";

// A save's fields, as its change log entry keys them.
const fields = [...ranks, "discharged"] as const;

const roleAt = (roles: LadderRoles, field: (typeof fields)[number]) =>
	(field === "discharged" ? roles.discharged : roles.ranks[field]) || null;

// Each member by the role IDs they hold.
type Members = readonly (readonly string[])[];

// How many members a change of ladder stops counting as Cav members. Without
// the member list, null when the change may stop some, as when a rank role
// counts for no rank after it or a new Discharged role is set, and 0 when not.
export function dropped(
	before: RankLadder,
	after: RankLadder,
	members: Members | undefined,
) {
	if (members)
		return members.filter((m) => before.cavMember(m) && !after.cavMember(m))
			.length;
	const { discharged } = after.roles;
	const mayDrop =
		(discharged !== null && discharged !== before.roles.discharged) ||
		ranks.some((r) => {
			const id = before.roles.ranks[r];
			return id !== undefined && after.rankOf(id) === undefined;
		});
	return mayDrop ? null : 0;
}

// Saves the rank roles and the Discharged role from a form that loaded them
// at `version`, with the change log entry in the same transaction. A role
// must be eligible, or already stored in the same place: a deleted role
// stays on its rank until someone changes it, and never moves to another. A
// role counts for one rank at most, and the Discharged role is no rank's. A
// save that stops members counting as Cav members answers how many, and
// saves only once the admin confirms that same count. A refusal writes
// nothing.
export async function saveRankRoles(
	db: Database,
	// confirmed is the drop count the admin saw and accepted.
	posted: { version: number; confirmed?: number | null } & LadderRoles,
	guild: { eligible: ReadonlySet<string>; members: Members | undefined },
	by: Editor,
): Promise<
	{ saved: number } | { refused: RankRolesRefusal } | { dropped: number | null }
> {
	return db.transaction(async (tx) => {
		const before = await readRankLadder(tx);
		if (posted.version !== before.version) return { refused: "stale" };
		const was = before.ladder.roles;
		const after: LadderRoles = {
			// Only the ladder's ranks, and none for an empty ID.
			ranks: Object.fromEntries(
				ranks.flatMap((r) => (posted.ranks[r] ? [[r, posted.ranks[r]]] : [])),
			),
			discharged: posted.discharged || null,
		};

		// Each field's role in this save, beside the role stored there.
		const placed = fields.flatMap((field) => {
			const id = roleAt(after, field);
			return id ? [{ id, stored: roleAt(was, field) }] : [];
		});
		if (
			placed.some(({ id, stored }) => id !== stored && !guild.eligible.has(id))
		)
			return { refused: "ineligible" };
		if (new Set(placed.map(({ id }) => id)).size !== placed.length)
			return { refused: "duplicate" };
		const diff = Object.fromEntries(
			fields.flatMap((field) => {
				const change = {
					before: roleAt(was, field),
					after: roleAt(after, field),
				};
				return change.before === change.after ? [] : [[field, change]];
			}),
		);
		if (Object.keys(diff).length === 0) return { refused: "unchanged" };
		const n = dropped(before.ladder, rankLadder(after), guild.members);
		if (n !== 0 && n !== posted.confirmed) return { dropped: n };

		// A save that lands between this read and the write moves the version
		// on, so the write matches no row and this save is stale.
		const values = { ranks: after.ranks, dischargedRoleId: after.discharged };
		const [written] =
			before.version === 0
				? await tx
						.insert(rankRoles)
						.values({ ...values, version: 1 })
						.onConflictDoNothing()
						.returning()
				: await tx
						.update(rankRoles)
						.set({ ...values, version: sql`${rankRoles.version} + 1` })
						.where(eq(rankRoles.version, before.version))
						.returning();
		if (!written) return { refused: "stale" };
		await tx.insert(changeLog).values({ ...by, action: "rank_roles", diff });
		return { saved: written.version };
	});
}

// The newest saves of the rank roles, newest first.
export const rankRoleChanges = (db: Database, limit = 10) =>
	db
		.select()
		.from(changeLog)
		.where(eq(changeLog.action, "rank_roles"))
		.orderBy(desc(changeLog.id))
		.limit(limit);

// The ranks whose rank role, and whether the Discharged role, is missing
// from the guild's live roles. A rank with no rank role is not missing.
export function missingRoles(ladder: RankLadder, live: ReadonlySet<string>) {
	const { roles } = ladder;
	return {
		ranks: ranks.filter((r) => {
			const id = roles.ranks[r];
			return id !== undefined && !live.has(id);
		}),
		discharged: roles.discharged !== null && !live.has(roles.discharged),
	};
}

// Each place where the ladder in code and the milpacs API's ranks disagree.
// Order counts: a swap reports both places, and a list that ends first
// reports the other's tail as missing.
export function ladderDrift(api: readonly string[]) {
	return Array.from(
		{ length: Math.max(ranks.length, api.length) },
		(_, place) => ({ place, code: ranks[place], api: api[place] }),
	).filter((p) => p.code !== p.api);
}
