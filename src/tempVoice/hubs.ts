import { isDeepStrictEqual } from "node:util";
import { RateLimitError } from "discord.js";
import { eq } from "drizzle-orm";
import type { Database } from "../db/index.ts";
import { type Change, changeLog, hubs as hubsTable } from "../db/schema.ts";
import { log } from "../log.ts";
import { acceptedRoles, type Editor } from "../roleSet.ts";
import {
	categoryFull,
	createFailure,
	type Hub,
	type SpawnFailure,
	type TempVoice,
} from "./runtime.ts";

// The panel's saves of the hubs (GLOSSARY.md): create, register, update and
// remove. Each writes the hub with its change log entry, then hands it to the
// runtime, so the next join uses it.

// A panel save's bounds. A spawned channel's name adds " - 12" to the base
// string, and Discord allows 100 characters. The ceiling on a bitrate is the
// guild's.
export const hubLimits = {
	baseString: 90,
	channelName: 100,
	userLimit: 99,
	bitrateMin: 8000,
	deleteDelayMinutes: 240,
};

export type HubChannel = {
	name: string;
	type: "voice" | "category" | "other";
	parentId: string | null;
};

// The guild as the gateway last told it. connected is false while the gateway
// connection is down, when it may be out of date.
export type HubGuild = {
	connected: boolean;
	maxBitrate: number;
	channels: ReadonlyMap<string, HubChannel>;
};

export type HubDiscord = {
	guild(): HubGuild | undefined;
	create(channel: {
		name: string;
		parentId: string;
		reason: string;
	}): Promise<string>;
	rename(channelId: string, name: string, reason: string): Promise<unknown>;
	delete(channelId: string, reason: string): Promise<unknown>;
};

export type HubSettings = Pick<
	Hub,
	| "baseString"
	| "permissionSource"
	| "moderatorRoleIds"
	| "userLimit"
	| "bitrate"
	| "deleteDelayMinutes"
	| "enabled"
	| "renamingAllowed"
	| "lockingAllowed"
>;

// A broken hub (GLOSSARY.md) has lost its channel, or its channel's category.
export const isBroken = (guild: HubGuild, hub: Pick<Hub, "channelId">) =>
	!guild.channels.get(hub.channelId)?.parentId;

// Why a hub's spawn or a channel change failed, in plain words, never
// Discord's own.
export const failureWords: Record<SpawnFailure, string> = {
	no_category: "the hub channel has no category",
	full: categoryFull,
	rate_limited: "Discord's rate limit was reached",
	missing_permissions: "the bot is missing permissions",
	discord_error: "Discord answered with an error",
	move_failed: "the member could not be moved",
};

