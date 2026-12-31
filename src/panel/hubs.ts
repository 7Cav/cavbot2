import { type } from "arktype";
import { and, desc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { Database } from "../db/index.ts";
import { changeLog, hubs as hubsTable } from "../db/schema.ts";
import { log } from "../log.ts";
import { moderatorRoles, saveRoleSet } from "../roleSet.ts";
import {
	failureWords,
	type HubGuild,
	type Hubs,
	hubLimits,
	isBroken,
} from "../tempVoice/hubs.ts";
import { editor } from "./auth.ts";
import { json } from "./body.ts";
import {
	eligibleOf,
	pickerRoles,
	type Role,
	roleNames,
	roleSetView,
} from "./roles.ts";
import type { PanelEnv } from "./server.ts";

// The Hubs page's API (GLOSSARY.md, Hub), mounted at /api/hubs.

// Trimmed, and counted in characters as Discord counts them, not UTF-16 units.
const text = (max: number) =>
	type("string.trim").to(
		type("string > 0").narrow((value) => [...value].length <= max),
	);
const id = "0 < number.integer <= 2147483647";
const version = "number.integer > 0";

const CreateBody = type({
	categoryId: "string",
	channelName: text(hubLimits.channelName),
	baseString: text(hubLimits.baseString),
});
const RegisterBody = type({
	channelId: "string",
	baseString: text(hubLimits.baseString),
});
const UpdateBody = type({
	id,
	version,
	"rename?": text(hubLimits.channelName),
	settings: {
		// These go to the store as they are, so nothing else gets through.
		"+": "delete",
		baseString: text(hubLimits.baseString),
		permissionSource: "'category' | 'hub_channel'",
		moderatorRoleIds: "string[]",
		userLimit: type("number.integer >= 0").atMost(hubLimits.userLimit),
		bitrate: type("number.integer").atLeast(hubLimits.bitrateMin),
		deleteDelayMinutes: type("number.integer >= 0").atMost(
			hubLimits.deleteDelayMinutes,
		),
		enabled: "boolean",
		renamingAllowed: "boolean",
		lockingAllowed: "boolean",
	},
});
const RemoveBody = type({ id, version });
const ModeratorsBody = type({
	version: "number.integer >= 0",
	roleIds: "string[]",
});

// A change log's fields in the form's order. Postgres keeps a jsonb object's
// keys in its own order.
const fields = [
	"channel_name",
	"hub_channel",
	"base_string",
	"permission_source",
	"moderator_roles",
	"user_limit",
	"bitrate",
	"delete_delay_minutes",
	"enabled",
	"renaming_allowed",
	"locking_allowed",
] as const;
export type Field = (typeof fields)[number];

// A field's value as the change log shows it, or null for none.
function valueText(
	field: Field,
	value: unknown,
	names: { role: (id: string) => string; channel: (id: string) => string },
) {
	if (value === null || value === undefined) return null;
	if (Array.isArray(value))
		return value.map((id) => names.role(String(id))).join(", ") || null;
	if (typeof value === "boolean") return value ? "on" : "off";
	if (field === "bitrate") return `${Number(value) / 1000} kbps`;
	if (field === "delete_delay_minutes") return `${value} min`;
	if (field === "hub_channel") return names.channel(String(value));
	if (field === "permission_source")
		return value === "hub_channel" ? "hub channel" : "category";
	return String(value);
}

const changesShown = 10;
const removedShown = 10;

// The newest entries of each hub, newest first.
async function changesOf(db: Database, hubIds: number[]) {
	const ranked = db
		.select({
			id: changeLog.id,
			place:
				sql<number>`row_number() over (partition by ${changeLog.hubId} order by ${changeLog.id} desc)`.as(
					"place",
				),
		})
		.from(changeLog)
		.where(inArray(changeLog.hubId, hubIds))
		.as("ranked");
	const rows = await db
		.select({ entry: changeLog })
		.from(changeLog)
		.innerJoin(ranked, eq(ranked.id, changeLog.id))
		.where(lte(ranked.place, changesShown))
		.orderBy(desc(changeLog.id));
	return Map.groupBy(
		rows.map((r) => r.entry),
		(entry) => entry.hubId,
	);
}

async function hubsView(
	db: Database,
	hubs: Hubs,
	guild: HubGuild,
	roles: Role[],
) {
	const nameOf = roleNames(roles);
	const [stored, moderators, removals] = await Promise.all([
		db.select().from(hubsTable),
		roleSetView(db, moderatorRoles, nameOf),
		db
			.select()
			.from(changeLog)
			.where(
				and(eq(changeLog.action, "remove_hub"), isNotNull(changeLog.hubId)),
			)
			.orderBy(desc(changeLog.id))
			.limit(removedShown),
	]);
	const entries = await changesOf(db, [
		...stored.map((h) => h.id),
		...removals.flatMap((r) => r.hubId ?? []),
	]);
	const channelName = (id: string | null | undefined) =>
		id ? (guild.channels.get(id)?.name ?? null) : null;
	const names = {
		role: nameOf,
		channel: (id: string) => channelName(id) ?? id,
	};
	const changesFor = (hubId: number) =>
		(entries.get(hubId) ?? []).map((c) => ({
			id: c.id,
			by: c.forumUsername,
			at: c.at.toISOString(),
			action: c.action,
			fields: fields.flatMap((field) => {
				const change = c.diff[field];
				if (!change) return [];
				return [
					{
						field,
						before: valueText(field, change.before, names),
						after: valueText(field, change.after, names),
					},
				];
			}),
		}));
	const taken = new Set(stored.map((h) => h.channelId));
	const channels = [...guild.channels].map(([id, c]) => ({ id, ...c }));
	const byName = (a: { name: string }, b: { name: string }) =>
		a.name.localeCompare(b.name);

	return {
		connected: guild.connected,
		limits: { ...hubLimits, bitrateMax: guild.maxBitrate },
		...pickerRoles(roles, [
			...moderators.roleIds,
			...stored.flatMap((h) => h.moderatorRoleIds),
		]),
		moderators,
		categories: channels
			.filter((c) => c.type === "category")
			.toSorted(byName)
			.map(({ id, name }) => ({ id, name })),
		// The voice channels a register can take.
		voiceChannels: channels
			.filter((c) => c.type === "voice" && !taken.has(c.id))
			.map(({ id, name, parentId }) => ({
				id,
				name,
				category: channelName(parentId),
			}))
			.toSorted(
				(a, b) =>
					(a.category ?? "").localeCompare(b.category ?? "") || byName(a, b),
			),
		hubs: stored
			.toSorted(
				(a, b) =>
					a.baseString.localeCompare(b.baseString, undefined, {
						sensitivity: "base",
					}) || a.id - b.id,
			)
			.map(({ channelId, ...hub }) => {
				const { spawned, failure } = hubs.status(hub.id);
				return {
					...hub,
					channelName: channelName(channelId),
					category: channelName(guild.channels.get(channelId)?.parentId),
					broken: isBroken(guild, { channelId }),
					spawned,
					failure: failure
						? {
								cause: failureWords[failure.cause],
								at: failure.at.toISOString(),
							}
						: null,
					changes: changesFor(hub.id),
				};
			}),
		removed: removals.flatMap((r) => {
			if (r.hubId === null) return [];
			const channelId = String(r.diff.hub_channel?.before ?? "");
			return [
				{
					id: r.hubId,
					baseString: String(r.diff.base_string?.before ?? ""),
					channelId,
					channelName: channelName(channelId),
					by: r.forumUsername,
					at: r.at.toISOString(),
					changes: changesFor(r.hubId),
				},
			];
		}),
	};
}

// The status of a save's answer, which says what it did or why it refused.
function statusOf(result: object) {
	if (!("refused" in result)) return 200;
	switch (result.refused) {
		case "stale":
		case "gone":
			return 409;
		case "no-guild":
			return 503;
		default:
			return 422;
	}
}

export function hubsApi(
	deps: { db: Database; hubs: Hubs; roles: () => Role[] | undefined },
	withSession: MiddlewareHandler<PanelEnv>,
	adminOnly: MiddlewareHandler<PanelEnv>,
) {
	const { db, hubs } = deps;

	function logged<Result extends object>(
		c: Context<PanelEnv>,
		form: string,
		result: Result,
		hubId?: number,
	) {
		const { username, user_id } = c.var.session.user;
		const who = {
			form,
			...(hubId !== undefined && { hub_id: hubId }),
			username,
			forum_user_id: user_id,
		};
		if ("refused" in result)
			log.info("panel_save_refused", { ...who, refusal: result.refused });
		else log.info("panel_hubs_saved", who);
		return result;
	}

	return new Hono<PanelEnv>()
		.use(withSession, adminOnly)
		.get("/", async (c) => {
			const guild = hubs.guild();
			const roles = deps.roles();
			if (!guild || !roles) return c.json({}, 503);
			return c.json(await hubsView(db, hubs, guild, roles), 200);
		})
		.post("/create", json(CreateBody), async (c) => {
			const by = editor(c.var.session);
			const result = await hubs.create(c.req.valid("json"), by);
			const hubId = "saved" in result ? result.saved : undefined;
			return c.json(logged(c, "create-hub", result, hubId), statusOf(result));
		})
		.post("/register", json(RegisterBody), async (c) => {
			const by = editor(c.var.session);
			const result = await hubs.register(c.req.valid("json"), by);
			const hubId = "saved" in result ? result.saved : undefined;
			return c.json(logged(c, "register-hub", result, hubId), statusOf(result));
		})
		.post("/update", json(UpdateBody), async (c) => {
			const roles = deps.roles();
			if (!roles) return c.json({}, 503);
			const posted = c.req.valid("json");
			const by = editor(c.var.session);
			const result = await hubs.update(posted, eligibleOf(roles), by);
			return c.json(
				logged(c, "update-hub", result, posted.id),
				statusOf(result),
			);
		})
		.post("/remove", json(RemoveBody), async (c) => {
			const posted = c.req.valid("json");
			const result = await hubs.remove(posted, editor(c.var.session));
			return c.json(
				logged(c, "remove-hub", result, posted.id),
				statusOf(result),
			);
		})
		.post("/moderators", json(ModeratorsBody), async (c) => {
			const roles = deps.roles();
			if (!roles) return c.json({}, 503);
			const result = await saveRoleSet(
				db,
				moderatorRoles,
				c.req.valid("json"),
				eligibleOf(roles),
				editor(c.var.session),
			);
			return c.json(logged(c, "moderators", result), statusOf(result));
		});
}
