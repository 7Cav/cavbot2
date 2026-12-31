import { Tooltip, VisuallyHidden } from "@mantine/core";
import { type PointerEvent, type ReactNode, useState } from "react";
import { monthYear } from "./console.tsx";

// The charts of the Metrics and Joiners pages.

const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const pad = (hour: number) => String(hour).padStart(2, "0");

// An hour of the week as the server counts them, from Monday 0000z.
export const slotLabel = (slot: number) =>
	`${days[Math.floor(slot / 24)]} ${pad(slot % 24)}00z`;

// A count in full, and a figure under 10 to one decimal.
export const number = (n: number) =>
	(n < 10 ? Math.round(n * 10) / 10 : Math.round(n)).toLocaleString("en-US");

// A figure not counted for long enough reads "-".
export const shown = (value: number | null | undefined, format = number) =>
	value === null || value === undefined ? "-" : format(value);

export const percent = (share: number) => `${Math.round(share * 100)}%`;

// Shows the data-tip of whatever the pointer is on inside it.
export function Tips({ children }: { children: ReactNode }) {
	const [tip, setTip] = useState<string>();
	const find = (e: PointerEvent) =>
		setTip(
			(e.target instanceof Element &&
				e.target.closest("[data-tip]")?.getAttribute("data-tip")) ||
				undefined,
		);
	return (
		<Tooltip.Floating label={tip} disabled={!tip} className="mx-tip">
			<div onPointerOver={find}>{children}</div>
		</Tooltip.Floating>
	);
}

const dayMs = 86_400_000;

// The week `back` weeks before the one starting `monday`, by its Sunday, such
// as 13 Dec 2026, and by both its ends, such as 7 Dec to 13 Dec 2026.
export function weekLabel(monday: string, back = 0) {
	const start = Date.parse(monday) - back * 7 * dayMs;
	const label = (at: number) => {
		const date = new Date(at);
		return `${date.getUTCDate()} ${monthYear(date)}`;
	};
	const end = label(start + 6 * dayMs);
	return { end, span: `${label(start).slice(0, -5)} to ${end}` };
}

// Each week's count that is known, with its place in the series.
const points = (series: (number | null)[]) =>
	series.flatMap((value, i) => (value === null ? [] : [{ value, i }]));
const line = (at: { x: number; y: number }[]) =>
	at.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

// One count for each week, the last week `monday`'s. A week's tip reads its
// count, then the unit.
export function Spark({
	series,
	monday,
	label,
	unit,
}: {
	series: (number | null)[];
	monday: string;
	label: string;
	unit: string;
}) {
	const known = points(series);
	const values = known.map((p) => p.value);
	const low = Math.min(...values);
	const range = Math.max(...values) - low;
	const step = 76 / (series.length - 1);
	const at = known.map(({ value, i }) => ({
		i,
		value,
		x: 3 + i * step,
		y: range ? 19 - ((value - low) / range) * 16 : 11,
	}));
	const last = at.at(-1);
	return (
		<svg
			className="mx-spark"
			width="84"
			height="22"
			role="img"
			aria-label={`${label}: ${series.map((v) => v ?? "-").join(", ")}`}
		>
			{last ? (
				<>
					<polyline points={line(at)} />
					<circle cx={last.x} cy={last.y} r="2.5" />
				</>
			) : (
				<line x1="0" x2="84" y1="11" y2="11" />
			)}
			{at.map(({ i, value, x }) => (
				<rect
					key={i}
					className="mx-hit"
					x={x - step / 2}
					width={step}
					height="22"
					data-tip={`${number(value)} ${unit}, ${weekLabel(monday, series.length - 1 - i).span}`}
				/>
			))}
		</svg>
	);
}

// The largest round step that puts two or more lines between low and high.
function ticks(low: number, high: number) {
	const size = 10 ** Math.floor(Math.log10(high - low));
	for (const step of [5, 2, 1, 0.5, 0.2].map((n) => n * size)) {
		const first = Math.ceil(low / step);
		const count = Math.floor(high / step) - first + 1;
		if (count >= 2)
			return Array.from({ length: count }, (_, i) => (first + i) * step);
	}
	return [];
}

