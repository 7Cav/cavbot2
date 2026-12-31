import { DiscordAPIError, RESTJSONErrorCodes, userMention } from "discord.js";
import { and, eq } from "drizzle-orm";
import type { LookupMiss, Milpac } from "../cavApi.ts";
import type { Database } from "../db/index.ts";
import { wingedAviators } from "../db/schema.ts";
import { log } from "../log.ts";

// The winged aviators (GLOSSARY.md): each Winged Aviator role follows its
// winged aviators' milpacs. The bot takes the role on a discharge and gives
// it back when the discharge ends, and the status lasts until a person
// removes the role. Every decision reads the status from the database.

export const games = [
	{
		name: "Arma",
		roleName: "Winged Aviator - Arma",
		roleEnv: "WINGED_AVIATOR_ARMA_ROLE_ID",
	},
	{
		name: "DCS",
		roleName: "Winged Aviator - DCS",
		roleEnv: "WINGED_AVIATOR_DCS_ROLE_ID",
	},
] as const;
type Game = (typeof games)[number];
export type GameName = Game["name"];

// The audit log reasons of the changes the bot makes by itself. A change
// /winged-aviator makes names who ran it instead.
export const reasons = {
	discharge: "Winged aviator discharged",
	reEnlist: "Winged aviator re-enlisted",
	rejoin: "Winged aviator rejoined the server",
	startup: "Winged aviator check at startup",
} as const;

export const listPoll = 5_000;
export const passEvery = 60 * 60_000;

export const nowAviator = "is now a winged aviator";
export const alreadyAviator = "is already a winged aviator";
export const noMilpac = "No milpac names";
export const readFailed = "Couldn't read";
export const notGiven = "Couldn't give";
export const notTaken = "Couldn't take";
export const notSaved = "Couldn't save";
export const removed = "is no longer a winged aviator";
export const neither = "isn't a winged aviator";
// Ends the reply for a winged aviator whose milpac shows a discharge.
export const comesOnReEnlist = "The role comes when they re-enlist.";

export type AviatorDiscord = {
	setRole(
		memberId: string,
		roleId: string,
		holds: boolean,
		reason: string,
	): Promise<unknown>;
	// Each member's role IDs, or undefined until the member list is complete
	// with the bot connected. A pass over a list still arriving would find
	// nobody in the server.
	members(): ReadonlyMap<string, readonly string[]> | undefined;
	// The member's roles now, or undefined when they aren't in the server.
	// Each decision reads them as it runs, since a caller's roles may be stale.
	roles(memberId: string): readonly string[] | undefined;
	milpac(discordId: string): Promise<Pick<Milpac, "primary"> | LookupMiss>;
	sleep(ms: number): Promise<void>;
};

// Retired is no discharge.
const discharges = new Set(["Discharged", "Dishonorably Discharged"]);

type Refusal =
	| "not_in_server"
	| "missing_permissions"
	| "unknown_role"
	| "discord_error"
	| "rejected";

function refusalOf(err: unknown): Refusal {
	if (!(err instanceof DiscordAPIError)) return "discord_error";
	if (err.status === 403) return "missing_permissions";
	if (err.status === 404)
		return err.code === 0 || err.code === RESTJSONErrorCodes.UnknownMember
			? "not_in_server"
			: "unknown_role";
	return err.status >= 500 ? "discord_error" : "rejected";
}

// Why Discord refused, in words staff can act on, never Discord's own.
function refusalText(refusal: Refusal, game: Game) {
	switch (refusal) {
		case "missing_permissions":
			return `The bot needs Manage Roles, and its highest role above ${game.roleName}.`;
		case "not_in_server":
			return "Discord says they aren't in this server.";
		case "unknown_role":
			return `Discord doesn't know the role, so ${game.roleEnv} may name a deleted one.`;
		case "discord_error":
			return "Discord had a problem. Try again in a moment.";
		case "rejected":
			return "Discord rejected the change.";
	}
}

const sameRoles = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((role) => b.includes(role));

