import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dayMs, utcDay } from "../time.ts";
import { buildReport, type ReportRows } from "./report.ts";

const hour = dayMs / 24;
// The report week, W0, is Monday 2 Nov to Sunday 8 Nov 2026. `now` is the
// Tuesday after it.
const monday = Date.UTC(2026, 10, 2);
const now = Date.UTC(2026, 10, 10, 12);
// Weeks, days and hours after W0's Monday.
const wk = (weeks: number, days = 0, hours = 0) =>
	monday + (weeks * 7 + days) * dayMs + hours * hour;
const day = (weeks: number, days = 0) => utcDay(wk(weeks, days));

const counting = (startedAt: number, backfilledAt?: number) => ({
	startedAt: new Date(startedAt),
	backfilledAt: backfilledAt === undefined ? null : new Date(backfilledAt),
});
// Long enough ago that every window is known.
const longAgo = counting(Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 1, 1));

const report = (rows: Partial<ReportRows> = {}, at = now) =>
	buildReport({
		now: at,
		sections: [{ categoryId: "c", name: "C", roleIds: [] }],
		state: longAgo,
		weeks: [],
		active: [],
		events: [],
		voice: [],
		replies: { messaged: 0, replied: 0, medianMs: null },
		...rows,
	});

type Total = Partial<
	Record<"messages" | "voiceSeconds" | "voicePeople" | "active", number>
>;
const total = (week: number, counts: Total) => ({
	week: new Date(wk(week)).toISOString().slice(0, 10),
	categoryId: "c",
	messages: 0,
	voiceSeconds: 0,
	voicePeople: 0,
	active: 0,
	...counts,
});
// W0's totals, and the same totals in each of the 4 weeks before.
const weeksOf = (counts: Total, before: Total) => [
	total(0, counts),
	...[-4, -3, -2, -1].map((week) => total(week, before)),
];

const join = (userId: string, at: number) => ({
	userId,
	kind: "join" as const,
	at: new Date(at),
});
const leave = (userId: string, at: number) => ({
	userId,
	kind: "leave" as const,
	at: new Date(at),
});

describe("the report week is the latest complete one", () => {
	const weeks = [total(0, { messages: 5 }), total(-1, { messages: 9 })];
	for (const [what, at, week, messages] of [
		["from Monday 0000z", wk(1), "2026-11-02", 5],
		["not before Sunday ends", wk(1) - 1000, "2026-10-26", 9],
	] as const)
		it(what, () => {
			const r = report({ weeks }, at);
			assert.equal(r.week, week);
			assert.equal(r.sections[0]?.messages.value, messages);
		});
});

describe("a section's figure", () => {
	const hours = (h: number, voicePeople = 0) => ({
		voiceSeconds: h * 3600,
		voicePeople,
	});
	for (const [what, measure, counts, before, want, state = longAgo] of [
		[
			"changes against the 4-week mean",
			"messages",
			{ messages: 13 },
			{ messages: 8 },
			[13, 63],
		],
		["has no change from zero", "messages", { messages: 5 }, {}, [5, null]],
		[
			"is hours for each person in voice",
			"hoursEach",
			hours(10, 4),
			hours(2, 1),
			[2.5, 25],
		],
		[
			"has no hours each with nobody in voice",
			"hoursEach",
			{},
			hours(1, 1),
			[null, null],
		],
		[
			"is unknown in a week collection started inside",
			"voiceHours",
			hours(1),
			hours(1),
			[null, null],
			counting(wk(0, 0, 1)),
		],
		[
			"has no change until the 4 weeks before are whole",
			"voiceHours",
			hours(2),
			hours(1),
			[2, null],
			counting(wk(-3)),
		],
		[
			"waits for the backfill when it counts messages",
			"messages",
			{ messages: 20 },
			{ messages: 10 },
			[null, null],
			counting(now),
		],
		[
			"counts the backfilled messages",
			"messages",
			{ messages: 20 },
			{ messages: 10 },
			[20, 100],
			counting(now, now + hour),
		],
	] as [
		string,
		"messages" | "voiceHours" | "hoursEach",
		Total,
		Total,
		[number | null, number | null],
		ReportRows["state"]?,
	][])
		it(what, () => {
			const weeks = weeksOf(counts, before);
			const figure = report({ weeks, state }).sections[0]?.[measure];
			assert.deepEqual([figure?.value, figure?.change], want);
		});

	for (const [what, value, average, moved] of [
		["30% up", 46_800, 36_000, true],
		["30% down", 25_200, 36_000, true],
		["29.6% up, which shows as 30%", 46_656, 36_000, true],
		["29.4% up, which shows as 29%", 46_584, 36_000, false],
		["a fall from 10", 7200, 36_000, true],
		["under 10 both ways", 32_400, 18_000, false],
		["any rise from zero", 360_000, 0, false],
	] as const)
		it(`${moved ? "moved" : "did not move"} on ${what}`, () => {
			const weeks = weeksOf({ voiceSeconds: value }, { voiceSeconds: average });
			assert.equal(report({ weeks }).sections[0]?.voiceHours.moved, moved);
		});
});

it("shows a section with no activity as zero, and the trend ends at the report week", () => {
	const section = report({ weeks: [total(0, { active: 3 })] }).sections[0];
	assert.equal(section?.messages.value, 0);
	assert.deepEqual(section?.trend.slice(-2), [0, 3]);
});

