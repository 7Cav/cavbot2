import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { RateLimitError } from "discord.js";
import { asc, sql } from "drizzle-orm";
import { changeLog, hubs as hubsTable, spawnedChannels } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { log } from "../log.ts";
import { createHubs, type HubChannel, type HubSettings } from "./hubs.ts";
import type { Hub } from "./runtime.ts";

const by = { forumUserId: 42, forumUsername: "Example.R" };
const eligible = new Set(["1", "2"]);

const defaults: HubSettings = {
	baseString: "Arma Voice",
	permissionSource: "category",
	moderatorRoleIds: [],
	userLimit: 0,
	bitrate: 64000,
	deleteDelayMinutes: 0,
	enabled: true,
	renamingAllowed: true,
	lockingAllowed: false,
};

// The saves over a guild with one category, two voice channels in it and one
// outside, and a runtime that records what it is told.
async function scene(t: TestContext) {
	for (const level of ["info", "warn", "error"] as const)
		t.mock.method(log, level, () => {});
	const db = await testDatabase();
	const channels = new Map<string, HubChannel>([
		["cat", { name: "Arma", type: "category", parentId: null }],
		["vc1", { name: "Join Arma", type: "voice", parentId: "cat" }],
		["vc2", { name: "Join DCS", type: "voice", parentId: "cat" }],
		["loose", { name: "Lobby", type: "voice", parentId: null }],
	]);
	const calls: string[] = [];
	const live = new Map<string, Hub>();
	const s = {
		db,
		channels,
		calls,
		live,
		fail: undefined as Error | undefined,
		hubs: createHubs(
			db,
			{
				guild: () => ({ connected: true, maxBitrate: 128000, channels }),
				async create({ name, parentId, reason }) {
					if (s.fail) throw s.fail;
					assert.match(reason, /Example\.R/);
					calls.push(`create ${name}`);
					channels.set("new", { name, type: "voice", parentId });
					return "new";
				},
				async rename(channelId, name, reason) {
					if (s.fail) throw s.fail;
					assert.match(reason, /Example\.R/);
					calls.push(`rename ${channelId} ${name}`);
				},
				async delete(channelId) {
					calls.push(`delete ${channelId}`);
					channels.delete(channelId);
				},
			},
			{
				applyHub: (hub) => void live.set(hub.channelId, hub),
				removeHub: (hub) => void live.delete(hub.channelId),
				status: () => ({ spawned: 0, failure: undefined }),
			},
		),
		rows: () => db.select().from(hubsTable),
		entries: () => db.select().from(changeLog).orderBy(asc(changeLog.id)),
		// Registers vc1 at version 1.
		async registered() {
			const result = await s.hubs.register(
				{ channelId: "vc1", baseString: defaults.baseString },
				by,
			);
			assert.ok("saved" in result);
			return result.saved;
		},
		update: (
			id: number,
			version: number,
			settings: Partial<HubSettings>,
			rename?: string,
		) =>
			s.hubs.update(
				{ id, version, rename, settings: { ...defaults, ...settings } },
				eligible,
				by,
			),
	};
	return s;
}

describe("a new hub", () => {
	it("is a voice channel made in the category, with the default settings", async (t) => {
		const s = await scene(t);
		const result = await s.hubs.create(
			{ categoryId: "cat", channelName: "Join Arma", baseString: "Arma Voice" },
			by,
		);
		const [row] = await s.rows();
		assert.deepEqual(result, { saved: row?.id });
		assert.deepEqual(row, {
			...defaults,
			id: row?.id,
			version: 1,
			channelId: "new",
		});
		assert.deepEqual(s.live.get("new"), row);
		const [entry] = await s.entries();
		assert.equal(entry?.hubId, row?.id);
		assert.equal(entry?.forumUsername, by.forumUsername);
		assert.deepEqual(entry?.diff, {
			channel_name: { before: null, after: "Join Arma" },
			hub_channel: { before: null, after: "new" },
			base_string: { before: null, after: "Arma Voice" },
			permission_source: { before: null, after: "category" },
			moderator_roles: { before: null, after: [] },
			user_limit: { before: null, after: 0 },
			bitrate: { before: null, after: 64000 },
			delete_delay_minutes: { before: null, after: 0 },
			enabled: { before: null, after: true },
			renaming_allowed: { before: null, after: true },
			locking_allowed: { before: null, after: false },
		});
	});

	it("takes its channel back when it can't be stored", async (t) => {
		const s = await scene(t);
		await s.db.execute(sql`drop table bot.change_log`);
		await assert.rejects(
			s.hubs.create(
				{ categoryId: "cat", channelName: "Join Arma", baseString: "Arma" },
				by,
			),
		);
		assert.deepEqual(s.calls, ["create Join Arma", "delete new"]);
		assert.deepEqual(await s.rows(), []);
		assert.equal(s.live.size, 0);
	});

	it("is refused on a channel or a category it can't use, and writes nothing", async (t) => {
		const s = await scene(t);
		const create = (categoryId: string) =>
			s.hubs.create({ categoryId, channelName: "Join", baseString: "A" }, by);
		const register = (channelId: string) =>
			s.hubs.register({ channelId, baseString: "A" }, by);
		assert.deepEqual(await create("vc1"), { refused: "category-gone" });
		assert.deepEqual(await register("gone"), { refused: "channel-gone" });
		assert.deepEqual(await register("cat"), { refused: "channel-gone" });
		assert.deepEqual(await register("loose"), { refused: "no-category" });
		s.fail = new Error("no answer");
		assert.partialDeepStrictEqual(await create("cat"), { refused: "discord" });
		assert.deepEqual(await s.rows(), []);

		await s.registered();
		assert.deepEqual(await register("vc1"), { refused: "already-hub" });
		assert.equal((await s.entries()).length, 1);
	});
});

