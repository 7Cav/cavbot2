import {
	DiscordAPIError,
	type OverwriteType,
	RateLimitError,
	RESTJSONErrorCodes,
	userMention,
} from "discord.js";
import { eq } from "drizzle-orm";
import type { Database } from "../db/index.ts";
import { hubs as hubsTable, spawnedChannels } from "../db/schema.ts";
import { log } from "../log.ts";
import { type RankLadder, readRankLadder } from "../rankLadder.ts";
import { moderatorRoles, readRoleSet } from "../roleSet.ts";
import { admits, lockOverwrites, type Overwrite } from "./locks.ts";
import { suggestNames } from "./names.ts";

// Temporary voice channels (GLOSSARY.md): a join to a hub creates a spawned
// channel and moves the member into it, and an empty one is deleted. While it
// lives it has an owner, by the handover rule, who may rename and lock it.
//
// discord.js puts each gateway event in its cache and then emits it, in
// order. So the cache is the one record of who is where, and each decision
// made after an await reads it again.

// What the bot reads of a guild, in the shape of discord.js's Guild.
export type VoiceGuild = {
	id: string;
	channels: {
		cache: ReadonlyMap<
			string,
			{
				name: string;
				parentId: string | null;
				// A thread has none.
				permissionOverwrites?: {
					cache: ReadonlyMap<
						string,
						{
							id: string;
							type: OverwriteType;
							allow: { bitfield: bigint };
							deny: { bitfield: bigint };
						}
					>;
				};
			}
		>;
	};
	voiceStates: { cache: ReadonlyMap<string, { channelId: string | null }> };
	// Holds at least every member in voice.
	members: {
		cache: ReadonlyMap<
			string,
			{ roles: { cache: ReadonlyMap<string, unknown> } }
		>;
	};
};

export type VoiceDiscord = {
	// Undefined while the guild is unavailable, when the cache confirms nothing.
	guild(): VoiceGuild | undefined;
	// Temp VC takes no notice of a recorder (GLOSSARY.md).
	isRecorder(userId: string): boolean;
	// Returns the new channel's ID, with the channel in the cache. With no
	// permissionsFrom, Discord copies the category's permissions.
	create(channel: {
		name: string;
		parentId: string;
		userLimit: number;
		bitrate: number;
		permissionsFrom?: string;
		reason: string;
	}): Promise<string>;
	move(memberId: string, channelId: string): Promise<unknown>;
	rename(channelId: string, name: string, reason: string): Promise<unknown>;
	delete(channelId: string, reason: string): Promise<unknown>;
	// Replaces a channel's whole overwrite list, in Discord and in the cache.
	setOverwrites(
		channelId: string,
		overwrites: readonly Overwrite[],
		reason: string,
	): Promise<unknown>;
	// Lets a member connect, and keeps the rest of their overwrite.
	admit(channelId: string, memberId: string, reason: string): Promise<unknown>;
	// False for someone who is not in the server.
	sees(channelId: string, memberId: string): boolean;
	// Posts in a channel's text chat, pinging these members alone.
	tell(
		channelId: string,
		memberIds: readonly string[],
		content: string,
	): Promise<unknown>;
	// Posts in a channel's text chat, pinging nobody, with a button for each
	// suggested name.
	announce(
		channelId: string,
		content: string,
		suggestions: readonly string[],
	): Promise<unknown>;
	// Posts a lock notice with its controls, pinging nobody, and returns its
	// message ID.
	postLockNotice(channelId: string, content: string): Promise<string>;
	// Edits a lock notice and takes its controls away.
	closeLockNotice(
		channelId: string,
		messageId: string,
		content: string,
	): Promise<unknown>;
};

export type Hub = typeof hubsTable.$inferSelect;

type SpawnedChannel = Omit<typeof spawnedChannels.$inferSelect, "channelId"> & {
	// The member the bot is moving in, from the create until a voice event
	// shows them inside. Meanwhile the channel counts as neither empty nor gone,
	// since Discord's answer to a call can come before the event it causes.
	arriving?: string;
	// Its hub's delete delay, while the channel is empty.
	wait?: { emptiedAt: number; timer: NodeJS.Timeout };
	deleting?: boolean;
	// The last of the changes to who can join, see inAccessTurn.
	access?: Promise<unknown>;
};

// Why a hub's spawn failed, as the log names it.
export type SpawnFailure =
	| "no_category"
	| "full"
	| "rate_limited"
	| "missing_permissions"
	| "discord_error"
	| "move_failed";

export const categoryFull = "this category is full";
export const notCreated = "Cavbot could not create your channel.";
export const reported = "The error has been reported to S6.";

function failureText(memberId: string, cause: SpawnFailure) {
	const who = userMention(memberId);
	switch (cause) {
		case "full":
			return `${who} ${categoryFull}. Wait for a channel to empty, then join again.`;
		// The bot's own refusal, which reaches nobody at S6.
		case "no_category":
			return `${who} ${notCreated}`;
		default:
			return `${who} ${notCreated} ${reported}`;
	}
}

export const noOwner = "This channel has no owner";
export const owns = "owns this channel";
export const nowOwns = "now owns this channel";
export const renameHint = "can rename it with /voice-rename";
export const buttonHint = "or a button below";

