import {
	Collection,
	GatewayRateLimitError,
	type Guild,
	type GuildMember,
	type GuildMembersChunk,
	Status,
} from "discord.js";
import { env } from "./env.ts";
import { log } from "./log.ts";

// The member list (GLOSSARY.md): discord.js's member cache, plus whether it
// holds every member. On each guildAvailable discord.js empties the cache to
// the members GUILD_CREATE names, so the bot asks for the whole list again.
// A resumed session fires no guildAvailable and keeps it.

// After this long with no part of the list, the bot asks again. Discord takes
// one full-list request per guild every 30 s, so asking sooner is refused.
const stallLimit = 30_000;

// A list still partial this long after its guild arrived reaches Sentry.
const lateAfter = 5 * 60_000;

const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

type Progress = { partsReceived: number; partsExpected: number };

// connected is false while the gateway connection is down. A complete list
// then holds the members as they were when it dropped.
export type MemberList = { connected: boolean } & (
	| { status: "no_guild" }
	| ({ status: "arriving" } & Progress)
	| ({ status: "refused"; retryAt: Date } & Progress)
	| ({ status: "late"; retryAt?: Date } & Progress)
	| { status: "complete"; members: Collection<string, GuildMember> }
);

export function createMemberList(guildId: string) {
	let guild: Guild | undefined;
	let episode = 0;
	let requests = 0;
	let nonce = "";
	let seen = new Set<number>();
	let expected = 0;
	let complete = false;
	let late = false;
	let retryAt: Date | undefined;
	let lateTimer: NodeJS.Timeout | undefined;

	// A newer guildAvailable, or an outage, ends an episode's requests.
	const current = (mine: number) =>
		mine === episode && guild?.available === true;

	async function request(target: Guild, mine: number) {
		let reason = "guild_available";
		while (current(mine)) {
			nonce = `members-${++requests}`;
			seen = new Set();
			expected = 0;
			retryAt = undefined;
			const sentAt = Date.now();
			log.info("member_list_requested", { guild_id: guildId, nonce, reason });
			try {
				await target.members.fetch({ nonce, time: stallLimit });
			} catch (err) {
				if (!current(mine)) return;
				if (err instanceof GatewayRateLimitError) {
					const wait = err.data.retry_after * 1000;
					retryAt = new Date(Date.now() + wait);
					log.warn("member_list_refused", {
						guild_id: guildId,
						nonce,
						retry_after_ms: wait,
					});
					await sleep(wait);
					reason = "refused";
					continue;
				}
				// discord.js restarts its timer at each part, so a timeout is a stall.
				// Any failure sooner waits the rest, so the bot cannot spin.
				log.warn("member_list_stalled", { guild_id: guildId, nonce, err });
				const rest = sentAt + stallLimit - Date.now();
				if (rest > 0) await sleep(rest);
				reason = "stalled";
				continue;
			}
			if (!current(mine)) return;
			complete = true;
			clearTimeout(lateTimer);
			log.info("member_list_complete", {
				guild_id: guildId,
				nonce,
				chunks: expected,
				members: target.members.cache.size,
				duration_ms: Date.now() - sentAt,
			});
			return;
		}
	}

	return {
		// Starts a new episode and asks for the whole list until it arrives.
		guildAvailable(target: Guild) {
			if (target.id !== guildId) return;
			const mine = ++episode;
			guild = target;
			complete = false;
			late = false;
			clearTimeout(lateTimer);
			lateTimer = setTimeout(() => {
				if (!current(mine) || complete) return;
				late = true;
				log.error("member_list_late", {
					guild_id: guildId,
					late_after_ms: lateAfter,
					parts_received: seen.size,
					parts_expected: expected,
				});
			}, lateAfter);
			return request(target, mine);
		},

		// Counts the parts that answer the request in flight, each index once.
		chunkArrived(target: Guild, chunk: GuildMembersChunk) {
			if (target.id !== guildId || complete || chunk.nonce !== nonce) return;
			seen.add(chunk.index);
			expected = chunk.count;
		},

		// The members only once every part has arrived, so no reader sees a
		// partial list. A copy, since a new session clears the cache under a
		// reader that awaits.
		read(): MemberList {
			const connected = guild?.shard.status === Status.Ready;
			if (!guild?.available) return { status: "no_guild", connected };
			if (complete)
				return {
					status: "complete",
					connected,
					members: new Collection(guild.members.cache),
				};
			const progress = { partsReceived: seen.size, partsExpected: expected };
			if (late) return { status: "late", connected, retryAt, ...progress };
			if (retryAt)
				return { status: "refused", connected, retryAt, ...progress };
			return { status: "arriving", connected, ...progress };
		},
	};
}

export const memberList = createMemberList(env.guildId);
