import { ChannelType, MessageType } from "discord.js";
import { dayMs, utcDay } from "../time.ts";

// What counts as Discord activity (GLOSSARY.md, Discord metrics), read from
// the guild's cache and gateway packets. Bots, webhooks, system messages, the
// AFK channel and self-deafened time don't count.

// The part of a discord.js Guild the metrics read.
export type MetricsGuild = {
	afkChannelId: string | null;
	channels: {
		cache: ReadonlyMap<
			string,
			{
				id: string;
				name: string;
				type: ChannelType;
				parentId: string | null;
				// A thread has none.
				rawPosition?: number;
			}
		>;
	};
	roles: { cache: ReadonlyMap<string, { id: string; name: string }> };
	members: {
		cache: ReadonlyMap<
			string,
			{
				user: { bot: boolean };
				roles: { cache: ReadonlyMap<string, unknown> };
			}
		>;
	};
	voiceStates: {
		cache: ReadonlyMap<
			string,
			{ id: string; channelId: string | null; selfDeaf: boolean | null }
		>;
	};
};

// The part of a message the metrics read, the same from the gateway and from
// the message history.
export type MetricsMessage = {
	id: string;
	type: MessageType;
	author: { id: string; bot?: boolean };
	webhook_id?: string;
	timestamp: string;
	mentions: { id: string }[];
	referenced_message?: { author: { id: string } } | null;
};

// A section (GLOSSARY.md). One with no roles counts voice by its channels.
export type Section = { categoryId: string; name: string; roleIds: string[] };

// A member counted in voice.
export type Presence = {
	userId: string;
	channelId: string;
	categoryId: string;
	roleIds: string[];
};

export const weekMs = 7 * dayMs;
// How far before the start of collection the backfill reads messages.
export const backfillSpan = 12 * weekMs;
// How long the rows are kept. The weekly totals stay forever.
export const retentionMs = 180 * dayMs;

// Monday 00:00 UTC of the week. Day 0, 1970-01-01, was a Thursday.
export function weekStart(at: Date | number) {
	const day = utcDay(at);
	return new Date((day - ((day + 3) % 7)) * dayMs);
}

// A company role's name, such as A/1-7. Platoon and HQ roles, such as
// 1/A/1-7 and A/1-7 HQ, don't match.
const companyName = /^[A-Z]+\/[A-Z0-9]+-7$/;

// A department's roles are named "<code> - ...", and its category holds the
// name. A new department category needs a row here.
const departments = [
	{ code: "S1", name: "S1 Department" },
	{ code: "S3", name: "S3 Department" },
	{ code: "S5", name: "S5 Department" },
	{ code: "S6", name: "S6 Department" },
	{ code: "S7", name: "S7 Department" },
	{ code: "RRD", name: "Recruiting Department" },
	{ code: "RTC", name: "Recruit Training Command" },
];

// In Discord's category order.
export function sections({ channels, roles }: MetricsGuild): Section[] {
	const all = [...channels.cache.values()];
	const filled = new Set(all.map((channel) => channel.parentId));
	return all
		.filter(
			({ id, type }) => type === ChannelType.GuildCategory && filled.has(id),
		)
		.sort(
			(a, b) =>
				(a.rawPosition ?? 0) - (b.rawPosition ?? 0) ||
				a.id.localeCompare(b.id, "en", { numeric: true }),
		)
		.map(({ id, name }) => {
			const title = name.replaceAll("▬", "").trim();
			const department = departments.find((d) => title.includes(d.name));
			const counts = (role: string) =>
				companyName.test(title)
					? role === title
					: department !== undefined &&
						role.startsWith(`${department.code} - `);
			return {
				categoryId: id,
				name: title,
				roleIds: [...roles.cache.values()]
					.filter((role) => counts(role.name))
					.map((role) => role.id),
			};
		});
}

// The category a channel's activity counts for, empty for none. A thread
// counts for its parent channel's. Undefined when the cache lacks the channel.
export function categoryOf({ channels }: MetricsGuild, channelId: string) {
	const channel = channels.cache.get(channelId);
	if (!channel) return undefined;
	const parent = channels.cache.get(channel.parentId ?? "");
	if (!parent) return "";
	return parent.type === ChannelType.GuildCategory
		? parent.id
		: (parent.parentId ?? "");
}

// The row a message counts as, or undefined when it doesn't count.
export function messageRow(message: MetricsMessage, categoryId: string) {
	const { author, type } = message;
	if (author.bot || message.webhook_id) return undefined;
	if (type !== MessageType.Default && type !== MessageType.Reply)
		return undefined;
	const addressed = new Set(message.mentions.map((user) => user.id));
	if (message.referenced_message)
		addressed.add(message.referenced_message.author.id);
	addressed.delete(author.id);
	return {
		messageId: message.id,
		userId: author.id,
		categoryId,
		sentAt: new Date(message.timestamp),
		addressedIds: [...addressed],
	};
}

// Turns voice states into presences, undefined for a member who doesn't count.
export function presences(guild: MetricsGuild) {
	const sectionRoles = new Set(sections(guild).flatMap((s) => s.roleIds));
	return (state: {
		userId: string;
		channelId: string | null;
		selfDeaf: boolean | null;
		roleIds: readonly string[];
	}): Presence | undefined => {
		const { userId, channelId } = state;
		if (!channelId || channelId === guild.afkChannelId || state.selfDeaf)
			return undefined;
		return {
			userId,
			channelId,
			categoryId: categoryOf(guild, channelId) ?? "",
			roleIds: state.roleIds.filter((id) => sectionRoles.has(id)),
		};
	};
}

// Everyone counted in voice now.
export function inVoice(guild: MetricsGuild) {
	const presence = presences(guild);
	return [...guild.voiceStates.cache.values()].flatMap((state) => {
		const member = guild.members.cache.get(state.id);
		if (member?.user.bot) return [];
		const counted = presence({
			userId: state.id,
			channelId: state.channelId,
			selfDeaf: state.selfDeaf,
			roleIds: [...(member?.roles.cache.keys() ?? [])],
		});
		return counted ? [counted] : [];
	});
}
