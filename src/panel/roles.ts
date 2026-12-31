import type { Database } from "../db/index.ts";
import type { Change } from "../db/schema.ts";
import { type immuneRoles, readRoleSet, roleSetChanges } from "../roleSet.ts";

// The guild's roles as the panel's pickers and change logs show them.

// A guild role as the panel reads it from discord.js, @everyone left out.
export type Role = {
	id: string;
	name: string;
	color: number;
	position: number;
	managed: boolean;
};

const colourOf = (role: Role) =>
	role.color ? `#${role.color.toString(16).padStart(6, "0")}` : null;

// A save may add a live role that no integration manages.
export const eligibleOf = (roles: Role[]) =>
	new Set(roles.filter((r) => !r.managed).map((r) => r.id));

// What a page's role pickers need. A stored role that is no longer eligible
// stays until someone removes it, so it comes with why.
export function pickerRoles(roles: Role[], stored: readonly string[]) {
	const byId = new Map(roles.map((r) => [r.id, r]));
	return {
		// Highest first, as Discord lists them.
		choices: roles
			.filter((r) => !r.managed)
			.toSorted((a, b) => b.position - a.position)
			.map((r) => ({ id: r.id, name: r.name, colour: colourOf(r) })),
		unavailable: [...new Set(stored)].flatMap((id) => {
			const role = byId.get(id);
			if (role && !role.managed) return [];
			return [
				{
					id,
					name: role?.name ?? id,
					colour: role ? colourOf(role) : null,
					reason: role ? ("managed" as const) : ("deleted" as const),
				},
			];
		}),
	};
}

// A role's name, or the ID of one the guild no longer has.
export function roleNames(roles: Role[]) {
	const names = new Map(roles.map((r) => [r.id, r.name]));
	return (id: string) => names.get(id) ?? id;
}

const ids = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);

// What a save of a set of IDs added and removed.
export function addedAndRemoved(change: Change | undefined) {
	const before = ids(change?.before);
	const after = ids(change?.after);
	return {
		added: after.filter((id) => !before.includes(id)),
		removed: before.filter((id) => !after.includes(id)),
	};
}

// A role set with its newest saves.
export async function roleSetView(
	db: Database,
	set: typeof immuneRoles,
	nameOf: (id: string) => string,
) {
	const [stored, changes] = await Promise.all([
		readRoleSet(db, set),
		roleSetChanges(db, set),
	]);
	return {
		...stored,
		changes: changes.map((c) => {
			// By ID, since two roles can share a name.
			const { added, removed } = addedAndRemoved(c.diff[set.action]);
			return {
				id: c.id,
				by: c.forumUsername,
				at: c.at.toISOString(),
				added: added.map(nameOf),
				removed: removed.map(nameOf),
			};
		}),
	};
}
