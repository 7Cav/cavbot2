import type { metricMemberEvents, metricWeeks } from "../db/schema.ts";
import { dayMs, utcDay } from "../time.ts";
import { backfillSpan, type Section, weekMs, weekStart } from "./core.ts";

// The Metrics page's figures (GLOSSARY.md, Discord metrics), built from rows
// the store read. A figure is null until its whole window has been counted.

export const trendWeeks = 12;

const hourMs = dayMs / 24;
// How long a member who returned had no activity, in days.
const quietDays = 60;
// A figure moved when it changed by this many percent as the page shows it,
// and it or its average is at least the floor. A small section's noise stays
// out.
const movedPercent = 30;
const movedFloor = 10;

type WeekTotal = typeof metricWeeks.$inferSelect;
type Joiner = { userId: string; at: number };

export type ReportRows = {
	// Undefined until collection starts.
	state: { startedAt: Date; backfilledAt: Date | null } | undefined;
	// The weekly totals of the trend's weeks. An empty categoryId is the server.
	weeks: WeekTotal[];
	// The days, counted as utcDay does, on which each member was active.
	active: { userId: string; days: number[] }[];
	events: (typeof metricMemberEvents.$inferSelect)[];
	// Seconds in voice, all members summed, by hour since the epoch.
	voice: { hour: number; seconds: number }[];
	// The cohort's members who sent a message, those who got a reply, and the
	// median wait for it.
	replies: { messaged: number; replied: number; medianMs: number | null };
};

// The times a report at `now` reads between. The report week is `at(0)`.
export function reportWeeks(now: number) {
	const reportWeek = +weekStart(now) - weekMs;
	const at = (week: number) => reportWeek + week * weekMs;
	return {
		at,
		trend: { from: at(1 - trendWeeks), to: at(1) },
		// Who joined 5 to 8 weeks ago, so about 30 days have passed for each.
		cohort: { from: at(-7), to: at(-3) },
	};
}

export const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const ratio = (n: number, of: number) => (of > 0 ? n / of : null);
const percentChange = (now: number | null, before: number | null) =>
	now !== null && before ? Math.round((now / before - 1) * 100) : null;

// Who was active when, and how each first join went on.
export function memberActivity({
	active,
	events,
}: Pick<ReportRows, "active" | "events">) {
	const daysOf = new Map(active.map((a) => [a.userId, a.days]));
	// Day windows leave out their end.
	const daysIn = (userId: string, from: number, to: number) =>
		daysOf.get(userId)?.filter((day) => day >= from && day < to) ?? [];
	const isActive = (userId: string, from: number, to: number) =>
		daysIn(userId, from, to).length > 0;

	const timesOf = (kind: "join" | "leave") =>
		Map.groupBy(
			events.filter((e) => e.kind === kind),
			(e) => e.userId,
		);
	const joins = timesOf("join");
	const leaves = timesOf("leave");
	const joinedIn = (userId: string, from: number, to: number) =>
		joins.get(userId)?.some((e) => +e.at >= from && +e.at < to) ?? false;
	const firstJoins = [...joins].map(([userId, times]) => ({
		userId,
		at: Math.min(...times.map((e) => +e.at)),
	}));
	const joinersIn = (from: number, to: number) =>
		firstJoins.filter((j) => j.at >= from && j.at < to);
	const leftInADay = (j: Joiner) =>
		leaves.get(j.userId)?.some((e) => +e.at > j.at && +e.at <= j.at + dayMs) ??
		false;
	const stayed = (j: Joiner) => !leftInADay(j);
	// Active on the day they joined or the 7 days after.
	const talked = (j: Joiner) =>
		isActive(j.userId, utcDay(j.at), utcDay(j.at) + 8);
	return {
		joins,
		daysIn,
		isActive,
		joinedIn,
		joinersIn,
		leftInADay,
		stayed,
		talked,
	};
}

