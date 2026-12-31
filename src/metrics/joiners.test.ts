import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dayMs, utcDay } from "../time.ts";
import { buildJoiners, joinerWeek } from "./joiners.ts";

const hour = dayMs / 24;
// W0 is Monday 2 Nov to Sunday 8 Nov 2026. `now` is the Tuesday after it.
const monday = Date.UTC(2026, 10, 2);
const now = Date.UTC(2026, 10, 10, 12);
// Weeks and hours after W0's Monday.
const wk = (weeks: number, hours = 0) =>
	monday + weeks * 7 * dayMs + hours * hour;
const longAgo = Date.UTC(2026, 0, 1);

const member = (id: string, joinedAt: number | null, roleIds: string[]) => ({
	id,
	displayName: id,
	username: id,
	joinedAt,
	roleIds,
});
const event = (userId: string, kind: "join" | "leave", at: number) => ({
	userId,
	kind,
	at: new Date(at),
});
const joiners = ({
	startedAt = longAgo,
	...input
}: Partial<Parameters<typeof buildJoiners>[0]> & {
	startedAt?: number | null;
} = {}) =>
	buildJoiners({
		now,
		week: monday,
		state:
			startedAt === null
				? undefined
				: { startedAt: new Date(startedAt), backfilledAt: null },
		active: [],
		events: [],
		members: [],
		aoRoles: [],
		rankRoles: [],
		...input,
	});
const ids = (row: { members: { id: string }[] } | undefined) =>
	row?.members.map((m) => m.id);

it("counts each AO's members by the week they joined", () => {
	const members = [
		member("edge", wk(0), ["a"]),
		member("both", wk(1) - 1000, ["a", "b"]),
		member("next", wk(1), ["a"]),
		member("none", wk(0, 1), ["rank"]),
		member("p1", wk(-1), ["a"]),
		member("p3", wk(-3), ["a"]),
		member("p3b", wk(-3, 1), ["a"]),
		member("p5", wk(-5), ["a"]),
		member("undated", null, ["a"]),
	];
	const { aos, noAo } = joiners({
		members,
		aoRoles: [
			{ id: "b", name: "B" },
			{ id: "a", name: "A" },
		],
	});
	const [b, a] = aos;
	// Latest first.
	assert.deepEqual(ids(a), ["both", "edge"]);
	assert.deepEqual(ids(b), ["both"]);
	assert.deepEqual([a?.count, a?.average], [2, 0.75]);
	assert.deepEqual(a?.trend.slice(-6), [1, 0, 2, 0, 1, 2]);
	assert.deepEqual(ids(noAo), ["none"]);
	assert.equal(joiners({ members }).noAo.count, 3);
});

describe("joined and left", () => {
	const events = [
		event("gone", "join", wk(0, 1)),
		event("gone", "leave", wk(0, 2)),
		event("here", "join", wk(0, 1)),
		event("again", "join", wk(-2)),
		event("again", "leave", wk(-2, 1)),
		event("again", "join", wk(0, 3)),
		event("again", "leave", wk(0, 4)),
	];
	const members = [member("here", wk(0, 1), [])];
	// The raw rows kept start on Thursday 14 May 2026.
	const pruned = Date.UTC(2026, 4, 11);
	for (const [what, week, startedAt, want] of [
		["leaves out who is still here", monday, longAgo, [2, 0.25, 1]],
		[
			"is unknown in the weeks before collection",
			monday,
			wk(-2, 1),
			[2, null, null],
		],
		["is unknown with no collection", monday, null, [null, null, null]],
		[
			"is unknown in a week that is part pruned",
			pruned,
			longAgo,
			[null, null, null],
		],
		[
			"is known from the week after",
			pruned + 7 * dayMs,
			longAgo,
			[0, null, null],
		],
	] as const)
		it(what, () => {
			const { left } = joiners({ week, startedAt, events, members });
			assert.deepEqual([left.count, left.average, left.trend.at(-3)], want);
		});
});

describe("the pipeline", () => {
	const joined = wk(-6, 10);
	const cohort = ["left", "noAo", "gone", "silent", "talker", "ranked"];
	const input = {
		events: [
			...cohort.map((id) => event(id, "join", joined)),
			event("left", "leave", joined + hour),
			event("recent", "join", wk(-3)),
		],
		active: ["left", "noAo", "gone", "talker", "ranked", "recent"].map(
			(userId) => ({ userId, days: [utcDay(joined)] }),
		),
		members: [
			member("left", joined, ["ao", "rank"]),
			member("noAo", joined, ["rank"]),
			member("silent", joined, ["ao", "rank"]),
			member("talker", joined, ["ao"]),
			member("ranked", joined, ["other", "ao", "rank"]),
			member("recent", wk(-3), ["ao", "rank"]),
		],
		aoRoles: [{ id: "ao", name: "AO" }],
		rankRoles: ["rank"],
	};

	it("counts each step within the one before", () => {
		assert.deepEqual(joiners(input).pipeline, {
			joined: 6,
			stayed: 5,
			holdsAo: 3,
			talked: 2,
			holdsRank: 1,
		});
	});

	it("knows no step from the AO roles on while none are set", () => {
		assert.deepEqual(joiners({ ...input, aoRoles: [] }).pipeline, {
			joined: 6,
			stayed: 5,
			holdsAo: null,
			talked: null,
			holdsRank: null,
		});
	});

	it("is unknown until its 4 weeks of joins are whole", () => {
		const { pipeline } = joiners({ ...input, startedAt: wk(-7, 1) });
		assert.deepEqual(new Set(Object.values(pipeline)), new Set([null]));
	});
});

describe("the shown week", () => {
	for (const [date, want, previous, next] of [
		[undefined, "2026-11-09", "2026-11-02", null],
		["11/04/2026", "2026-11-09", "2026-11-02", null],
		["2026-11-08", "2026-11-02", "2026-10-26", "2026-11-09"],
		["2027-01-04", "2026-11-09", "2026-11-02", null],
		["2025-01-01", "2026-05-11", null, "2026-05-18"],
	] as const)
		it(`is ${want} for ${date}`, () => {
			const r = joiners({ week: joinerWeek(date, now) });
			assert.deepEqual([r.week, r.previous, r.next], [want, previous, next]);
		});
});
