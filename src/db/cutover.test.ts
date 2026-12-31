import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
	latestReport,
	outcomeOf,
	readFoxholeGroup,
	readRecords,
	recentLog,
} from "../foxhole/store.ts";
import { readJoinersGroups } from "../joinersGroups.ts";
import { startMetrics } from "../metrics/store.ts";
import { rankRoleChanges, readRankLadder } from "../rankLadder.ts";
import {
	aoRoles,
	immuneRoles,
	readRoleSet,
	recordingRoles,
} from "../roleSet.ts";
import {
	changeLog,
	hubs,
	spawnedChannels,
	warnings,
	wingedAviators,
} from "./schema.ts";
import { testDatabase } from "./testing.ts";

const goBot = join(import.meta.dirname, "../../deprecated");
const migrations = join(goBot, "store/migrations");

// A database that both bots' migrations made, holding the Go rows given.
async function goDatabase(rows: string) {
	const db = await testDatabase();
	for (const file of (await readdir(migrations)).sort()) {
		const migration = await readFile(join(migrations, file), "utf8");
		const [up = ""] = migration.split("-- +goose Down");
		await db.$client.exec(up);
	}
	await db.$client.exec(rows);
	return db;
}

const copy = async (db: Awaited<ReturnType<typeof goDatabase>>) =>
	db.$client.exec(await readFile(join(goBot, "cutover.sql"), "utf8"));

async function cutOver(rows: string) {
	const db = await goDatabase(rows);
	await copy(db);
	return db;
}