describe("active people", () => {
	const today = utcDay(now);
	const active = [
		{ userId: "u1", days: [today, today - 1] },
		{ userId: "u2", days: [today - 27] },
		{ userId: "u3", days: [today - 28] },
	];
	const since = (days: number) => counting((today - days) * dayMs);
	// 28 days, its change, 7 days, and the 28 days to W0's end.
	for (const [what, state, want] of [
		["over each window, today included", longAgo, [2, 100, 1, 2]],
		[
			"with no change while the 28 days before are short",
			since(27),
			[2, null, 1, null],
		],
		["unknown while the window is short", since(10), [null, null, 1, null]],
		["unknown before collection starts", undefined, [null, null, null, null]],
	] as const)
		it(what, () => {
			const { summary, active28Trend } = report({ active, state });
			assert.deepEqual(
				[
					summary.active28,
					summary.active28Change,
					summary.active7,
					active28Trend.at(-1),
				],
				want,
			);
		});
});

it("counts a joiner once, at their first join", () => {
	const events = [
		// Exactly 24 hours is inside the first day, and a second more isn't.
		join("j1", wk(-1, 0, 1)),
		leave("j1", wk(-1, 1, 1)),
		join("j1", wk(0)),
		join("j2", wk(0, 0, 2)),
		leave("j2", wk(0, 1, 2) + 1000),
		join("j3", wk(0, 0, 3)),
		leave("j3", wk(0, 0, 4)),
		join("old", wk(-4)),
		join("t1", wk(-2)),
		join("t2", wk(-3)),
	];
	const active = [{ userId: "t1", days: [day(-2)] }];
	const { summary } = report({ events, active });
	assert.equal(summary.joined, 5);
	assert.equal(summary.leftShare, 2 / 5);
	assert.equal(summary.talkedShare, 1 / 3);
});

describe("the cohort", () => {
	const joinedAt = wk(-6, 0, 10);
	const days = (...after: number[]) => after.map((d) => day(-6, d));
	const people = {
		left: days(0, 25),
		a30: days(7, 23),
		late: days(8),
		edge30: days(0, 30),
		outside30: days(0, 22, 31),
		skipped: days(25),
	};
	const rows = {
		events: [
			...Object.keys(people).map((userId) => join(userId, joinedAt)),
			leave("left", joinedAt + hour),
			join("recent", wk(-3)),
		],
		active: Object.entries(people).map(([userId, days]) => ({ userId, days })),
		replies: { messaged: 4, replied: 2, medianMs: 60_000 },
	};
	it("counts each step within the one before", () => {
		assert.deepEqual(report(rows).cohort, {
			joined: 6,
			stayed: 5,
			talked: 3,
			active30: 2,
			messaged: 4,
			replied: 2,
			medianMs: 60_000,
		});
	});
	it("is unknown until its 4 weeks of joins are whole", () => {
		const state = counting(wk(-7, 0, 1));
		assert.equal(report({ ...rows, state }).cohort, null);
	});
});

describe("the last whole month", () => {
	const sep = utcDay(Date.UTC(2026, 8, 5));
	const oct = utcDay(Date.UTC(2026, 9, 20));
	const rows = {
		active: [
			{ userId: "quiet", days: [sep] },
			{ userId: "back", days: [oct - 61, oct] },
			{ userId: "stayed", days: [oct - 60, oct] },
			{ userId: "n1", days: [oct] },
			{ userId: "n2", days: [oct] },
		],
		events: [
			join("n1", oct * dayMs),
			join("n1", oct * dayMs + hour),
			join("n2", sep * dayMs),
		],
	};
	for (const [what, state, want] of [
		[
			"counts joins, returns after 60 quiet days, and who went quiet",
			longAgo,
			[1, 1, 1],
		],
		[
			"is unknown where its lookback starts before collection",
			counting(Date.UTC(2026, 8, 15)),
			[1, null, null],
		],
	] as const)
		it(what, () => {
			const last = report({ ...rows, state }).months.at(-1);
			assert.deepEqual(last, {
				month: "2026-10",
				joined: want[0],
				returned: want[1],
				wentQuiet: want[2],
			});
		});
});

describe("people in voice by hour", () => {
	// Half an hour in each of W0's Monday 2000z and 2100z.
	const voice = [20, 21].map((h) => ({
		hour: wk(0, 0, h) / hour,
		seconds: 1800,
	}));
	for (const [what, startedAt, want] of [
		["averages over the 12 weeks", +longAgo.startedAt, [0.5 / 12, 0.5 / 12, 0]],
		[
			"averages over the whole hours counted",
			wk(-2, 0, 20.25),
			[0.5 / 2, 0.5 / 3, 0],
		],
		["is unknown with no hour counted", now, [null, null, null]],
	] as const)
		it(what, () => {
			const slots = report({ voice, state: counting(startedAt) }).voiceByHour;
			assert.deepEqual([slots[20], slots[21], slots[6 * 24 + 23]], want);
		});

	it("peaks in the report week alone", () => {
		const busy = [
			{ hour: wk(-1, 5, 21) / hour, seconds: 3 * 3600 },
			{ hour: wk(0, 1, 10) / hour, seconds: 3600 },
		];
		assert.deepEqual(report({ voice: busy }).summary.voicePeak, {
			slot: 24 + 10,
			average: 1,
		});
	});
});
