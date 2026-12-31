import { SlashCommandBuilder } from "discord.js";
import type { ServiceHistory } from "../cavApi.ts";
import { timeSince } from "../time.ts";
import {
	type RosterLookups,
	type RosterMember,
	rosterReport,
	sendMessages,
} from "./rosterReport.ts";
import type { Command } from "./types.ts";

export const noAssignment = "⚠️ No matching assignment record found";

const assignmentTypes = new Set([
	"RECORD_TYPE_ASSIGNMENT",
	"RECORD_TYPE_TRANSFER",
]);

// Lower case, one space between words, and no plural s, so the title
// "S6 IT Specialists" matches the record "Assigned s6 it specialist".
function normalize(text: string) {
	return text
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean)
		.map((word) => word.replace(/s$/, ""))
		.join(" ");
}

// The date of the latest assignment or transfer record that names `title`.
function assignedOn(title: string, records: ServiceHistory["records"]) {
	const position = normalize(title);
	const times = records
		.filter(
			(record) =>
				assignmentTypes.has(record.recordType) &&
				normalize(record.recordDetails).includes(position),
		)
		.map((record) => record.recordDate.getTime());
	return times.length > 0 ? new Date(Math.max(...times)) : undefined;
}

function itTitles(member: RosterMember) {
	return [member.primary, ...member.secondaries]
		.map((position) => position.positionTitle)
		.filter((title) => title.includes("IT") && title.includes("S6"));
}

// The messages that answer /s6-it-check at `now`: each S6 member who has held
// an IT position for six months or more, a line for each such position. A
// position no record dates is listed too, last.
export function s6ItCheckReply(now: Date, lookups?: RosterLookups) {
	const cutoff = new Date(now);
	cutoff.setUTCMonth(cutoff.getUTCMonth() - 6);
	return rosterReport(
		{
			department: "S6",
			award: "Full Status",
			candidate: (member) => itTitles(member).length > 0,
			lines: (member, history) =>
				itTitles(member).flatMap((title) => {
					const since = assignedOn(title, history.records);
					if (since && since >= cutoff) return [];
					return {
						at: since?.getTime() ?? Number.MAX_SAFE_INTEGER,
						detail: `(${title}) - ${since ? timeSince(since, now) : noAssignment}`,
					};
				}),
		},
		lookups,
	);
}

export default {
	data: new SlashCommandBuilder()
		.setName("s6-it-check")
		.setDescription("Return S6 IT Members eligible for full status"),

	async execute(interaction) {
		await interaction.deferReply();
		await sendMessages(interaction, await s6ItCheckReply(new Date()));
	},
} satisfies Command;