// The ownership notice (GLOSSARY.md), at the channel's create or a handover.
function ownershipNotice(
	event: "create" | "handover",
	ownerId: string | null,
	renamingAllowed: boolean,
	suggests: boolean,
) {
	if (!ownerId)
		return event === "create"
			? `${noOwner}. The first Cav member to join it becomes the owner.`
			: `${noOwner} now.`;
	const line = `${userMention(ownerId)} ${event === "create" ? owns : nowOwns}`;
	if (!renamingAllowed) return `${line}.`;
	return `${line} and ${renameHint}${suggests ? ` ${buttonHint}` : ""}.`;
}

export const lockedChannel = "locked this channel";
export const unlockedChannel = "unlocked this channel";

export const mentions = (memberIds: readonly string[]) =>
	memberIds.map((id) => userMention(id)).join(", ");

// Who runs a command or presses a button.
export type Invoker = { id: string; username: string };

// Why a member may not change a spawned channel.
export type VoiceRefusal =
	| { refused: "no_voice" | "gone" }
	| { refused: "not_spawned"; channelId: string }
	| { refused: "not_owner"; ownerId: string | null };
type DiscordRefusal =
	| { refused: "gone" }
	| { refused: "rate_limited"; until: Date }
	| { refused: "discord"; cause: SpawnFailure };

export type RenameRefusal =
	| VoiceRefusal
	| DiscordRefusal
	| { refused: "not_allowed" };
export type LockRefusal =
	| VoiceRefusal
	| DiscordRefusal
	| {
			refused:
				| "not_allowed"
				| "already_locked"
				| "not_locked"
				// The hub is gone or broken, so its permissions can't be copied back.
				| "no_source"
				// The lock notice's own rule.
				| "not_locker";
	  };

// What a let-in did with each member picked.
export type LetIn = {
	letIn: string[];
	skipped: { id: string; why: "bot" | "guest" | "cannot_see" }[];
	failed: string[];
	// False when the new guests got no ping.
	told: boolean;
};

const codeOf = (err: unknown) =>
	err instanceof DiscordAPIError ? err.code : undefined;

// Discord has no error code for a category that holds its 50 channels. It
// answers Invalid Form Body, with this code under parent_id.
const categoryCap = "CHANNEL_PARENT_MAX_CHANNELS";

export function createFailure(err: unknown): SpawnFailure {
	if (err instanceof RateLimitError) return "rate_limited";
	if (!(err instanceof DiscordAPIError)) return "discord_error";
	if (
		err.code === RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached ||
		JSON.stringify(err.rawError).includes(categoryCap)
	)
		return "full";
	return err.status === 403 ? "missing_permissions" : "discord_error";
}

// Discord can hear of a leave before the cache does. Then it refuses the
// move, and the spawn ends as any leave does.
const memberLeft = (err: unknown) => {
	const code = codeOf(err);
	return (
		code === RESTJSONErrorCodes.TargetUserIsNotConnectedToVoice ||
		code === RESTJSONErrorCodes.UnknownMember
	);
};

// A rate limit, or a 4xx other than 403, is no fault on-call can fix.
const changeFault = (err: unknown) =>
	!(err instanceof RateLimitError) &&
	!(err instanceof DiscordAPIError && err.status !== 403);

const nameLimit = 100;

// "<base string> - <number>", with the base string cut to fit Discord's limit.
export function channelName(baseString: string, number: number) {
	const suffix = ` - ${number}`;
	return [...baseString].slice(0, nameLimit - suffix.length).join("") + suffix;
}

// User IDs in number order. A shorter ID is a lower number.
const byUserId = (a: string, b: string) =>
	a.length - b.length || (a < b ? -1 : 1);

