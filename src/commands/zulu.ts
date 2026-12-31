import {
	type InteractionReplyOptions,
	MessageFlags,
	SlashCommandBuilder,
} from "discord.js";
import { months } from "../time.ts";
import type { Command } from "./types.ts";

export const dateNeedsTime =
	"❌ Invalid arguments; a date needs a time (HHMM, e.g. 2300)";
export const invalidDate = "❌ Invalid date; must be DDMMMYY (e.g. 01MAY26)";
export const invalidTime =
	"❌ Invalid time; must be HHMM in Zulu (e.g. 2300 or 2300z)";

const day = 24 * 60 * 60 * 1000;

// Midnight of a DDMMMYY date in 20xx, as epoch ms. 31FEB26 is refused, not rolled into March.
function parseDate(text: string) {
	const [, dd, mmm, yy] = /^(\d{1,2})([a-z]{3})(\d{2})$/i.exec(text) ?? [];
	const month = months.indexOf(mmm?.toUpperCase() ?? "");
	const midnight = new Date(Date.UTC(2000 + Number(yy), month, Number(dd)));
	return month >= 0 && midnight.getUTCDate() === Number(dd)
		? midnight.getTime()
		: undefined;
}

// An HHMM time as ms since midnight. Members often add the z suffix, so it is accepted.
function parseTime(text: string) {
	const [, hh, mm] = /^(\d{2})(\d{2})z?$/i.exec(text) ?? [];
	const hours = Number(hh);
	const minutes = Number(mm);
	return hours <= 23 && minutes <= 59
		? (hours * 60 + minutes) * 60 * 1000
		: undefined;
}

// 04AUG26
function dateStamp(at: Date) {
	const iso = at.toISOString();
	return `${iso.slice(8, 10)}${months[at.getUTCMonth()]}${iso.slice(2, 4)}`;
}

// The reply to /zulu at `now`. With a time and no date, the time is its next
// occurrence. A given date is used as is, even one in the past.
export function zuluReply(
	now: Date,
	time: string | null,
	date: string | null,
): InteractionReplyOptions {
	if (time === null) {
		if (date !== null)
			return { content: dateNeedsTime, flags: MessageFlags.Ephemeral };
		const clock = now.toISOString().slice(11, 19);
		return {
			content: `The current Zulu time is: ${clock} ${dateStamp(now)}`,
		};
	}

	const midnight =
		date === null ? now.getTime() - (now.getTime() % day) : parseDate(date);
	if (midnight === undefined)
		return { content: invalidDate, flags: MessageFlags.Ephemeral };
	const offset = parseTime(time);
	if (offset === undefined)
		return { content: invalidTime, flags: MessageFlags.Ephemeral };

	let instant = midnight + offset;
	if (date === null && instant <= now.getTime()) instant += day;
	const at = new Date(instant);
	const hhmm = at.toISOString().slice(11, 16).replace(":", "");
	const epoch = instant / 1000;
	// The f token carries a date: 2300Z is the same day in CDT but the next in AEST.
	return {
		content: `${hhmm}Z ${dateStamp(at)} is <t:${epoch}:f> local (<t:${epoch}:R>)`,
	};
}

export default {
	data: new SlashCommandBuilder()
		.setName("zulu")
		.setDescription(
			"Current Zulu time, or a given Zulu time in your local time",
		)
		.addStringOption((option) =>
			option.setName("time").setDescription("Zulu time (HHMM, e.g. 2300)"),
		)
		.addStringOption((option) =>
			option
				.setName("date")
				.setDescription("Zulu date (DDMMMYY, e.g. 01MAY26)"),
		),

	async execute(interaction) {
		await interaction.reply(
			zuluReply(
				new Date(),
				interaction.options.getString("time"),
				interaction.options.getString("date"),
			),
		);
	},
} satisfies Command;