// One game's Winged Aviator role. It decides about one member at a time, so
// a command, a gateway event and a pass never race on the same member.
function createGameAviators(
	db: Database,
	discord: AviatorDiscord,
	game: Game,
	roleId: string,
) {
	const tails = new Map<string, Promise<unknown>>();
	// Per member, whether the bot's own last role change left them holding
	// the role, until the update it causes arrives. That update is no hand
	// edit, so a removal for a discharge doesn't end the status.
	const moving = new Map<string, boolean>();
	// Per member, the updates that move the role and still wait their turn.
	// discord.js's cache already shows their move, so a check that finds one
	// waits for it: a hand edit decides by itself, and the bot's own change
	// runs the waiting check, by its give reason, after it.
	const queuedMoves = new Map<string, number>();
	const waiting = new Map<string, string>();
	function countMove(id: string, by: 1 | -1) {
		const n = (queuedMoves.get(id) ?? 0) + by;
		if (n) queuedMoves.set(id, n);
		else queuedMoves.delete(id);
	}
	const row = (id: string) =>
		and(eq(wingedAviators.roleId, roleId), eq(wingedAviators.memberId, id));
	const fields = (id: string) => ({ discord_id: id, role: game.roleName });

	function serial<T>(id: string, fn: () => Promise<T>) {
		const run = (tails.get(id) ?? Promise.resolve()).then(fn);
		const tail = run.catch(() => {});
		tails.set(id, tail);
		void tail.then(() => {
			if (tails.get(id) === tail) tails.delete(id);
		});
		return run;
	}

	// A read that fails counts as no status, so the bot changes nothing.
	async function isAviator(id: string) {
		try {
			const found = await db.select().from(wingedAviators).where(row(id));
			return found.length > 0;
		} catch (err) {
			log.error("winged_aviator_unread", { ...fields(id), err });
			return false;
		}
	}

	async function record(id: string) {
		try {
			await db
				.insert(wingedAviators)
				.values({ roleId, memberId: id })
				.onConflictDoNothing();
		} catch (err) {
			log.error("winged_aviator_not_recorded", { ...fields(id), err });
			return false;
		}
		log.info("winged_aviator_recorded", fields(id));
		return true;
	}

	async function unrecord(id: string) {
		try {
			await db.delete(wingedAviators).where(row(id));
		} catch (err) {
			log.error("winged_aviator_not_ended", { ...fields(id), err });
			return false;
		}
		log.info("winged_aviator_ended", fields(id));
		return true;
	}

	// The 7Cav API logs a failed read. No milpac means no discharge can
	// reach the member.
	async function readMilpac(id: string) {
		const milpac = await discord.milpac(id);
		if (milpac === "not_found") return "none";
		if (typeof milpac === "string") return "unread";
		return discharges.has(milpac.primary.positionTitle)
			? "discharged"
			: "active";
	}

	// Returns why Discord refused, or undefined once the role moved. A member
	// not in the server is no fault: a rejoin brings the role back.
	async function setRole(id: string, holds: boolean, reason: string) {
		moving.set(id, holds);
		const line = { ...fields(id), holds, reason };
		try {
			await discord.setRole(id, roleId, holds, reason);
		} catch (err) {
			moving.delete(id);
			const refusal = refusalOf(err);
			if (refusal === "not_in_server")
				log.info("winged_aviator_role_unchanged", line);
			// One msg per kind, so each is its own Sentry issue.
			else log.error(`winged_aviator_role_${refusal}`, { ...line, err });
			return refusal;
		}
		log.info("winged_aviator_role_changed", line);
		return undefined;
	}

	// Makes the role follow the milpac. A read that fails changes nothing,
	// and a change Discord refuses waits for the next check.
	async function check(id: string, giveReason: string) {
		waiting.delete(id);
		const read = await readMilpac(id);
		const roles = discord.roles(id);
		if (queuedMoves.has(id)) waiting.set(id, giveReason);
		if (read === "unread" || !roles || queuedMoves.has(id)) return;
		const holds = roles.includes(roleId);
		const discharged = read === "discharged";
		if (discharged && holds) await setRole(id, false, reasons.discharge);
		else if (!discharged && !holds) await setRole(id, true, giveReason);
	}

	// Whether this update is the one the bot's own last change caused. An
	// update that moved the role the other way ends the note too: the change
	// it noted never came.
	function ownChange(id: string, held: boolean, holds: boolean) {
		const leftHolding = moving.get(id);
		if (leftHolding === undefined || held === holds) return false;
		moving.delete(id);
		return leftHolding === holds;
	}

	// Every pass records the role holders first, catching a grant whose event
	// or record was lost. The startup pass gives the role back by
	// the startup reason, since it can't tell what happened while the bot was
	// down.
	async function pass(
		list: ReadonlyMap<string, readonly string[]>,
		startup: boolean,
	) {
		for (const [id, roles] of list)
			if (roles.includes(roleId))
				await serial(id, async () => {
					const holds = discord.roles(id)?.includes(roleId);
					if (holds && !(await isAviator(id))) await record(id);
				});
		const ids = await db
			.select({ id: wingedAviators.memberId })
			.from(wingedAviators)
			.where(eq(wingedAviators.roleId, roleId));
		const giveReason = startup ? reasons.startup : reasons.reEnlist;
		for (const { id } of ids)
			await serial(id, async () => {
				if (await isAviator(id)) await check(id, giveReason);
			});
	}

	async function run() {
		for (let startup = true; ; startup = false) {
			let list = discord.members();
			while (!list) {
				await discord.sleep(listPoll);
				list = discord.members();
			}
			await pass(list, startup).catch((err: unknown) =>
				log.error("winged_aviator_pass_failed", {
					role: game.roleName,
					startup,
					err,
				}),
			);
			await discord.sleep(passEvery);
		}
	}

	return {
		run,

		memberJoined: (id: string) =>
			serial(id, async () => {
				if (await isAviator(id)) await check(id, reasons.rejoin);
			}),

		// A role given by hand makes the member a winged aviator, and one
		// removed by hand ends the status. Any other role change on a winged
		// aviator reads their milpac again: the forum moves their roles on a
		// discharge and on a re-enlistment.
		memberUpdated(
			id: string,
			before: readonly string[],
			after: readonly string[],
		) {
			const held = before.includes(roleId);
			const holds = after.includes(roleId);
			const moves = held !== holds;
			if (moves) countMove(id, 1);
			return serial(id, async () => {
				if (moves) countMove(id, -1);
				if (ownChange(id, held, holds)) {
					const giveReason = waiting.get(id);
					waiting.delete(id);
					if (giveReason && (await isAviator(id))) await check(id, giveReason);
					return;
				}
				let aviator = await isAviator(id);
				if (holds && !aviator) {
					if (!(await record(id))) return;
					aviator = true;
				} else if (held && !holds && aviator) {
					waiting.delete(id);
					await unrecord(id);
					return;
				}
				if (aviator && !sameRoles(before, after))
					await check(id, reasons.reEnlist);
			});
		},

		// /winged-aviator add. A member with no discharge gets the role, and
		// becomes a winged aviator only if Discord gives it. One whose milpac
		// shows a discharge becomes one without it. roles are the member's as
		// the command resolved them.
		add: (id: string, roles: readonly string[], reason: string) =>
			serial(id, async () => {
				const who = userMention(id);
				const read = await readMilpac(id);
				if (read === "unread")
					return `❌ ${readFailed} ${who}'s milpac, so nothing changed. Try again in a moment.`;
				const already = await isAviator(id);
				// A winged aviator no milpac names, such as one given the role by
				// hand, has no discharge, so the command goes on for them.
				if (read === "none" && !already)
					return `❌ ${noMilpac} ${who}'s Discord account, so nothing changed. Check you picked the right member.`;
				const status = `${already ? alreadyAviator : nowAviator} for ${game.name}`;
				const unsaved = `❌ ${notSaved} ${who}'s status as a winged aviator for ${game.name}. Try again in a moment.`;
				const holds = roles.includes(roleId);
				if (read === "discharged") {
					const refused = holds && (await setRole(id, false, reason));
					if (refused)
						return `❌ ${notTaken} the ${game.roleName} role from ${who}, whose milpac shows a discharge, so nothing changed. ${refusalText(refused, game)}`;
					if (!already && !(await record(id))) return unsaved;
					return `⚠️ ${who} ${status}, but their milpac shows a discharge. ${comesOnReEnlist}`;
				}
				const refused = !holds && (await setRole(id, true, reason));
				if (refused) {
					const outcome = already
						? `. They're still a winged aviator for ${game.name}.`
						: `, so they aren't a winged aviator for ${game.name}.`;
					return `❌ ${notGiven} ${who} the ${game.roleName} role${outcome} ${refusalText(refused, game)}`;
				}
				if (!already && !(await record(id))) return unsaved;
				return `✅ ${who} ${status}, with the ${game.roleName} role.`;
			}),

		// /winged-aviator remove. It takes the role too, so a later
		// re-enlistment gives nothing back.
		remove: (id: string, roles: readonly string[], reason: string) =>
			serial(id, async () => {
				const who = userMention(id);
				const was = await isAviator(id);
				const holds = roles.includes(roleId);
				if (!was && !holds)
					return `⚠️ ${who} ${neither} for ${game.name} and doesn't hold the ${game.roleName} role, so nothing changed.`;
				const refused = holds && (await setRole(id, false, reason));
				if (refused)
					return `❌ ${notTaken} the ${game.roleName} role from ${who}, so nothing changed. ${refusalText(refused, game)}`;
				if (was && !(await unrecord(id)))
					return `❌ ${notSaved} ${who}'s status as a winged aviator for ${game.name}. Try again in a moment.`;
				return `✅ ${who} ${removed} for ${game.name}.`;
			}),
	};
}
type GameAviators = ReturnType<typeof createGameAviators>;