describe("the copy of the Go bot's data", () => {
	it("keeps each warning's ID, and gives a new one no deleted warning's", async () => {
		const db = await cutOver(`
			insert into warnings (guild_id, member_id, moderator_id, channel_id, message_id, reason, created_at) values
				('g', 'gone', 'mod', 'c', 'm1', 'removed', now()),
				('g', 'member', 'mod', 'c', 'm2', 'spam', '2026-11-25T10:00:00Z'),
				('g', 'member', 'mod', 'c', '', 'no notice', now()),
				('g', 'gone', 'mod', 'c', 'm4', 'removed', now());
			delete from warnings where member_id = 'gone';`);
		const [kept, unposted] = await db
			.select()
			.from(warnings)
			.orderBy(warnings.id);
		assert.deepEqual(kept, {
			id: 2,
			memberId: "member",
			moderatorId: "mod",
			channelId: "c",
			messageId: "m2",
			reason: "spam",
			createdAt: new Date("2026-11-25T10:00:00Z"),
		});
		assert.equal(unposted?.messageId, null);

		const [added] = await db
			.insert(warnings)
			.values({
				memberId: "m",
				moderatorId: "mod",
				channelId: "c",
				reason: "r",
			})
			.returning();
		assert.equal(added?.id, 5);
	});

	it("copies the role sets, the forum groups and their change logs", async () => {
		const db = await cutOver(`
			insert into warning_immune_roles values ('g', '["a", "b"]', 4);
			insert into ao_roles values ('g', '["arma", "squad"]', 3);
			insert into recording_roles values ('g', '["a", "s1"]', 2);
			insert into forum_groups values ('g', 418, '[12, 7]', 2);
			insert into change_log (forum_user_id, forum_username, action, diff) values
				(42, 'Example.R', 'warning_immune_roles', '{"warning_immune_roles": {"before": ["a"], "after": ["a", "b"]}}'),
				(42, 'Example.R', 'forum_groups', '{"foxhole_group": {"before": 323, "after": 418}, "joiners_groups": {"before": [], "after": [7]}}'),
				(42, 'Example.R', 'forum_groups', '{"joiners_groups": {"before": [7], "after": [7, 12]}}'),
				(42, 'Example.R', 'ao_roles', '{"ao_roles": {"before": [], "after": ["arma", "squad"]}}'),
				(42, 'Example.R', 'recording_roles', '{"recording_roles": {"before": [], "after": ["a"]}}');`);
		assert.deepEqual(await readRoleSet(db, immuneRoles), {
			roleIds: ["a", "b"],
			version: 4,
		});
		assert.deepEqual(await readRoleSet(db, aoRoles), {
			roleIds: ["arma", "squad"],
			version: 3,
		});
		assert.deepEqual(await readRoleSet(db, recordingRoles), {
			roleIds: ["a", "s1"],
			version: 2,
		});
		assert.deepEqual(await readFoxholeGroup(db), { groupId: 418, version: 2 });
		assert.deepEqual(await readJoinersGroups(db), {
			groupIds: [7, 12],
			version: 2,
		});
		const log = await db.select().from(changeLog).orderBy(changeLog.id);
		assert.deepEqual(
			log.map((c) => [c.action, c.diff]),
			[
				[
					"immune_roles",
					{ immune_roles: { before: ["a"], after: ["a", "b"] } },
				],
				["foxhole_group", { foxhole_group: { before: 323, after: 418 } }],
				["joiners_groups", { joiners_groups: { before: [], after: [7] } }],
				["joiners_groups", { joiners_groups: { before: [7], after: [7, 12] } }],
				["ao_roles", { ao_roles: { before: [], after: ["arma", "squad"] } }],
				["recording_roles", { recording_roles: { before: [], after: ["a"] } }],
			],
		);
	});

	for (const [stored, discharged] of [
		["null", "437749895785480193"],
		["''", null],
		["'left'", "left"],
	] as const)
		it(`reads a Go Discharged role of ${stored} as ${discharged}`, async () => {
			const db = await cutOver(`
				insert into rank_roles (guild_id, roles, discharged_role_id, version)
				values ('g', '{"SGT": "sergeant", "PVT": ""}', ${stored}, 3);
				insert into change_log (forum_user_id, forum_username, action, diff) values
					(42, 'Example.R', 'rank_roles', '{"rank_role_1LT": {"before": "x", "after": null}, "discharged_role": {"before": null, "after": "left"}}');`);
			const { ladder, version } = await readRankLadder(db);
			assert.equal(version, 3);
			assert.deepEqual(ladder.roles, {
				ranks: { SGT: "sergeant" },
				discharged,
			});
			const [change] = await rankRoleChanges(db);
			assert.deepEqual(change?.diff, {
				"1LT": { before: "x", after: null },
				discharged: { before: null, after: "left" },
			});
		});

	it("copies hubs with their open channels and change logs", async () => {
		const db = await cutOver(`
			insert into hubs (guild_id, hub_channel_id, base_string, permission_source, moderator_role_ids, version) values
				('g', 'removed', 'Old', 'category', '[]', 1),
				('g', 'hub', 'Arma', 'hub_channel', '["mod"]', 6),
				('g', 'removed too', 'Old', 'category', '[]', 1);
			delete from hubs where base_string = 'Old';
			insert into spawned_channels (channel_id, hub_id, number, owner_user_id, locked, locker_user_id, lock_notice_message_id) values
				('owned', 2, 1, 'owner', true, 'owner', 'notice'),
				('ownerless', 2, 2, '', false, null, null);
			insert into change_log (hub_id, forum_user_id, forum_username, action, diff)
				values (1, 42, 'Example.R', 'remove', '{"base_string": {"before": "Old", "after": null}}');`);
		const [hub] = await db.select().from(hubs);
		assert.deepEqual(
			[hub?.id, hub?.version, hub?.channelId, hub?.moderatorRoleIds],
			[2, 6, "hub", ["mod"]],
		);
		assert.deepEqual(
			await db.select().from(spawnedChannels).orderBy(spawnedChannels.number),
			[
				{
					channelId: "owned",
					hubId: 2,
					number: 1,
					ownerId: "owner",
					lockedBy: "owner",
					lockNoticeId: "notice",
				},
				{
					channelId: "ownerless",
					hubId: 2,
					number: 2,
					ownerId: null,
					lockedBy: null,
					lockNoticeId: null,
				},
			],
		);
		const [removal] = await db.select().from(changeLog);
		assert.deepEqual([removal?.hubId, removal?.action], [1, "remove_hub"]);

		const [added] = await db
			.insert(hubs)
			.values({ channelId: "new", baseString: "New" })
			.returning();
		assert.equal(added?.id, 4);
	});

	it("keeps Foxhole notes, and each approval under its own role", async () => {
		const db = await cutOver(`
			insert into foxhole_records (guild_id, member_id, note, approved, approved_internal, last_display_name, last_username) values
				('g', '1', 'a note', false, false, 'One', 'one'),
				('g', '2', '', true, false, 'Two', 'two'),
				('g', '3', '', false, true, 'Three', 'three'),
				('g', '4', '', false, false, 'Empty', 'empty');`);
		const record = {
			note: "",
			approvedInternal: false,
			approvedExternal: false,
		};
		assert.deepEqual(
			[...(await readRecords(db)).values()].sort((a, b) =>
				a.memberId.localeCompare(b.memberId),
			),
			[
				{
					...record,
					memberId: "1",
					displayName: "One",
					username: "one",
					note: "a note",
				},
				{
					...record,
					memberId: "2",
					displayName: "Two",
					username: "two",
					approvedExternal: true,
				},
				{
					...record,
					memberId: "3",
					displayName: "Three",
					username: "three",
					approvedInternal: true,
				},
			],
		);
	});

	it("copies the Foxhole log, an approval with no role as External", async () => {
		const db = await cutOver(`
			insert into foxhole_change_log (forum_user_id, forum_username, at, action, diff) values
				(42, 'Example.R', '2026-10-07', 'approve', '{"members": [{"id": "1", "display_name": "One", "username": "one"}]}'),
				(42, 'Example.R', '2026-10-14', 'clear_approval', '{"members": [{"id": "1", "display_name": "One", "username": "one", "roles": ["internal", "external"]}]}'),
				(42, 'Example.R', '2026-10-15', 'note', '{"member": {"id": "1", "display_name": "One", "username": "one"}, "note": {"before": "", "after": "hi"}}');`);
		const one = { id: "1", displayName: "One", username: "one" };
		assert.deepEqual(
			(await recentLog(db)).map(
				(e) =>
					e.type === "save" && [e.save.action, e.save.members, e.save.note],
			),
			[
				["note", [one], { before: "", after: "hi" }],
				["clear_approval", [{ ...one, roles: ["internal", "external"] }], null],
				["approve", [{ ...one, roles: ["external"] }], null],
			],
		);
	});

	it("copies a Foxhole report with each member's result", async () => {
		const db = await cutOver(`
			insert into foxhole_change_log (forum_user_id, forum_username, action, report, diff) values
				(42, 'Example.R', 'roster_add', 'ended', '{
					"unit": "D/ACD", "outcome": "stopped", "ended_at": "2026-11-01T10:05:00Z",
					"stopped_by": {"id": 7, "username": "Stopper.S"},
					"changed": [{"id": "1", "display_name": "One", "username": "one", "role": "internal", "trooper": "One.O"}],
					"skipped": [
						{"id": "", "display_name": "", "username": "", "role": "internal", "trooper": "None.N", "skip": "no-discord"},
						{"id": "2", "display_name": "", "username": "", "role": "internal", "trooper": "Two.T", "skip": "not-in-server"}],
					"failed": [{"id": "3", "display_name": "Three", "username": "three", "role": "internal", "failure": "Discord had a problem"}],
					"not_attempted": [{"id": "4", "display_name": "Four", "username": "four", "role": "internal"}]}');`);
		const report = await latestReport(db);
		assert.ok(report);
		assert.deepEqual(
			[
				report.kind,
				report.roles,
				report.unit,
				report.outcome,
				report.stoppedBy,
			],
			["roster_add", ["internal"], "D/ACD", "stopped", "Stopper.S"],
		);
		assert.deepEqual(report.endedAt, new Date("2026-11-01T10:05:00Z"));
		const role = "internal";
		assert.deepEqual(report.members, [
			{
				id: "1",
				displayName: "One",
				username: "one",
				role,
				trooper: "One.O",
				result: "changed",
			},
			{
				id: "2",
				displayName: "Two.T",
				username: "",
				role,
				trooper: "Two.T",
				result: "skipped",
				skip: "left",
			},
			{
				id: "3",
				displayName: "Three",
				username: "three",
				role,
				result: "failed",
				failure: "Discord had a problem",
			},
			{
				id: "4",
				displayName: "Four",
				username: "four",
				role,
				result: "pending",
			},
		]);
		assert.deepEqual(report.unmatched, [
			{ trooper: "None.N", reason: "no-discord" },
		]);
	});

	it("copies an add's lines that added nobody", async () => {
		const db = await cutOver(`
			insert into foxhole_change_log (forum_user_id, forum_username, action, report, diff) values
				(42, 'Example.R', 'add', 'ended', '{
					"role": "external", "outcome": "done",
					"changed": [{"id": "1", "display_name": "One", "username": "one", "role": "external"}],
					"skipped": null, "failed": null, "not_attempted": null,
					"added_nobody": [
						{"line": 2, "text": "zz", "reason": "no-match"},
						{"line": 3, "text": "one", "reason": "same-member", "same_as": 1},
						{"line": 4, "text": "pell", "reason": "none-picked", "matches": 2}]}');`);
		assert.deepEqual((await latestReport(db))?.unmatched, [
			{ line: 2, text: "zz", reason: "no-match" },
			{ line: 3, text: "one", reason: "same-member", sameAs: 1 },
			{ line: 4, text: "pell", reason: "none-picked", matches: 2 },
		]);
	});

	it("copies each kind of Foxhole report, one cut short as cut off", async () => {
		const none = `"changed": null, "skipped": null, "failed": null, "not_attempted": null`;
		const db = await cutOver(`
			insert into foxhole_change_log (forum_user_id, forum_username, at, action, report, diff) values
				(42, 'Example.R', '2026-11-04', 'purge', 'ended', '{"scope": "both", "outcome": "done", ${none}}'),
				(42, 'Example.R', '2026-11-03', 'purge', 'ended', '{"scope": "external", "outcome": "restart", ${none}}'),
				(42, 'Example.R', '2026-11-02', 'removal', 'ended', '{"role": "internal", "outcome": "member-list", ${none}}'),
				(42, 'Example.R', '2026-11-01', 're_add', 'running', '{${none}}');`);
		assert.deepEqual(
			(await recentLog(db)).map(
				(e) =>
					e.type === "report" && [
						e.report.kind,
						e.report.roles,
						outcomeOf(e.report, undefined),
						e.report.members,
					],
			),
			[
				["purge", ["external", "internal"], "done", []],
				["purge", ["external"], "restart", []],
				["removal", ["internal"], "restart", []],
				["re_add", ["internal", "external"], "restart", []],
			],
		);
	});

	it("keeps the status of a discharged winged aviator, who holds no role", async () => {
		const db = await cutOver(
			"insert into winged_aviators (guild_id, role_id, user_id) values ('g', 'arma', 'discharged');",
		);
		assert.deepEqual(await db.select().from(wingedAviators), [
			{ roleId: "arma", memberId: "discharged" },
		]);
	});

	it("keeps the start of collection, and leaves the backfill to run", async () => {
		const db = await cutOver(`
			insert into metric_state (started_at, backfilled_at) values ('2026-11-11T00:00:00Z', '2026-11-12T00:00:00Z');`);
		assert.deepEqual(await startMetrics(db, new Date()), {
			one: true,
			startedAt: new Date("2026-11-11T00:00:00Z"),
			backfilledAt: null,
		});
	});

	it("leaves the new bot's rows and IDs alone on a second run", async () => {
		const db = await cutOver(
			"insert into metric_state (started_at) values (now());",
		);
		const warn = () =>
			db.insert(warnings).values({
				memberId: "m",
				moderatorId: "mod",
				channelId: "c",
				reason: "r",
			});
		await warn();
		await assert.rejects(copy(db));
		await db.$client.exec("rollback");
		await warn();
		assert.equal((await db.select().from(warnings)).length, 2);
	});
});
