export const months = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(
	" ",
);

// Calendar time from `from` to `to`, as "1 year, 2 months, 3 days".
export function timeSince(from: Date, to: Date) {
	let years = to.getUTCFullYear() - from.getUTCFullYear();
	let monthCount = to.getUTCMonth() - from.getUTCMonth();
	let days = to.getUTCDate() - from.getUTCDate();
	if (days < 0) {
		monthCount--;
		// Day 0 of `to`'s month is the last day of the month before it.
		days += new Date(
			Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 0),
		).getUTCDate();
	}
	if (monthCount < 0) {
		years--;
		monthCount += 12;
	}
	const parts = (
		[
			[years, "year"],
			[monthCount, "month"],
			[days, "day"],
		] as const
	)
		.filter(([count]) => count > 0)
		.map(([count, unit]) => `${count} ${unit}${count === 1 ? "" : "s"}`);
	return parts.join(", ") || "0 days";
}

// 2026-12-16 23:05:09z
export const zuluStamp = (at: Date) =>
	`${at.toISOString().slice(0, 19).replace("T", " ")}z`;

export const dayMs = 86_400_000;
// A day is a UTC calendar date, counted from the epoch.
export const utcDay = (at: Date | number) => Math.floor(+at / dayMs);

// A UTC date and time in `form` as a UTC day, or undefined when it doesn't
// read. The round trip refuses a date such as 2026-02-30, which Date.parse
// moves into March.
export function utcDayOf(text: string, form: RegExp) {
	if (!form.test(text)) return undefined;
	const iso = text.replace(" ", "T");
	const at = Date.parse(iso.length === 10 ? iso : `${iso}Z`);
	if (Number.isNaN(at) || !new Date(at).toISOString().startsWith(iso))
		return undefined;
	return utcDay(at);
}

// A YYYY-MM-DD date, such as an LOA's, as a UTC day.
export const isoDay = (date: string) => utcDayOf(date, /^\d{4}-\d{2}-\d{2}$/);