// Active people over the 28 days to the end of each week.
export function Trend({
	series,
	monday,
}: {
	series: (number | null)[];
	monday: string;
}) {
	const left = 44;
	const right = 394;
	const floor = 120;
	const step = (right - left) / (series.length - 1);
	const x = (i: number) => left + i * step;
	const known = points(series);
	const values = known.map((p) => p.value);
	const low = Math.min(...values) * 0.9;
	const high = Math.max(...values, 1) * 1.08;
	const y = (value: number) =>
		floor - ((value - low) / (high - low)) * (floor - 6);
	const at = known.map(({ value, i }) => ({ i, value, x: x(i), y: y(value) }));
	const last = at.at(-1);
	const end = (i: number) => weekLabel(monday, series.length - 1 - i).end;
	return (
		<svg
			className="mx-chart"
			viewBox="0 0 400 140"
			role="img"
			aria-label={`Active people over the 28 days to the end of each week: ${series.map((v) => v ?? "-").join(", ")}`}
		>
			<line className="mx-axis" x1={left} x2={right} y1={floor} y2={floor} />
			{last ? (
				<>
					{ticks(low, high).map((value) => (
						<g key={value}>
							<line
								className="mx-grid"
								x1={left}
								x2={right}
								y1={y(value)}
								y2={y(value)}
							/>
							<text x={left - 6} y={y(value)} dy="4" textAnchor="end">
								{number(value)}
							</text>
						</g>
					))}
					<polyline className="mx-line" points={line(at)} />
					<circle className="mx-last" cx={last.x} cy={last.y} r="4" />
				</>
			) : (
				<text x="220" y={floor / 2} textAnchor="middle">
					No data yet
				</text>
			)}
			{at.map(({ i, value, x }) => (
				<g key={i} className="mx-week">
					<line x1={x} x2={x} y1="0" y2={floor} />
					<rect
						className="mx-hit"
						x={x - step / 2}
						width={step}
						height={floor}
						data-tip={`${number(value)} active, 28 days to ${end(i)}`}
					/>
				</g>
			))}
			<text x={left} y={floor + 16}>
				{end(0)}
			</text>
			<text x={right} y={floor + 16} textAnchor="end">
				{end(series.length - 1)}
			</text>
		</svg>
	);
}

const hours = Array.from({ length: 24 }, (_, hour) => hour);

// Average people in voice for each hour of the week, from Monday 0000z. A
// table, so a screen reader reads the figures the shades stand for.
export function VoiceByHour({ slots }: { slots: (number | null)[] }) {
	const peak = Math.max(0, ...slots.map((v) => v ?? 0));
	return (
		<table className="mx-voice">
			<tbody>
				{days.map((day, d) => (
					<tr key={day}>
						<th scope="row">{day}</th>
						{hours.map((hour) => {
							const slot = d * 24 + hour;
							const value = slots[slot] ?? null;
							const shade = peak ? (value ?? 0) / peak : 0;
							return (
								<td
									key={hour}
									className={value === null ? "mx-none" : undefined}
									style={
										value === null
											? undefined
											: {
													background: `color-mix(in srgb, var(--gold) ${Math.round(8 + 92 * shade)}%, transparent)`,
												}
									}
									data-tip={
										value === null
											? `No data yet, ${slotLabel(slot)}`
											: `${number(value)} in voice, ${slotLabel(slot)}`
									}
								>
									<VisuallyHidden>
										{value === null ? "no data yet" : number(value)}
									</VisuallyHidden>
								</td>
							);
						})}
					</tr>
				))}
			</tbody>
			<tfoot>
				<tr>
					<td />
					{hours.map((hour) => (
						<th key={hour} scope="col">
							{hour % 6 === 0 || hour === 23 ? (
								<span>{pad(hour)}z</span>
							) : (
								<VisuallyHidden>{pad(hour)}z</VisuallyHidden>
							)}
						</th>
					))}
				</tr>
			</tfoot>
		</table>
	);
}

// Steps that each count some of the one before, with their share of the first.
export function Funnel({
	steps,
}: {
	steps: readonly (readonly [
		label: string,
		count: number | null | undefined,
	])[];
}) {
	const all = steps[0]?.[1];
	return (
		<table className="mx-table mx-funnel">
			<tbody>
				{steps.map(([label, count]) => {
					const share = all && typeof count === "number" ? count / all : null;
					return (
						<tr key={label}>
							<th scope="row">{label}</th>
							<td className="num">{shown(count)}</td>
							<td className="num">{shown(share, percent)}</td>
							<td>
								<div
									className="mx-bar"
									style={{ width: percent(share ?? 0) }}
								/>
							</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}