// Every game's role. A game with no role ID tracks nobody, and
// /winged-aviator refuses it.
export function createWingedAviators(
	db: Database,
	discord: AviatorDiscord,
	roleIds: Record<GameName, string | undefined>,
) {
	const byGame = new Map<string, GameAviators>();
	for (const game of games) {
		const roleId = roleIds[game.name];
		if (roleId)
			byGame.set(game.name, createGameAviators(db, discord, game, roleId));
	}
	const each = (fn: (aviators: GameAviators) => Promise<unknown>) =>
		Promise.all([...byGame.values()].map(fn));

	return {
		game: (name: string) => byGame.get(name),
		memberJoined: (id: string) => each((g) => g.memberJoined(id)),
		memberUpdated: (
			id: string,
			before: readonly string[],
			after: readonly string[],
		) => each((g) => g.memberUpdated(id, before, after)),

		// Runs each game's startup pass once the member list is complete, then
		// a pass every hour.
		start() {
			for (const game of games)
				if (!byGame.has(game.name))
					log.warn("winged_aviators_off", {
						game: game.name,
						unset: game.roleEnv,
					});
			each((g) => g.run()).catch((err: unknown) =>
				log.error("winged_aviators_stopped", { err }),
			);
		},
	};
}
export type WingedAviators = ReturnType<typeof createWingedAviators>;
