import { useSuspenseQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { type MetricsReport, metricsQuery } from "./api.ts";
import { Block, monthYear, PageTitle, zulu } from "./console.tsx";
import {
	Funnel,
	number,
	percent,
	Spark,
	shown,
	slotLabel,
	Tips,
	Trend,
	VoiceByHour,
	weekLabel,
} from "./metricsCharts.tsx";

// The Metrics page (GLOSSARY.md): the server's Discord activity in group
// totals. A null figure has not been counted for long enough, and reads "-".
export function Metrics() {
	const { data: report } = useSuspenseQuery(metricsQuery);
	const { week, since, months } = report;
	// The oldest month's returned members look back the furthest, so every
	// figure is known once they are.
	const counting = months[0]?.returned === null;
	const start = since
		? ` Counting since ${zulu(new Date(since))}. A figure reads - until enough has been counted.`
		: " Counting has not started yet.";
	return (
		<Tips>
			<PageTitle
				title="Metrics"
				desc={`${weekLabel(week).span}, in Zulu. Changes are against the 4 weeks before.${counting ? start : ""}`}
			/>
			<Summary report={report} />
			<div className="mx-page">
				<Sections report={report} />
				<div>
					<Block title="Active over 28 days">
						<div className="block-row">
							<Trend series={report.active28Trend} monday={week} />
						</div>
					</Block>
					<Block title="People in voice by hour, 12 weeks">
						<div className="block-row">
							<VoiceByHour slots={report.voiceByHour} />
						</div>
					</Block>
					<NewMembers cohort={report.cohort} />
					<Months months={months} />
				</div>
			</div>
		</Tips>
	);
}

const change = (by: number) => `${by > 0 ? "+" : ""}${by}%`;

function wait(ms: number) {
	const minutes = Math.round(ms / 60_000);
	return minutes < 60 ? `${minutes} min` : `${number(ms / 3_600_000)} h`;
}

function Summary({ report }: { report: MetricsReport }) {
	const { summary: s, server, cohort } = report;
	const { voiceHours } = server;
	const stats: [label: string, value: string, detail: string | null][] = [
		[
			"Active, 28 days",
			shown(s.active28),
			s.active28Change === null
				? null
				: `${change(s.active28Change)} on the 28 days before`,
		],
		[
			"Active, 7 days",
			shown(s.active7),
			s.active7 !== null && s.active28
				? `${percent(s.active7 / s.active28)} of 28-day active`
				: null,
		],
		[
			"Voice hours, week",
			shown(voiceHours.value),
			voiceHours.change === null
				? null
				: `${change(voiceHours.change)} on the 4 weeks before`,
		],
		[
			"Voice peak",
			shown(s.voicePeak?.average),
			s.voicePeak && slotLabel(s.voicePeak.slot),
		],
		[
			"Joined, 4 weeks",
			shown(s.joined),
			s.leftShare === null ? null : `${percent(s.leftShare)} left within 24 h`,
		],
		[
			"Talked within 7 days",
			shown(s.talkedShare, percent),
			s.talkedShare === null ? null : "of joiners who stayed",
		],
		[
			"Median first reply",
			shown(cohort?.medianMs, wait),
			cohort?.replied
				? `to ${number(cohort.replied)} who joined 5 to 8 weeks ago`
				: null,
		],
	];
	return (
		<Block>
			<dl className="mx-stats">
				{stats.map(([label, value, detail]) => (
					<div key={label}>
						<dt>{label}</dt>
						<dd className="mx-value">{value}</dd>
						{detail && <dd>{detail}</dd>}
					</div>
				))}
			</dl>
		</Block>
	);
}

type Row = MetricsReport["server"];
const measures = [
	["messages", "Messages"],
	["voiceHours", "Voice hours"],
	["active", "Active"],
	["hoursEach", "Hours each"],
] as const;
type Measure = (typeof measures)[number][0];

const hasMoved = (row: Row) => measures.some(([key]) => row[key].moved);

function Sections({ report }: { report: MetricsReport }) {
	const { sections, server, week } = report;
	const [movedOnly, setMovedOnly] = useState(false);
	// Undefined is Discord's category order, as the server sent it.
	const [sort, setSort] = useState<{ key: Measure; down: boolean }>();
	const moved = sections.filter(hasMoved);
	const listed = movedOnly ? moved : sections;
	// An unknown figure is last in either direction.
	const value = (row: Row) =>
		(sort && row[sort.key].value) ??
		(sort?.down ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY);
	const rows = sort
		? listed.toSorted((a, b) =>
				// Equal first, since two unknown values subtract to NaN.
				value(a) === value(b)
					? 0
					: (value(b) - value(a)) * (sort.down ? 1 : -1),
			)
		: listed;

	const filter = (only: boolean, label: string, count: number) => (
		<button
			type="button"
			aria-pressed={movedOnly === only}
			onClick={() => setMovedOnly(only)}
		>
			{label} <span className="ct">{count}</span>
		</button>
	);

	return (
		<Block title="Sections">
			<div className="block-row filters">
				{filter(false, "All", sections.length)}
				{filter(true, "Moved 30% or more", moved.length)}
			</div>
			<div className="scroll">
				<table className="mx-table">
					<thead>
						<tr>
							<th>
								<button type="button" onClick={() => setSort(undefined)}>
									Section
								</button>
							</th>
							{measures.map(([key, label]) => {
								const down = sort?.key === key ? sort.down : undefined;
								return (
									<th
										key={key}
										colSpan={2}
										className="num"
										aria-sort={
											down === undefined
												? undefined
												: down
													? "descending"
													: "ascending"
										}
									>
										<button
											type="button"
											onClick={() => setSort({ key, down: !down })}
										>
											{label}
											{down !== undefined && (
												<span aria-hidden>{down ? " ▾" : " ▴"}</span>
											)}
										</button>
									</th>
								);
							})}
							<th>Active, 12 weeks</th>
						</tr>
					</thead>
					<tbody>
						{!movedOnly && (
							<SectionRow row={server} week={week} className="mx-server" />
						)}
						{rows.map((row) => (
							<SectionRow key={row.categoryId} row={row} week={week} />
						))}
					</tbody>
				</table>
			</div>
			{!listed.length && (
				<div className="block-row">
					{movedOnly
						? "No section moved 30% or more."
						: "The server has no channel categories."}
				</div>
			)}
		</Block>
	);
}

function SectionRow({
	row,
	week,
	className,
}: {
	row: Row;
	week: string;
	className?: string;
}) {
	const cells: ReactNode[] = measures.flatMap(([key]) => {
		const figure = row[key];
		return [
			<td key={key} className="num">
				{shown(figure.value)}
			</td>,
			<td
				key={`${key} change`}
				className={figure.moved ? "num mx-moved" : "num mx-change"}
			>
				{shown(figure.change, change)}
			</td>,
		];
	});
	return (
		<tr className={className}>
			<th scope="row">{row.name}</th>
			{cells}
			<td>
				<Spark
					series={row.trend}
					monday={week}
					label="Active people in each week"
					unit="active"
				/>
			</td>
		</tr>
	);
}

function NewMembers({ cohort }: { cohort: MetricsReport["cohort"] }) {
	const steps = [
		["Joined", cohort?.joined],
		["Stayed past 24 h", cohort?.stayed],
		["Talked within 7 days", cohort?.talked],
		["Active at 30 days", cohort?.active30],
	] as const;
	return (
		<Block title="New members, joined 5 to 8 weeks ago">
			<Funnel steps={steps} />
			<div className="block-row mx-note">
				Talked: sent a message or was in voice.
			</div>
		</Block>
	);
}

function Months({ months }: { months: MetricsReport["months"] }) {
	return (
		<Block title="Monthly change">
			<table className="mx-table">
				<thead>
					<tr>
						<th>Month</th>
						<th className="num">New</th>
						<th className="num">Returned</th>
						<th className="num">Went quiet</th>
					</tr>
				</thead>
				<tbody>
					{months.map((m) => (
						<tr key={m.month}>
							<th scope="row">{monthYear(new Date(m.month))}</th>
							<td className="num">{shown(m.joined)}</td>
							<td className="num">{shown(m.returned)}</td>
							<td className="num">{shown(m.wentQuiet)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<div className="block-row mx-note">
				Went quiet: active the month before, not active this month. Returned: no
				activity for 60 days or more, then active.
			</div>
		</Block>
	);
}
