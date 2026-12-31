import {
	and,
	eq,
	gte,
	inArray,
	isNull,
	lt,
	not,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { Database } from "../db/index.ts";
import {
	metricMemberEvents,
	metricMessages,
	metricState,
	metricVoiceSessions,
	metricWeeks,
} from "../db/schema.ts";
import type { Presence, Section } from "./core.ts";
import { type ReportRows, reportWeeks } from "./report.ts";

// Records the start of collection once, and answers the state.
export async function startMetrics(db: Database, at: Date) {
	await db.insert(metricState).values({ startedAt: at }).onConflictDoNothing();
	const [state] = await db.select().from(metricState);
	if (!state) throw new Error("metric_state has no row");
	return state;
}

export const markBackfilled = (db: Database, at: Date) =>
	db.update(metricState).set({ backfilledAt: at });

// Skips a message already stored, since the backfill overlaps live collection
// and can run again.
export const recordMessages = (
	db: Database,
	rows: (typeof metricMessages.$inferInsert)[],
) => db.insert(metricMessages).values(rows).onConflictDoNothing();

export const recordMemberEvent = (
	db: Database,
	event: typeof metricMemberEvents.$inferInsert,
) => db.insert(metricMemberEvents).values(event).onConflictDoNothing();

// Makes the open voice sessions match who is present at `at`, for one member
// or for everyone. A session whose member stayed in its channel goes on.
export function syncVoice(
	db: Database,
	present: Presence[],
	at: Date,
	userId?: string,
) {
	const { channelId, endedAt, startedAt, userId: user } = metricVoiceSessions;
	const goesOn = or(
		...present.map((p) => and(eq(user, p.userId), eq(channelId, p.channelId))),
	);
	return db.transaction(async (tx) => {
		await tx
			.update(metricVoiceSessions)
			// A clock set back must not end a session before it started.
			.set({
				endedAt: sql`greatest(${startedAt}, ${at.toISOString()}::timestamptz)`,
			})
			.where(
				and(
					isNull(endedAt),
					userId === undefined ? undefined : eq(user, userId),
					goesOn && not(goesOn),
				),
			);
		if (present.length)
			await tx
				.insert(metricVoiceSessions)
				.values(present.map((p) => ({ ...p, startedAt: at })))
				.onConflictDoNothing();
	});
}

// Deletes the rows older than `before`. Open sessions and weekly totals stay.
export async function pruneMetrics(db: Database, before: Date) {
	await db.delete(metricMessages).where(lt(metricMessages.sentAt, before));
	await db
		.delete(metricVoiceSessions)
		.where(lt(metricVoiceSessions.endedAt, before));
	await db.delete(metricMemberEvents).where(lt(metricMemberEvents.at, before));
}

// The totals of each week in [from, to), both Mondays, for the sections and,
// under an empty category_id, the server. Voice counts by role for a section
// with roles and by channel for one without. Messages and active count by
// channel. Weeks step by 168 hours, since a day follows the session time
// zone's DST.
const weekTotals = (from: Date, to: Date, sections: Section[]): SQL => sql`
	with weeks as (
		select start, start + interval '168 hours' as stop
		from generate_series(
			${from.toISOString()}::timestamptz,
			${to.toISOString()}::timestamptz - interval '1 second',
			interval '168 hours'
		) as start
	),
	sections as (
		select "categoryId" as category_id, "roleIds" as role_ids
		from jsonb_to_recordset(${JSON.stringify(sections)}::text::jsonb)
			as s("categoryId" text, "roleIds" text[])
	),
	sent as (
		select w.start, m.category_id, m.user_id
		from weeks w
		join ${metricMessages} m on m.sent_at >= w.start and m.sent_at < w.stop
	),
	voice as (
		select w.start, v.category_id, v.role_ids, v.user_id,
			extract(epoch from least(v.ended_at, w.stop) - greatest(v.started_at, w.start)) as seconds
		from weeks w
		join ${metricVoiceSessions} v
			on v.started_at < w.stop and (v.ended_at is null or v.ended_at > w.start)
	),
	activity as (
		select start, category_id, user_id, 1 as message from sent
		union all
		select start, category_id, user_id, 0 from voice
	),
	counted as (
		select start, category_id, sum(message) as messages, count(distinct user_id) as active
		from activity join sections using (category_id)
		group by start, category_id
		union all
		select start, '', sum(message), count(distinct user_id)
		from activity
		group by start
	),
	voiced as (
		select v.start, s.category_id, sum(v.seconds) as seconds, count(distinct v.user_id) as people
		from voice v
		join sections s on case
			when cardinality(s.role_ids) > 0 then v.role_ids && s.role_ids
			else v.category_id = s.category_id
		end
		group by v.start, s.category_id
		union all
		select start, '', sum(seconds), count(distinct user_id)
		from voice
		group by start
	)
	select (start at time zone 'UTC')::date, category_id,
		coalesce(c.messages, 0), coalesce(round(v.seconds), 0),
		coalesce(v.people, 0), coalesce(c.active, 0)
	from counted c full join voiced v using (start, category_id)`;

// Recomputes the weekly totals in [from, to), both Mondays, for the server and
// these sections. A section that is gone keeps its totals.
export function rollUpWeeks(
	db: Database,
	from: Date,
	to: Date,
	sections: Section[],
) {
	const day = (at: Date) => at.toISOString().slice(0, 10);
	return db.transaction(async (tx) => {
		await tx
			.delete(metricWeeks)
			.where(
				and(
					gte(metricWeeks.week, day(from)),
					lt(metricWeeks.week, day(to)),
					inArray(metricWeeks.categoryId, [
						"",
						...sections.map((s) => s.categoryId),
					]),
				),
			);
		await tx.execute(
			sql`insert into ${metricWeeks}
				(week, category_id, messages, voice_seconds, voice_people, active)
				${weekTotals(from, to, sections)}`,
		);
	});
}

const utcDayOf = (at: SQL) =>
	sql`((${at}) at time zone 'UTC')::date - date '1970-01-01'`;

// The days on which each member sent a message or was in voice, over every
// row kept. An open session runs to `now`.
const activeDays = (now: string) => sql`(
	select user_id, jsonb_agg(day) as days
	from (
		select user_id, ${utcDayOf(sql`sent_at`)} as day from ${metricMessages}
		union
		select user_id, generate_series(
			${utcDayOf(sql`started_at`)},
			${utcDayOf(sql`coalesce(ended_at, ${now}::timestamptz) - interval '1 microsecond'`)}
		)
		from ${metricVoiceSessions}
	) as active
	group by user_id
) as a`;

// Seconds in voice in each hour of [from, to), both on the hour.
const voiceHours = (from: string, to: string) => sql`(
	select extract(epoch from hour)::integer / 3600 as hour,
		sum(extract(epoch from least(stop, hour + interval '1 hour') - greatest(start, hour)))::float8 as seconds
	from (
		select greatest(started_at, ${from}::timestamptz) as start,
			least(ended_at, ${to}::timestamptz) as stop
		from ${metricVoiceSessions}
		where started_at < ${to}::timestamptz
			and (ended_at is null or ended_at > ${from}::timestamptz)
	) as s,
	generate_series(
		date_trunc('hour', start, 'UTC'),
		stop - interval '1 microsecond',
		interval '1 hour'
	) as hour
	group by hour
) as v`;

// How long who first joined in [from, to) waited for a reply: from their
// first message to the first later one by someone else that replies to or
// mentions them.
const firstReplies = (from: string, to: string) => sql`(
	with joiners as (
		select user_id, min(at) as joined_at from ${metricMemberEvents}
		where kind = 'join'
		group by user_id
		having min(at) >= ${from}::timestamptz and min(at) < ${to}::timestamptz
	),
	firsts as (
		select user_id, min(sent_at) as sent_at
		from joiners join ${metricMessages} using (user_id)
		where sent_at >= joined_at
		group by user_id
	),
	replies as (
		select f.user_id, min(m.sent_at) - min(f.sent_at) as wait
		from ${metricMessages} m
		cross join unnest(m.addressed_ids) as addressed(user_id)
		join firsts f on f.user_id = addressed.user_id
		where m.user_id <> f.user_id and m.sent_at > f.sent_at
		group by f.user_id
	)
	select count(*)::integer as messaged, count(wait)::integer as replied,
		extract(epoch from percentile_cont(0.5) within group (order by wait))::float8 * 1000 as median_ms
	from firsts left join replies using (user_id)
) as r`;

const readActiveDays = (db: Database, now: number) =>
	db
		.select({
			userId: sql<string>`a.user_id`,
			days: sql<number[]>`a.days`,
		})
		.from(activeDays(new Date(now).toISOString()));

// The rows the Joiners page's figures are built from.
export async function readJoinerRows(db: Database, now: number) {
	const [states, active, events] = await Promise.all([
		db.select().from(metricState),
		readActiveDays(db, now),
		db.select().from(metricMemberEvents),
	]);
	return { state: states[0], active, events };
}

// Everything the Metrics page's report is built from. The raw rows reach back
// as far as the prune keeps them.
export async function readReportRows(
	db: Database,
	now: number,
): Promise<ReportRows> {
	const iso = (at: number) => new Date(at).toISOString();
	const { trend, cohort } = reportWeeks(now);
	const [states, weeks, active, events, voice, [replies]] = await Promise.all([
		db.select().from(metricState),
		db
			.select()
			.from(metricWeeks)
			.where(
				and(
					gte(metricWeeks.week, iso(trend.from).slice(0, 10)),
					lt(metricWeeks.week, iso(trend.to).slice(0, 10)),
				),
			),
		readActiveDays(db, now),
		db.select().from(metricMemberEvents),
		db
			.select({
				hour: sql<number>`v.hour`,
				seconds: sql<number>`v.seconds`,
			})
			.from(voiceHours(iso(trend.from), iso(trend.to))),
		db
			.select({
				messaged: sql<number>`r.messaged`,
				replied: sql<number>`r.replied`,
				medianMs: sql<number | null>`r.median_ms`,
			})
			.from(firstReplies(iso(cohort.from), iso(cohort.to))),
	]);
	if (!replies) throw new Error("the first replies query answered no row");
	return { state: states[0], weeks, active, events, voice, replies };
}