export function buildReport({
	now,
	sections,
	state,
	weeks,
	active,
	events,
	voice,
	replies,
}: ReportRows & { now: number; sections: Section[] }) {
	const { at, trend, cohort } = reportWeeks(now);
	// Voice, joins and leaves count from the start of collection, and messages
	// from as far back as the backfill read.
	const started = state ? +state.startedAt : Number.POSITIVE_INFINITY;
	const messagesFrom = state?.backfilledAt ? started - backfillSpan : started;
	const known = <T>(value: T, windowStart: number, countedFrom = started) =>
		windowStart >= countedFrom ? value : null;

	const totals = new Map(weeks.map((w) => [`${w.week} ${w.categoryId}`, w]));
	const total = (week: number, categoryId: string): WeekTotal =>
		totals.get(`${isoDay(at(week))} ${categoryId}`) ?? {
			week: "",
			categoryId,
			messages: 0,
			voiceSeconds: 0,
			voicePeople: 0,
			active: 0,
		};

	// A count in the report week, for each `per`, and its change against the 4
	// weeks before.
	function figure(
		categoryId: string,
		countedFrom: number,
		count: (week: WeekTotal) => number,
		per: (week: WeekTotal) => number = () => 1,
	) {
		const over = (...weeks: number[]) => {
			const rows = weeks.map((week) => total(week, categoryId));
			const sum = (of: typeof count) => rows.reduce((n, w) => n + of(w), 0);
			return ratio(sum(count), sum(per));
		};
		const value = known(over(0), at(0), countedFrom);
		const average = known(over(-4, -3, -2, -1), at(-4), countedFrom);
		const change = percentChange(value, average);
		const moved =
			change !== null &&
			Math.abs(change) >= movedPercent &&
			Math.max(value ?? 0, average ?? 0) >= movedFloor;
		return { value, change, moved };
	}

	const hours = (w: WeekTotal) => w.voiceSeconds / 3600;
	const row = (categoryId: string, name: string) => ({
		categoryId,
		name,
		messages: figure(categoryId, messagesFrom, (w) => w.messages),
		voiceHours: figure(categoryId, started, hours),
		active: figure(categoryId, started, (w) => w.active),
		// It follows from the voice hours, so it never counts as a move itself.
		hoursEach: {
			...figure(categoryId, started, hours, (w) => w.voicePeople),
			moved: false,
		},
		// Active people in each week, the report week last.
		trend: Array.from({ length: trendWeeks }, (_, i) => {
			const week = i + 1 - trendWeeks;
			return known(total(week, categoryId).active, at(week));
		}),
	});

	const {
		joins,
		daysIn,
		isActive,
		joinedIn,
		joinersIn,
		leftInADay,
		stayed,
		talked,
	} = memberActivity({ active, events });
	const countActive = (from: number, to: number) =>
		active.filter(({ userId }) => isActive(userId, from, to)).length;

	const tomorrow = utcDay(now) + 1;
	const active28 = known(
		countActive(tomorrow - 28, tomorrow),
		(tomorrow - 28) * dayMs,
	);
	const active28Before = known(
		countActive(tomorrow - 56, tomorrow - 28),
		(tomorrow - 56) * dayMs,
	);
	const joined = joinersIn(at(-3), at(1));
	const settled = joinersIn(at(-4), at(0)).filter(stayed);

	const secondsIn = new Map(voice.map((v) => [v.hour, v.seconds]));
	// Average people in voice from `from` to the end of the report week, by
	// weekday from Monday, then hour. It leaves out the hour collection began.
	function voiceByHour(from: number) {
		const slots = Array.from({ length: 7 * 24 }, () => ({
			seconds: 0,
			hours: 0,
		}));
		const first = Math.ceil(Math.max(from, started) / hourMs);
		for (let hour = first; hour < at(1) / hourMs; hour++) {
			const slot = slots[(hour - at(0) / hourMs + trendWeeks * 168) % 168];
			if (!slot) continue;
			slot.seconds += secondsIn.get(hour) ?? 0;
			slot.hours++;
		}
		return slots.map((s) => ratio(s.seconds, s.hours * 3600));
	}
	const reportWeekVoice = known(voiceByHour(at(0)), at(0))?.map((v) => v ?? 0);
	const peak = Math.max(0, ...(reportWeekVoice ?? []));

	const cohortJoined = joinersIn(cohort.from, cohort.to);
	const cohortStayed = cohortJoined.filter(stayed);
	const cohortTalked = cohortStayed.filter(talked);

	// `back` is how many months before this one.
	function month(back: number) {
		const today = new Date(now);
		const start = (offset: number) =>
			utcDay(
				Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back + offset),
			);
		const [before, from, to] = [start(-1), start(0), start(1)];
		const returned = active.filter(({ userId }) => {
			const days = daysIn(userId, from, to);
			if (!days.length) return false;
			const first = Math.min(...days);
			return (
				!isActive(userId, first - quietDays, first) &&
				!joinedIn(userId, (first - quietDays) * dayMs, (first + 1) * dayMs)
			);
		});
		const wentQuiet = active.filter(
			({ userId }) =>
				isActive(userId, before, from) && !isActive(userId, from, to),
		);
		return {
			month: isoDay(from * dayMs).slice(0, 7),
			joined: known(
				[...joins.keys()].filter((id) => joinedIn(id, from * dayMs, to * dayMs))
					.length,
				from * dayMs,
			),
			returned: known(returned.length, (from - quietDays) * dayMs),
			wentQuiet: known(wentQuiet.length, before * dayMs),
		};
	}

	return {
		// The report week's Monday.
		week: isoDay(at(0)),
		since: state?.startedAt.toISOString() ?? null,
		summary: {
			active28,
			active28Change: percentChange(active28, active28Before),
			active7: known(
				countActive(tomorrow - 7, tomorrow),
				(tomorrow - 7) * dayMs,
			),
			// The report week's busiest hour. Slot 0 is Monday 0000z.
			voicePeak:
				reportWeekVoice && peak > 0
					? { slot: reportWeekVoice.indexOf(peak), average: peak }
					: null,
			// First joins in the 4 weeks to the report week's end.
			joined: known(joined.length, at(-3)),
			leftShare: known(
				ratio(joined.filter(leftInADay).length, joined.length),
				at(-3),
			),
			// Of who joined in the 4 weeks before the report week and stayed.
			talkedShare: known(
				ratio(settled.filter(talked).length, settled.length),
				at(-4),
			),
		},
		server: row("", "Whole server"),
		sections: sections.map((s) => row(s.categoryId, s.name)),
		// Active people over the 28 days to the end of each week.
		active28Trend: Array.from({ length: trendWeeks }, (_, i) => {
			const to = at(i + 2 - trendWeeks);
			return known(countActive(utcDay(to) - 28, utcDay(to)), to - 28 * dayMs);
		}),
		voiceByHour: voiceByHour(trend.from),
		cohort: known(
			{
				joined: cohortJoined.length,
				stayed: cohortStayed.length,
				talked: cohortTalked.length,
				active30: cohortTalked.filter((j) =>
					isActive(j.userId, utcDay(j.at) + 23, utcDay(j.at) + 31),
				).length,
				...replies,
			},
			cohort.from,
		),
		months: [3, 2, 1].map(month),
	};
}
