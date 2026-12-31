import { dayMs, isoDay as parseDay } from "../time.ts";
import { retentionMs, weekMs, weekStart } from "./core.ts";
import {
	isoDay,
	memberActivity,
	type ReportRows,
	reportWeeks,
	trendWeeks,
} from "./report.ts";

// The Joiners page's figures (GLOSSARY.md, Joiners page): a week's joiners by
// AO role, and the whole server's pipeline in totals.

export type JoinerMember = {
	id: string;
	displayName: string;
	username: string;
	// Null when Discord didn't send it.
	joinedAt: number | null;
	roleIds: string[];
};

// The Mondays of the weeks the page offers: from the one the oldest row kept
// is in, to the current one.
const offeredWeeks = (now: number) => ({
	first: +weekStart(now - retentionMs),
	last: +weekStart(now),
});

// The Monday of the week holding this YYYY-MM-DD date, or the nearest week the
// page offers. The current week when it isn't a date.
export function joinerWeek(date: string | undefined, now: number) {
	const { first, last } = offeredWeeks(now);
	const day = date === undefined ? undefined : parseDay(date);
	if (day === undefined) return last;
	return Math.min(Math.max(+weekStart(day * dayMs), first), last);
}

export function buildJoiners({
	now,
	week,
	state,
	active,
	events,
	members,
	aoRoles,
	rankRoles,
}: Pick<ReportRows, "state" | "active" | "events"> & {
	now: number;
	// The shown week's Monday.
	week: number;
	members: JoinerMember[];
	// One row each, in this order.
	aoRoles: { id: string; name: string }[];
	rankRoles: string[];
}) {
	const started = state ? +state.startedAt : Number.POSITIVE_INFINITY;
	const activity = memberActivity({ active, events });
	const present = new Map(members.map((m) => [m.id, m]));
	const byWeek = Map.groupBy(
		members.flatMap(({ joinedAt, ...m }) =>
			joinedAt === null ? [] : [{ ...m, joinedAt }],
		),
		(m) => +weekStart(m.joinedAt),
	);

	// `count` in the shown week, the mean of the 4 weeks before it, and the
	// trend, whose last week is the shown one.
	function figures(count: (monday: number) => number | null) {
		const trend = Array.from({ length: trendWeeks }, (_, i) =>
			count(week + (i + 1 - trendWeeks) * weekMs),
		);
		const before = trend.slice(-5, -1).filter((n) => n !== null);
		return {
			count: trend.at(-1) ?? null,
			average:
				before.length === 4 ? before.reduce((sum, n) => sum + n, 0) / 4 : null,
			trend,
		};
	}

	// The member list holds every join time, so these are always known.
	function row(holds: (m: { roleIds: string[] }) => boolean) {
		const joined = (monday: number) => byWeek.get(monday)?.filter(holds) ?? [];
		return {
			...figures((monday) => joined(monday).length),
			members: joined(week)
				.sort((a, b) => b.joinedAt - a.joinedAt)
				.map(({ id, displayName, username, joinedAt }) => ({
					id,
					displayName,
					username,
					joinedAt: new Date(joinedAt).toISOString(),
				})),
		};
	}

	const holdsAny = (roleIds: string[]) => (m: { roleIds: string[] }) =>
		m.roleIds.some((id) => roleIds.includes(id));
	const holdsAo = holdsAny(aoRoles.map((r) => r.id));

	const countedFrom = Math.max(started, now - retentionMs);
	const left = figures((monday) =>
		monday < countedFrom
			? null
			: [...activity.joins.keys()].filter(
					(id) =>
						!present.has(id) && activity.joinedIn(id, monday, monday + weekMs),
				).length,
	);

	// Each step counts some of the one before it. The steps from the AO roles on
	// mean nothing while none are set.
	const { cohort } = reportWeeks(now);
	const joined = activity.joinersIn(cohort.from, cohort.to);
	const stayed = joined.filter(activity.stayed);
	const isMember = (holds: typeof holdsAo) => (j: { userId: string }) => {
		const member = present.get(j.userId);
		return member !== undefined && holds(member);
	};
	const inAo = stayed.filter(isMember(holdsAo));
	const talked = inAo.filter(activity.talked);
	const ranked = talked.filter(isMember(holdsAny(rankRoles)));
	const known = cohort.from >= started;
	const inCohort = (who: unknown[]) => (known ? who.length : null);
	const inAos = (who: unknown[]) => (aoRoles.length ? inCohort(who) : null);

	const { first, last } = offeredWeeks(now);
	return {
		week: isoDay(week),
		previous: week > first ? isoDay(week - weekMs) : null,
		next: week < last ? isoDay(week + weekMs) : null,
		aos: aoRoles.map(({ id, name }) => ({
			roleId: id,
			name,
			...row((m) => m.roleIds.includes(id)),
		})),
		noAo: row((m) => !holdsAo(m)),
		left,
		pipeline: {
			joined: inCohort(joined),
			stayed: inCohort(stayed),
			holdsAo: inAos(inAo),
			talked: inAos(talked),
			holdsRank: inAos(ranked),
		},
	};
}