export function createTempVoice(
	db: Database,
	discord: VoiceDiscord,
	// A member's position titles, or none when their milpac can't be read.
	billetsOf: (memberId: string) => Promise<string[]>,
) {
	// By hub channel ID.
	const hubs = new Map<string, Hub>();
	// Every spawned channel the bot tracks, by channel ID.
	const channels = new Map<string, SpawnedChannel>();
	let ladder: RankLadder;
	// The hub joins with a create or a move in progress. Each holds its number,
	// and a member's further joins of that hub do nothing until it ends.
	const spawning = new Set<{
		hubId: number;
		memberId: string;
		number: number;
	}>();
	// The members in a hub when the guild arrived. Their join was not seen, so
	// their next voice event in that hub counts as one.
	let unseenJoins = new Set<string>();
	// Each hub's last spawn failure, until a spawn from it succeeds.
	const lastFailure = new Map<number, { at: Date; cause: SpawnFailure }>();
	// The hubs whose last call of each kind failed. Only the first failure of a
	// streak is an ERROR, so a hub that stays broken pages once.
	const failing = {
		create: new Set<number | null>(),
		delete: new Set<number | null>(),
		rename: new Set<number | null>(),
		// And unlock.
		lock: new Set<number | null>(),
		guest_add: new Set<number | null>(),
	};

	function logFailure(
		what: keyof typeof failing,
		hubId: number | null,
		fields: Record<string, unknown>,
	) {
		const level = failing[what].has(hubId) ? "warn" : "error";
		failing[what].add(hubId);
		log[level](`spawned_channel_${what}_failed`, { hub_id: hubId, ...fields });
	}

	// Logs a change to a channel that Discord refused.
	function changeRefused(
		what: Exclude<keyof typeof failing, "create">,
		channelId: string,
		hubId: number | null,
		err: unknown,
		more: Record<string, unknown> = {},
	) {
		const fields = { channel_id: channelId, ...more, err };
		if (changeFault(err)) logFailure(what, hubId, fields);
		else
			log.warn(`spawned_channel_${what}_refused`, { hub_id: hubId, ...fields });
	}

	const hubById = (id: number | null) =>
		hubs.values().find((hub) => hub.id === id);

	const inChannel = (memberId: string, channelId: string) =>
		discord.guild()?.voiceStates.cache.get(memberId)?.channelId === channelId;

	// Everyone in voice but the recorders.
	const inVoice = () =>
		discord
			.guild()
			?.voiceStates.cache.entries()
			.filter(([id]) => !discord.isRecorder(id));

	// Undefined while the guild is unavailable, which never reads as empty.
	const occupied = (channelId: string) =>
		inVoice()?.some(([, state]) => state.channelId === channelId);

	// The smallest number that no channel of the hub has.
	function nextNumber(hubId: number) {
		const used = new Set(
			[...channels.values(), ...spawning]
				.filter((c) => c.hubId === hubId)
				.map((c) => c.number),
		);
		let number = 1;
		while (used.has(number)) number++;
		return number;
	}

	// The row writes run one at a time, in order, so the last owner is the one
	// stored, and a deleted channel's row never comes back.
	let lastWrite = Promise.resolve();
	const inTurn = (write: () => Promise<void>) => {
		lastWrite = lastWrite.then(write);
		return lastWrite;
	};

	// A row that stays goes after the next restart, whose sweep finds its channel
	// gone.
	const deleteRow = (channelId: string) =>
		inTurn(async () => {
			try {
				await db
					.delete(spawnedChannels)
					.where(eq(spawnedChannels.channelId, channelId));
			} catch (err) {
				log.error("spawned_channel_row_not_deleted", {
					channel_id: channelId,
					err,
				});
			}
		});

	// Stores a channel with its owner and its lock. A write that fails leaves the
	// channel tracked, but a restart then loses what it held unless a later write
	// stores it first.
	const saveRow = (channelId: string, channel: SpawnedChannel) =>
		inTurn(async () => {
			if (!channels.has(channelId)) return;
			const { hubId, number, ownerId, lockedBy, lockNoticeId } = channel;
			const changes = { ownerId, lockedBy, lockNoticeId };
			try {
				await db
					.insert(spawnedChannels)
					.values({
						channelId,
						// The hub may have been removed since the join.
						hubId: hubById(hubId) ? hubId : null,
						number,
						...changes,
					})
					.onConflictDoUpdate({
						target: spawnedChannels.channelId,
						set: changes,
					});
			} catch (err) {
				log.error("spawned_channel_not_recorded", {
					channel_id: channelId,
					hub_id: hubId,
					err,
				});
			}
		});

	const rolesOf = (memberId: string) => [
		...(discord.guild()?.members.cache.get(memberId)?.roles.cache.keys() ?? []),
	];

	// Who owns a channel by the handover rule (GLOSSARY.md). An owner inside
	// keeps it. A rank roles save checks that they are still a Cav member.
	function ownerByRule(
		channelId: string,
		{ ownerId, arriving, wait }: SpawnedChannel,
		ranksSaved = false,
	) {
		const states = inVoice();
		if (!states) return ownerId;
		const inside = states
			.filter(([id, state]) => state.channelId === channelId || id === arriving)
			.map(([id]) => id)
			.toArray();
		// An empty channel is about to go, unless it waits out a delete delay.
		if (!inside.length) return wait ? null : ownerId;
		const cavMembers = inside.filter((id) => ladder.cavMember(rolesOf(id)));
		if (ownerId && (ranksSaved ? cavMembers : inside).includes(ownerId))
			return ownerId;
		const place = (id: string) => ladder.place(rolesOf(id));
		const [next] = cavMembers.sort(
			(a, b) => place(a) - place(b) || byUserId(a, b),
		);
		return next ?? null;
	}

	// Posts the ownership notice. A notice that fails leaves the owner as is.
	async function postNotice(
		channelId: string,
		channel: SpawnedChannel,
		event: "create" | "handover",
	) {
		const { ownerId } = channel;
		const hub = hubById(channel.hubId);
		const renamingAllowed = hub?.renamingAllowed ?? true;
		const cache = discord.guild()?.channels.cache;
		const category = cache?.get(cache.get(channelId)?.parentId ?? "")?.name;
		const suggestions =
			ownerId && renamingAllowed
				? suggestNames(
						await billetsOf(ownerId),
						`${hub?.baseString ?? ""} ${category ?? ""}`,
					)
				: [];
		// The channel went or changed hands during the lookup.
		if (!channels.has(channelId) || channel.ownerId !== ownerId) return;
		await discord
			.announce(
				channelId,
				ownershipNotice(
					event,
					ownerId,
					renamingAllowed,
					suggestions.length > 0,
				),
				suggestions,
			)
			.catch((err: unknown) =>
				log.warn("ownership_notice_not_sent", {
					channel_id: channelId,
					owner_id: ownerId,
					err,
				}),
			);
	}

	// Gives a channel another owner, or none.
	async function handOver(
		channelId: string,
		channel: SpawnedChannel,
		ownerId: string | null,
	) {
		channel.ownerId = ownerId;
		log.info("spawned_channel_handed_over", {
			channel_id: channelId,
			hub_id: channel.hubId,
			owner_id: ownerId,
		});
		await Promise.all([
			saveRow(channelId, channel),
			postNotice(channelId, channel, "handover"),
		]);
	}

	// Applies the handover rule to a channel as it stands now.
	async function settleOwner(channelId: string, ranksSaved = false) {
		const channel = channels.get(channelId);
		if (!channel) return;
		const ownerId = ownerByRule(channelId, channel, ranksSaved);
		if (ownerId !== channel.ownerId)
			await handOver(channelId, channel, ownerId);
	}

	function endWait(channel: SpawnedChannel) {
		clearTimeout(channel.wait?.timer);
		channel.wait = undefined;
	}

	// None for a channel whose hub was removed.
	const delayMinutes = ({ hubId }: SpawnedChannel) =>
		hubById(hubId)?.deleteDelayMinutes ?? 0;

	function startWait(
		channelId: string,
		channel: SpawnedChannel,
		emptiedAt: number,
	) {
		const end = emptiedAt + delayMinutes(channel) * 60_000;
		const timer = setTimeout(() => {
			channel.wait = undefined;
			void remove(channelId);
		}, end - Date.now());
		channel.wait = { emptiedAt, timer };
	}

	// Times a hub's empty channels against its delete delay as it stands now.
	// One already empty that long goes at once.
	function retime(hubId: number) {
		for (const [channelId, channel] of channels) {
			if (channel.hubId !== hubId || !channel.wait) continue;
			const { emptiedAt } = channel.wait;
			endWait(channel);
			startWait(channelId, channel, emptiedAt);
		}
	}

	async function untrack(channelId: string) {
		const channel = channels.get(channelId);
		if (!channel) return;
		endWait(channel);
		channels.delete(channelId);
		await deleteRow(channelId);
	}

	// Deletes a channel unless someone is inside. One that Discord does not
	// delete stays tracked until it empties again, or the next restart sweep.
	async function remove(channelId: string) {
		const channel = channels.get(channelId);
		if (!channel || channel.deleting || occupied(channelId) !== false) return;
		const { hubId } = channel;
		const line = { channel_id: channelId, hub_id: hubId };
		channel.deleting = true;
		try {
			await discord.delete(channelId, "empty");
			failing.delete.delete(hubId);
			log.info("spawned_channel_deleted", line);
		} catch (err) {
			if (codeOf(err) !== RESTJSONErrorCodes.UnknownChannel) {
				channel.deleting = false;
				changeRefused("delete", channelId, hubId, err);
				return;
			}
			log.info("spawned_channel_already_gone", line);
		}
		await untrack(channelId);
	}

	// Deletes a channel if it is empty, or starts its hub's delete delay. A
	// channel already in its delay keeps the time it has left.
	async function checkEmpty(channelId: string) {
		const channel = channels.get(channelId);
		if (
			!channel ||
			channel.arriving ||
			channel.wait ||
			occupied(channelId) !== false
		)
			return;
		const minutes = delayMinutes(channel);
		if (minutes <= 0) return remove(channelId);
		startWait(channelId, channel, Date.now());
		log.info("delete_delay_started", {
			channel_id: channelId,
			hub_id: channel.hubId,
			delete_delay_minutes: minutes,
		});
	}

	const recordCreate = (channelId: string, channel: SpawnedChannel) =>
		Promise.all([
			saveRow(channelId, channel),
			postNotice(channelId, channel, "create"),
		]);

	// Deletes at once the channel of a member who never got in. One that can't
	// be deleted, or that someone else joined, stays as any spawned channel.
	async function abandon(channelId: string, channel: SpawnedChannel) {
		channel.arriving = undefined;
		await remove(channelId);
		if (!channels.has(channelId)) return;
		log.info("spawned_channel_kept", { channel_id: channelId });
		channel.ownerId = null;
		channel.ownerId = ownerByRule(channelId, channel);
		await recordCreate(channelId, channel);
	}

	// Keeps the failure for the panel, and tells a member who still waits in the
	// hub that they get no channel.
	async function spawnFailed(hub: Hub, memberId: string, cause: SpawnFailure) {
		lastFailure.set(hub.id, { at: new Date(), cause });
		if (!inChannel(memberId, hub.channelId)) return;
		await discord
			.tell(hub.channelId, [memberId], failureText(memberId, cause))
			.catch((err: unknown) =>
				log.warn("spawn_failure_not_told", {
					hub_id: hub.id,
					member_id: memberId,
					err,
				}),
			);
	}

	async function spawn(hub: Hub, memberId: string) {
		if (!hub.enabled) return;
		const line = { hub_id: hub.id, member_id: memberId };
		const parentId = discord
			.guild()
			?.channels.cache.get(hub.channelId)?.parentId;
		if (!parentId) {
			log.warn("spawn_refused", { ...line, cause: "no_category" });
			return spawnFailed(hub, memberId, "no_category");
		}
		for (const s of spawning)
			if (s.hubId === hub.id && s.memberId === memberId) return;

		const number = nextNumber(hub.id);
		const claim = { hubId: hub.id, memberId, number };
		spawning.add(claim);
		let channelId: string;
		try {
			channelId = await discord.create({
				name: channelName(hub.baseString, number),
				parentId,
				userLimit: hub.userLimit,
				bitrate: hub.bitrate,
				permissionsFrom:
					hub.permissionSource === "hub_channel" ? hub.channelId : undefined,
				reason: `hub ${hub.channelId}, creator ${memberId}`,
			});
		} catch (err) {
			spawning.delete(claim);
			const cause = createFailure(err);
			logFailure("create", hub.id, { member_id: memberId, cause, err });
			return spawnFailed(hub, memberId, cause);
		}
		const channel: SpawnedChannel = {
			hubId: hub.id,
			number,
			ownerId: ladder.cavMember(rolesOf(memberId)) ? memberId : null,
			lockedBy: null,
			lockNoticeId: null,
			arriving: memberId,
		};
		channels.set(channelId, channel);

		let moveError: unknown;
		let moved = false;
		// A member who left during the create gets no move and no message.
		if (inChannel(memberId, hub.channelId))
			try {
				await discord.move(memberId, channelId);
				moved = true;
			} catch (err) {
				if (!memberLeft(err)) moveError = err;
			}
		spawning.delete(claim);
		if (moveError) {
			const cause: SpawnFailure = "move_failed";
			logFailure("create", hub.id, {
				member_id: memberId,
				channel_id: channelId,
				cause,
				err: moveError,
			});
			await abandon(channelId, channel);
			return spawnFailed(hub, memberId, cause);
		}
		if (!moved) {
			log.info("spawn_abandoned", { ...line, channel_id: channelId });
			return abandon(channelId, channel);
		}
		failing.create.delete(hub.id);
		lastFailure.delete(hub.id);
		log.info("spawned_channel_created", {
			...line,
			channel_id: channelId,
			number,
			owner_id: channel.ownerId,
		});
		await recordCreate(channelId, channel);
	}

	const moderatorRolesOf = async ({ hubId }: SpawnedChannel) => [
		...(await readRoleSet(db, moderatorRoles)).roleIds,
		...(hubById(hubId)?.moderatorRoleIds ?? []),
	];

	const holdsOneOf = (memberId: string, roleIds: readonly string[]) =>
		rolesOf(memberId).some((id) => roleIds.includes(id));

	// The spawned channel a member acts on: the one a pressed button names, or
	// the one they are in.
	function channelFor(
		memberId: string,
		named?: string,
	): { channelId: string; channel: SpawnedChannel } | VoiceRefusal {
		const channelId =
			named ?? discord.guild()?.voiceStates.cache.get(memberId)?.channelId;
		if (!channelId) return { refused: "no_voice" };
		const channel = channels.get(channelId);
		if (channel) return { channelId, channel };
		return named ? { refused: "gone" } : { refused: "not_spawned", channelId };
	}

	// Refuses a member who neither owns a channel nor moderates it.
	function ownerRefusal(
		what: "rename" | "lock" | "unlock",
		channelId: string,
		{ hubId, ownerId }: SpawnedChannel,
		by: Invoker,
		moderatorRoleIds: readonly string[],
	): VoiceRefusal | undefined {
		if (ownerId === by.id || holdsOneOf(by.id, moderatorRoleIds)) return;
		// Server Settings let in someone who is no Cav member, or the handover
		// rule failed.
		if (!ownerId)
			log.warn(`${what}_refused_no_owner`, {
				channel_id: channelId,
				hub_id: hubId,
				member_id: by.id,
			});
		return { refused: "not_owner", ownerId };
	}

	// Says why Discord refused a change. A channel it no longer has is untracked.
	async function discordRefusal(
		what: "rename" | "lock" | "guest_add",
		channelId: string,
		hubId: number | null,
		err: unknown,
		more: Record<string, unknown>,
	): Promise<DiscordRefusal> {
		if (codeOf(err) === RESTJSONErrorCodes.UnknownChannel) {
			log.info("spawned_channel_already_gone", {
				channel_id: channelId,
				hub_id: hubId,
			});
			await untrack(channelId);
			return { refused: "gone" };
		}
		changeRefused(what, channelId, hubId, err, more);
		return err instanceof RateLimitError
			? {
					refused: "rate_limited",
					until: new Date(Date.now() + err.retryAfter),
				}
			: { refused: "discord", cause: createFailure(err) };
	}

	// A lock, an unlock, a let-in and a join's guest add all change who can join.
	// On one channel they run one at a time, in the order they came, and each
	// decides once its turn starts. So no guest add lands after an unlock that
	// drops the guest list, and a member who joins while the channel locks is a
	// guest.
	function inAccessTurn<Result>(
		channel: SpawnedChannel,
		change: () => Promise<Result>,
	) {
		const turn = (channel.access ?? Promise.resolve()).then(change);
		channel.access = turn.catch(() => {});
		return turn;
	}

	// Undefined for a channel the cache does not have.
	const overwritesOf = (channelId: string): Overwrite[] | undefined =>
		discord
			.guild()
			?.channels.cache.get(channelId)
			?.permissionOverwrites?.cache.values()
			.map(({ id, type, allow, deny }) => ({
				id,
				type,
				allow: allow.bitfield,
				deny: deny.bitfield,
			}))
			.toArray();

	// The overwrites of a hub's permission source (GLOSSARY.md) as they stand
	// now. None for a removed or broken hub, which has no list to trust.
	function sourceOverwrites(hubId: number | null) {
		const hub = hubById(hubId);
		const parentId =
			hub && discord.guild()?.channels.cache.get(hub.channelId)?.parentId;
		if (!parentId) return undefined;
		return overwritesOf(
			hub.permissionSource === "hub_channel" ? hub.channelId : parentId,
		);
	}

	// Sends a lock's or an unlock's one edit. A refused one changes nothing.
	async function editAccess(
		what: "lock" | "unlock",
		channelId: string,
		{ hubId }: SpawnedChannel,
		overwrites: readonly Overwrite[],
		by: Invoker,
	): Promise<DiscordRefusal | undefined> {
		try {
			await discord.setOverwrites(
				channelId,
				overwrites,
				`${what}ed by ${by.username} (${by.id})`,
			);
		} catch (err) {
			return discordRefusal("lock", channelId, hubId, err, {
				member_id: by.id,
				change: what,
			});
		}
		failing.lock.delete(hubId);
		if (!channels.has(channelId)) return { refused: "gone" };
		log.info(`spawned_channel_${what}ed`, {
			channel_id: channelId,
			hub_id: hubId,
			member_id: by.id,
			username: by.username,
		});
	}

	// Puts a member on a locked channel's guest list (GLOSSARY.md), which is the
	// member overwrites that let them connect. Runs in an access turn.
	async function addGuest(
		channelId: string,
		{ hubId }: SpawnedChannel,
		memberId: string,
		reason: string,
	): Promise<"added" | "guest" | "gone" | "failed"> {
		const overwrites = overwritesOf(channelId);
		if (!overwrites) {
			log.warn("guest_not_added", {
				channel_id: channelId,
				hub_id: hubId,
				member_id: memberId,
			});
			return "failed";
		}
		if (admits(overwrites, memberId)) return "guest";
		try {
			await discord.admit(channelId, memberId, reason);
		} catch (err) {
			const { refused } = await discordRefusal(
				"guest_add",
				channelId,
				hubId,
				err,
				{ member_id: memberId },
			);
			return refused === "gone" ? "gone" : "failed";
		}
		failing.guest_add.delete(hubId);
		log.info("guest_added", {
			channel_id: channelId,
			hub_id: hubId,
			member_id: memberId,
		});
		return "added";
	}

	// Anyone who gets into a locked channel, however they got in, is a guest.
	const addInside = (
		channelId: string,
		channel: SpawnedChannel,
		memberIds: readonly string[],
		reason: string,
	) =>
		inAccessTurn(channel, async () => {
			for (const memberId of memberIds) {
				if (!channel.lockedBy || !channels.has(channelId)) return;
				if (inChannel(memberId, channelId))
					await addGuest(channelId, channel, memberId, reason);
			}
		});

	const inside = (channelId: string) =>
		[...(inVoice() ?? [])]
			.filter(([, state]) => state.channelId === channelId)
			.map(([id]) => id);

	// The rule of a lock notice's controls, which Server Settings don't reach: a
	// moderator, or whoever locked the channel. An owner who did not lock it has
	// /voice-unlock.
	async function noticeRefusal(
		channelId: string,
		by: Invoker,
	): Promise<LockRefusal | undefined> {
		const channel = channels.get(channelId);
		if (!channel) return { refused: "gone" };
		const moderatorRoleIds = await moderatorRolesOf(channel);
		if (!channel.lockedBy) return { refused: "not_locked" };
		if (channel.lockedBy !== by.id && !holdsOneOf(by.id, moderatorRoleIds))
			return { refused: "not_locker" };
	}

	// The restart sweep (GLOSSARY.md).
	async function sweep() {
		const found = channels.size;
		for (const [channelId, channel] of [...channels]) {
			const guild = discord.guild();
			if (!guild) {
				log.warn("restart_sweep_stopped", { cause: "guild_unavailable" });
				return;
			}
			const gone = !guild.channels.cache.has(channelId);
			if (gone && !channel.arriving) await untrack(channelId);
			else if (occupied(channelId)) endWait(channel);
			else await checkEmpty(channelId);
		}
		await Promise.all(
			[...channels].flatMap(([id, channel]) => [
				settleOwner(id),
				addInside(id, channel, inside(id), "inside when the bot reconnected"),
			]),
		);
		log.info("restart_sweep_finished", { found, tracked: channels.size });
	}

	return {
		// Runs once, before login, so the first join already sees each hub, each
		// number in use and the rank ladder. A failure must stop the bot.
		async load() {
			({ ladder } = await readRankLadder(db));
			for (const hub of await db.select().from(hubsTable))
				hubs.set(hub.channelId, hub);
			for (const { channelId, ...row } of await db
				.select()
				.from(spawnedChannels))
				channels.set(channelId, row);
			log.info("hubs_loaded", { hubs: hubs.size, channels: channels.size });
		},

		// Takes a hub as a panel save stored it. The next join spawns from it, and
		// its live channels keep their names and numbers.
		applyHub(hub: Hub) {
			hubs.set(hub.channelId, hub);
			retime(hub.id);
		},

		// Forgets a removed hub. Its live channels go when they empty, with no
		// delete delay.
		removeHub(hub: Hub) {
			hubs.delete(hub.channelId);
			retime(hub.id);
		},

		// Takes the rank ladder as a panel save stored it, and applies the handover
		// rule to every channel at once. An owner who is no longer a Cav member
		// hands over.
		async applyRankRoles(saved: RankLadder) {
			ladder = saved;
			await Promise.all(channels.keys().map((id) => settleOwner(id, true)));
		},

		// Renames a spawned channel for its owner or a moderator: the one they are
		// in, or the one a suggestion button names, which they need not be in.
		async rename(
			by: Invoker,
			name: string,
			suggestedFor?: string,
		): Promise<{ renamed: string } | RenameRefusal> {
			const { roleIds: everyHub } = await readRoleSet(db, moderatorRoles);
			const at = channelFor(by.id, suggestedFor);
			if ("refused" in at) return at;
			const { channelId, channel } = at;
			const { hubId } = channel;
			// Before the owner, since with renaming off the owner can't help.
			const hub = hubById(hubId);
			if (hub && !hub.renamingAllowed) return { refused: "not_allowed" };
			const refusal = ownerRefusal("rename", channelId, channel, by, [
				...everyHub,
				...(hub?.moderatorRoleIds ?? []),
			]);
			if (refusal) return refusal;

			const before = discord.guild()?.channels.cache.get(channelId)?.name;
			try {
				await discord.rename(
					channelId,
					name,
					`renamed by ${by.username} (${by.id})`,
				);
			} catch (err) {
				return discordRefusal("rename", channelId, hubId, err, {
					member_id: by.id,
				});
			}
			failing.rename.delete(hubId);
			log.info("spawned_channel_renamed", {
				channel_id: channelId,
				hub_id: hubId,
				member_id: by.id,
				username: by.username,
				before,
				after: name,
			});
			return { renamed: name };
		},

		// Locks the channel a member is in, for its owner or a moderator. Whoever is
		// inside then starts the guest list. A notice that can't be posted leaves
		// the lock standing.
		async lock(by: Invoker): Promise<{ noticePosted: boolean } | LockRefusal> {
			const at = channelFor(by.id);
			if ("refused" in at) return at;
			const { channelId, channel } = at;
			return inAccessTurn(channel, async () => {
				const moderatorRoleIds = await moderatorRolesOf(channel);
				// Before the owner, since with locking off the owner can't help.
				if (!hubById(channel.hubId)?.lockingAllowed)
					return { refused: "not_allowed" };
				const refusal = ownerRefusal(
					"lock",
					channelId,
					channel,
					by,
					moderatorRoleIds,
				);
				if (refusal) return refusal;
				if (channel.lockedBy) return { refused: "already_locked" };
				const guild = discord.guild();
				const current = overwritesOf(channelId);
				if (!guild || !current || !channels.has(channelId))
					return { refused: "gone" };
				const refused = await editAccess(
					"lock",
					channelId,
					channel,
					lockOverwrites(
						current,
						guild.id,
						moderatorRoleIds,
						inside(channelId),
					),
					by,
				);
				if (refused) return refused;
				channel.lockedBy = by.id;
				channel.lockNoticeId = await discord
					.postLockNotice(
						channelId,
						`🔒 ${userMention(by.id)} ${lockedChannel}.`,
					)
					.catch((err: unknown) => {
						log.warn("lock_notice_not_sent", { channel_id: channelId, err });
						return null;
					});
				await saveRow(channelId, channel);
				return { noticePosted: channel.lockNoticeId !== null };
			});
		},

		// Copies the hub's permission source back to a locked channel, which drops
		// the guest list. By command it is for the owner or a moderator of the
		// channel they are in. noticeIn is the channel of a pressed lock notice.
		async unlock(
			by: Invoker,
			noticeIn?: string,
		): Promise<LockRefusal | undefined> {
			const at = channelFor(by.id, noticeIn);
			if ("refused" in at) return at;
			const { channelId, channel } = at;
			return inAccessTurn(channel, async () => {
				const refusal = noticeIn
					? await noticeRefusal(channelId, by)
					: ownerRefusal(
							"unlock",
							channelId,
							channel,
							by,
							await moderatorRolesOf(channel),
						);
				if (refusal) return refusal;
				if (!channel.lockedBy) return { refused: "not_locked" };
				if (!channels.has(channelId)) return { refused: "gone" };
				const source = sourceOverwrites(channel.hubId);
				if (!source) {
					log.warn("unlock_refused_no_source", {
						channel_id: channelId,
						hub_id: channel.hubId,
						member_id: by.id,
					});
					return { refused: "no_source" };
				}
				const refused = await editAccess(
					"unlock",
					channelId,
					channel,
					source,
					by,
				);
				if (refused) return refused;
				const { lockNoticeId } = channel;
				channel.lockedBy = null;
				channel.lockNoticeId = null;
				await saveRow(channelId, channel);
				if (lockNoticeId)
					await discord
						.closeLockNotice(
							channelId,
							lockNoticeId,
							`🔓 ${userMention(by.id)} ${unlockedChannel}.`,
						)
						.catch((err: unknown) =>
							log.warn("lock_notice_not_edited", {
								channel_id: channelId,
								message_id: lockNoticeId,
								err,
							}),
						);
			});
		},

		// Whether a member may let someone in, before they get the member picker.
		letInRefusal: noticeRefusal,

		// Puts the members picked on a locked channel's guest list, and pings the
		// new guests in its chat. Nobody gets a channel they could not already see.
		async letIn(
			channelId: string,
			by: Invoker,
			picks: readonly { id: string; bot: boolean }[],
		): Promise<LetIn | LockRefusal> {
			const channel = channels.get(channelId);
			if (!channel) return { refused: "gone" };
			const result: LetIn = { letIn: [], skipped: [], failed: [], told: true };
			const refusal = await inAccessTurn(
				channel,
				async (): Promise<LockRefusal | undefined> => {
					const refused = await noticeRefusal(channelId, by);
					if (refused) return refused;
					for (const { id, bot } of picks) {
						const added = bot
							? "bot"
							: overwritesOf(channelId) && !discord.sees(channelId, id)
								? "cannot_see"
								: await addGuest(
										channelId,
										channel,
										id,
										`let in by ${by.username} (${by.id})`,
									);
						if (added === "gone") return { refused: "gone" };
						if (added === "added") result.letIn.push(id);
						else if (added === "failed") result.failed.push(id);
						else result.skipped.push({ id, why: added });
					}
				},
			);
			if (refusal) return refusal;
			log.info("members_let_in", {
				channel_id: channelId,
				hub_id: channel.hubId,
				member_id: by.id,
				let_in: result.letIn.join(","),
				skipped: result.skipped.length,
				failed: result.failed.join(","),
			});
			if (result.letIn.length)
				await discord
					.tell(
						channelId,
						result.letIn,
						`🚪 ${userMention(by.id)} let in ${mentions(result.letIn)}. You can join now.`,
					)
					.catch((err: unknown) => {
						result.told = false;
						log.warn("let_in_not_told", { channel_id: channelId, err });
					});
			return result;
		},

		// How many live channels a hub has, and its last spawn failure since a
		// spawn from it succeeded or the bot started.
		status: (hubId: number) => ({
			spawned: channels
				.values()
				.filter((channel) => channel.hubId === hubId)
				.toArray().length,
			failure: lastFailure.get(hubId),
		}),

		// The voice events between two gateway sessions are lost, so each new
		// session sweeps.
		guildAvailable() {
			unseenJoins = new Set(
				[...(inVoice() ?? [])].flatMap(([memberId, { channelId }]) =>
					channelId && hubs.has(channelId) ? [memberId] : [],
				),
			);
			// A member no longer in a hub has moved, and the event was lost.
			for (const channel of channels.values())
				if (channel.arriving && !unseenJoins.has(channel.arriving))
					channel.arriving = undefined;
			return sweep();
		},

		async voiceChanged(
			memberId: string,
			from: string | null,
			to: string | null,
		) {
			if (discord.isRecorder(memberId)) return;
			const unseen = unseenJoins.delete(memberId);
			// discord.js forgets the voice state of a member who leaves the server.
			// Their voice event can come after that, and then names no channel.
			if (!from && !to) {
				for (const [channelId, channel] of [...channels]) {
					if (channel.arriving === memberId) channel.arriving = undefined;
					await checkEmpty(channelId);
				}
				await Promise.all(channels.keys().map((id) => settleOwner(id)));
			}
			// Mute, deafen and stream changes move nobody.
			if (from === to && !unseen) return;

			const joined = to ? channels.get(to) : undefined;
			if (joined?.arriving === memberId) joined.arriving = undefined;
			if (joined?.wait) {
				endWait(joined);
				log.info("delete_delay_cancelled", {
					channel_id: to,
					hub_id: joined.hubId,
					member_id: memberId,
				});
			}
			// The first Cav member to join owns the channel, so this is decided
			// before any wait.
			const joinSettled = to && settleOwner(to);
			// A guest add has no limit on its wait for a rate limit, so nothing below
			// waits for it.
			const guestAdded =
				to &&
				joined &&
				addInside(to, joined, [memberId], "joined while locked");
			// Before the spawn, so a member who leaves an empty channel for its hub
			// gets the same number again.
			if (from && from !== to) await checkEmpty(from);

			const hub = to && !joined ? hubs.get(to) : undefined;
			// Together, so a spawn never waits for a notice.
			await Promise.all([
				joinSettled,
				guestAdded,
				from && settleOwner(from),
				hub && inChannel(memberId, hub.channelId) && spawn(hub, memberId),
			]);
		},

		// A channel someone deleted by hand. discord.js also emits the event for
		// the bot's own delete.
		async channelDeleted(channelId: string) {
			const channel = channels.get(channelId);
			if (!channel) return;
			if (!channel.deleting)
				log.info("spawned_channel_deleted_by_hand", { channel_id: channelId });
			await untrack(channelId);
		},
	};
}

export type TempVoice = ReturnType<typeof createTempVoice>;