describe("a hub's save", () => {
	it("stores the settings, logs the changed fields and reaches the runtime", async (t) => {
		const s = await scene(t);
		const id = await s.registered();
		const settings = {
			permissionSource: "hub_channel",
			moderatorRoleIds: ["2", "1", "2"],
			deleteDelayMinutes: 5,
		} as const;
		assert.deepEqual(
			await s.update(id, 1, { ...settings, moderatorRoleIds: ["2", "1", "2"] }),
			{ saved: 2 },
		);
		const [row] = await s.rows();
		assert.deepEqual(row, {
			...defaults,
			...settings,
			moderatorRoleIds: ["1", "2"],
			id,
			version: 2,
			channelId: "vc1",
		});
		assert.deepEqual(s.live.get("vc1"), row);
		assert.deepEqual((await s.entries())[1]?.diff, {
			permission_source: { before: "category", after: "hub_channel" },
			moderator_roles: { before: [], after: ["1", "2"] },
			delete_delay_minutes: { before: 0, after: 5 },
		});
		assert.deepEqual(s.calls, []);
	});

	it("is refused when stale, unchanged, or over what the guild allows, and writes nothing", async (t) => {
		const s = await scene(t);
		const id = await s.registered();
		const refusal = async (
			...args: Parameters<typeof s.update>
		): Promise<unknown> => {
			const result = await s.update(...args);
			return "refused" in result ? result.refused : result;
		};
		assert.equal(await refusal(id, 2, { enabled: false }, "New"), "stale");
		assert.equal(await refusal(id + 1, 1, { enabled: false }), "gone");
		assert.equal(await refusal(id, 1, {}), "unchanged");
		// The channel has that name already.
		assert.equal(await refusal(id, 1, {}, "Join Arma"), "unchanged");
		assert.equal(await refusal(id, 1, { bitrate: 128001 }), "bitrate");
		assert.equal(
			await refusal(id, 1, { moderatorRoleIds: ["9"] }),
			"ineligible",
		);
		s.channels.set("vc1", { name: "Join", type: "voice", parentId: null });
		assert.equal(await refusal(id, 1, { enabled: false }, "New"), "broken");
		assert.deepEqual(s.calls, []);
		assert.equal((await s.entries()).length, 1);
		assert.equal((await s.rows())[0]?.version, 1);
	});

	it("renames the hub channel, and saves nothing when Discord refuses", async (t) => {
		const s = await scene(t);
		const id = await s.registered();
		s.fail = new RateLimitError({
			global: false,
			hash: "",
			limit: 1,
			majorParameter: "1",
			method: "PATCH",
			retryAfter: 61_000,
			route: "/channels/:id",
			scope: "shared",
			sublimitTimeout: 61_000,
			timeToReset: 61_000,
			url: "",
		});
		const refused = await s.update(id, 1, { enabled: false }, "Arma");
		assert.ok("why" in refused);
		assert.match(refused.why, /2 minutes/);
		assert.equal((await s.rows())[0]?.enabled, true);

		s.fail = undefined;
		assert.deepEqual(await s.update(id, 1, {}, "Arma"), { saved: 2 });
		assert.deepEqual(s.calls, ["rename vc1 Arma"]);
		assert.deepEqual((await s.entries())[1]?.diff, {
			channel_name: { before: "Join Arma", after: "Arma" },
		});
	});
});

it("the runtime forgets a hub removed while its save was still landing", async (t) => {
	const s = await scene(t);
	const id = await s.registered();
	const held = Promise.withResolvers<void>();
	const { transaction } = s.db;
	// The update has committed, and its answer is late.
	t.mock.method(
		s.db,
		"transaction",
		async (...args: Parameters<typeof transaction>) => {
			const result = await transaction.apply(s.db, args);
			await held.promise;
			return result;
		},
		{ times: 1 },
	);
	const updating = s.update(id, 1, { enabled: false });
	const removing = s.hubs.remove({ id, version: 2 }, by);
	await setTimeout(50);
	held.resolve();
	assert.deepEqual(await updating, { saved: 2 });
	assert.deepEqual(await removing, { removed: id });
	assert.equal(s.live.size, 0);
});

it("a removal keeps the hub's channel and change log, and its spawned channels", async (t) => {
	const s = await scene(t);
	const id = await s.registered();
	await s.db
		.insert(spawnedChannels)
		.values({ channelId: "spawned", hubId: id, number: 1 });
	assert.deepEqual(await s.hubs.remove({ id, version: 2 }, by), {
		refused: "stale",
	});
	assert.equal((await s.rows()).length, 1);

	assert.deepEqual(await s.hubs.remove({ id, version: 1 }, by), {
		removed: id,
	});
	assert.deepEqual(await s.rows(), []);
	assert.equal(s.live.size, 0);
	assert.deepEqual(s.calls, []);
	const entries = await s.entries();
	assert.deepEqual(
		entries.map((e) => [e.hubId, e.action]),
		[
			[id, "register_hub"],
			[id, "remove_hub"],
		],
	);
	assert.deepEqual(entries[1]?.diff.base_string, {
		before: "Arma Voice",
		after: null,
	});
	assert.equal((await s.db.select().from(spawnedChannels)).length, 1);
	assert.deepEqual(await s.hubs.remove({ id, version: 1 }, by), {
		refused: "gone",
	});
});