// A rename's limit can be 10 minutes, so its refusal says how long to wait.
function refusalWords(err: unknown) {
	const words = failureWords[createFailure(err)];
	if (!(err instanceof RateLimitError)) return words;
	const minutes = Math.ceil(err.retryAfter / 60_000);
	return `${words}, try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

// Why a save was refused, which the client words. "no-guild" is a guild the
// gateway hasn't sent yet.
export type HubRefusal =
	| "no-guild"
	| "category-gone"
	| "channel-gone"
	| "no-category"
	| "already-hub"
	| "gone"
	| "stale"
	| "broken"
	| "ineligible"
	| "bitrate"
	| "unchanged";
type Refused = { refused: HubRefusal } | { refused: "discord"; why: string };

function discordRefused(
	call: "create" | "rename",
	err: unknown,
	fields: Record<string, unknown>,
): Refused {
	log.warn(`panel_hub_${call}_refused`, { ...fields, err });
	return { refused: "discord", why: refusalWords(err) };
}

// A hub's settings as its change log entries key them, as the Go panel did.
const fieldsOf = (hub: Hub) => ({
	hub_channel: hub.channelId,
	base_string: hub.baseString,
	permission_source: hub.permissionSource,
	moderator_roles: hub.moderatorRoleIds.toSorted(),
	user_limit: hub.userLimit,
	bitrate: hub.bitrate,
	delete_delay_minutes: hub.deleteDelayMinutes,
	enabled: hub.enabled,
	renaming_allowed: hub.renamingAllowed,
	locking_allowed: hub.lockingAllowed,
});

// The fields that differ. A hub that did not exist or no longer does has null
// in every field.
function diffOf(before: Hub | undefined, after: Hub | undefined) {
	const was: Record<string, unknown> = before ? fieldsOf(before) : {};
	const is: Record<string, unknown> = after ? fieldsOf(after) : {};
	return Object.fromEntries(
		Object.keys({ ...was, ...is })
			.filter((field) => !isDeepStrictEqual(was[field], is[field]))
			.map((field): [string, Change] => [
				field,
				{ before: was[field] ?? null, after: is[field] ?? null },
			]),
	);
}

const who = (by: Editor) =>
	`${by.forumUsername} (forum user ${by.forumUserId})`;

export function createHubs(
	db: Database,
	discord: HubDiscord,
	voice: Pick<TempVoice, "applyHub" | "removeHub" | "status">,
) {
	type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

	// Each save ends with the runtime, and the next one starts after it. So the
	// runtime gets the saves in the order the store took them, and a late update
	// never brings a removed hub back.
	let last: Promise<unknown> = Promise.resolve();
	function inTurn<Result>(save: () => Promise<Result>) {
		const turn = last.then(save);
		last = turn.catch(() => {});
		return turn;
	}

	// Holds the hub's row until the transaction ends. Two containers can run at
	// once in a deploy, and inTurn orders the saves of one.
	const locked = async (tx: Tx, id: number) => {
		const [hub] = await tx
			.select()
			.from(hubsTable)
			.where(eq(hubsTable.id, id))
			.for("update");
		return hub;
	};

	// A new hub with the default settings, or undefined when the channel is
	// already one.
	async function add(
		action: "create_hub" | "register_hub",
		hub: { channelId: string; baseString: string },
		by: Editor,
		more: Record<string, Change> = {},
	) {
		const stored = await db.transaction(async (tx) => {
			const [row] = await tx
				.insert(hubsTable)
				.values(hub)
				.onConflictDoNothing()
				.returning();
			if (row)
				await tx.insert(changeLog).values({
					...by,
					hubId: row.id,
					action,
					diff: { ...more, ...diffOf(undefined, row) },
				});
			return row;
		});
		if (stored) voice.applyHub(stored);
		return stored;
	}

	const saves = {
		// Makes a voice channel in a category, and a hub of it. The channel takes
		// the category's permissions.
		async create(
			posted: { categoryId: string; channelName: string; baseString: string },
			by: Editor,
		): Promise<{ saved: number } | Refused> {
			const { categoryId, channelName, baseString } = posted;
			const guild = discord.guild();
			if (!guild) return { refused: "no-guild" };
			if (guild.channels.get(categoryId)?.type !== "category")
				return { refused: "category-gone" };
			let channelId: string;
			try {
				channelId = await discord.create({
					name: channelName,
					parentId: categoryId,
					reason: `Panel: hub created by ${who(by)}`,
				});
			} catch (err) {
				return discordRefused("create", err, { category_id: categoryId });
			}
			try {
				const hub = await add("create_hub", { channelId, baseString }, by, {
					channel_name: { before: null, after: channelName },
				});
				if (!hub) throw new Error(`channel ${channelId} is already a hub`);
				return { saved: hub.id };
			} catch (err) {
				await discord
					.delete(channelId, "Panel: the hub could not be saved")
					.catch((err: unknown) =>
						log.error("panel_hub_channel_left_behind", {
							channel_id: channelId,
							err,
						}),
					);
				throw err;
			}
		},

		async register(
			{ channelId, baseString }: { channelId: string; baseString: string },
			by: Editor,
		): Promise<{ saved: number } | Refused> {
			const guild = discord.guild();
			if (!guild) return { refused: "no-guild" };
			const channel = guild.channels.get(channelId);
			if (channel?.type !== "voice") return { refused: "channel-gone" };
			if (!channel.parentId) return { refused: "no-category" };
			const hub = await add("register_hub", { channelId, baseString }, by);
			return hub ? { saved: hub.id } : { refused: "already-hub" };
		},

		// Saves a hub's form, loaded at `version`. rename is the hub channel's new
		// name, and absent when the admin left the name alone, so a rename made in
		// Discord since the form loaded stands. The rename goes to Discord first,
		// and one Discord refuses saves nothing.
		async update(
			posted: {
				id: number;
				version: number;
				rename?: string;
				settings: HubSettings;
			},
			eligible: ReadonlySet<string>,
			by: Editor,
		): Promise<{ saved: number } | Refused> {
			const guild = discord.guild();
			if (!guild) return { refused: "no-guild" };
			let renamed: Change | undefined;
			try {
				const result = await db.transaction<{ hub: Hub } | Refused>(
					async (tx) => {
						const before = await locked(tx, posted.id);
						if (!before) return { refused: "gone" };
						if (before.version !== posted.version) return { refused: "stale" };
						const channel = guild.channels.get(before.channelId);
						if (!channel || isBroken(guild, before))
							return { refused: "broken" };
						const moderatorRoleIds = acceptedRoles(
							posted.settings.moderatorRoleIds,
							before.moderatorRoleIds,
							eligible,
						);
						if (!moderatorRoleIds) return { refused: "ineligible" };
						if (posted.settings.bitrate > guild.maxBitrate)
							return { refused: "bitrate" };

						const after = { ...before, ...posted.settings, moderatorRoleIds };
						const diff = diffOf(before, after);
						const { rename } = posted;
						const renames = rename !== undefined && rename !== channel.name;
						if (!renames && Object.keys(diff).length === 0)
							return { refused: "unchanged" };
						if (renames) {
							try {
								await discord.rename(
									before.channelId,
									rename,
									`Panel: hub channel renamed by ${who(by)}`,
								);
							} catch (err) {
								return discordRefused("rename", err, { hub_id: before.id });
							}
							renamed = { before: channel.name, after: rename };
							diff.channel_name = renamed;
						}

						const { id, channelId, ...values } = after;
						const [hub] = await tx
							.update(hubsTable)
							.set({ ...values, version: before.version + 1 })
							.where(eq(hubsTable.id, id))
							.returning();
						if (!hub) throw new Error(`hub ${id} is gone under its lock`);
						await tx
							.insert(changeLog)
							.values({ ...by, hubId: id, action: "update_hub", diff });
						return { hub };
					},
				);
				if ("refused" in result) return result;
				voice.applyHub(result.hub);
				return { saved: result.hub.version };
			} catch (err) {
				// The channel keeps its new name with no change log entry, so the line
				// names both. The throw pages.
				if (renamed)
					log.warn("panel_hub_not_saved_after_rename", {
						hub_id: posted.id,
						...renamed,
						err,
					});
				throw err;
			}
		},

		// Deletes the hub a preview showed at `version`. Its voice channel stays in
		// Discord.
		async remove(
			posted: { id: number; version: number },
			by: Editor,
		): Promise<{ removed: number } | Refused> {
			const result = await db.transaction<{ hub: Hub } | Refused>(
				async (tx) => {
					const hub = await locked(tx, posted.id);
					if (!hub) return { refused: "gone" };
					if (hub.version !== posted.version) return { refused: "stale" };
					await tx.delete(hubsTable).where(eq(hubsTable.id, hub.id));
					await tx.insert(changeLog).values({
						...by,
						hubId: hub.id,
						action: "remove_hub",
						diff: diffOf(hub, undefined),
					});
					return { hub };
				},
			);
			if ("refused" in result) return result;
			voice.removeHub(result.hub);
			return { removed: result.hub.id };
		},
	};

	return {
		guild: discord.guild,
		status: voice.status,
		create: (...args: Parameters<typeof saves.create>) =>
			inTurn(() => saves.create(...args)),
		register: (...args: Parameters<typeof saves.register>) =>
			inTurn(() => saves.register(...args)),
		update: (...args: Parameters<typeof saves.update>) =>
			inTurn(() => saves.update(...args)),
		remove: (...args: Parameters<typeof saves.remove>) =>
			inTurn(() => saves.remove(...args)),
	};
}

export type Hubs = ReturnType<typeof createHubs>;
