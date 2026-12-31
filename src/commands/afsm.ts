import { SlashCommandBuilder } from "discord.js";
import { type ServiceHistory, serviceRecordTypes } from "../cavApi.ts";
import { timeSince } from "../time.ts";
import {
	type RosterLookups,
	rosterReport,
	sendMessages,
} from "./rosterReport.ts";
import type { Command } from "./types.ts";

export const departments = [
	"S1",
	"S2",
	"S3",
	"S5",
	"S6",
	"S7",
	"WAG",
	"RTC",
	"RRD",
	"MP",
	"ODS",
	"NCOA",
] as const;
type Department = (typeof departments)[number];

// Words of records that take a member out of the regiment.
const relevantWords = ["ELOA", "Discharge", "Retired"];
// A relevant record that ends service. "Relieved" counts only on a record
// that names the department, and "Returned from ELOA" counts too.
const leaveWords = ["Relieved", ...relevantWords];

// The date a member's wait for an AFSM in `department` counts from at `now`:
// their last AFSM for it, or else the start of their current unbroken service
// in it. Undefined when they are not eligible: that service or that AFSM is
// under a year old.
export function afsmSince(
	history: ServiceHistory,
	department: Department,
	now: Date,
) {
	const events = history.records
		.filter(
			(record) =>
				serviceRecordTypes.has(record.recordType) &&
				[department, ...relevantWords].some((word) =>
					record.recordDetails.includes(word),
				),
		)
		.toSorted((a, b) => a.recordDate.getTime() - b.recordDate.getTime());
	let start: Date | undefined;
	for (const record of events) {
		if (leaveWords.some((word) => record.recordDetails.includes(word)))
			start = undefined;
		else start ??= record.recordDate;
	}

	const yearAgo = new Date(now);
	yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
	if (!start || start >= yearAgo) return undefined;

	const lastAward = history.awards
		.filter(
			(award) =>
				award.awardName === "Armed Forces Service Medal" &&
				award.awardDetails.includes(department),
		)
		.map((award) => award.awardDate)
		.reduce<Date | undefined>(
			(latest, at) => (latest && latest >= at ? latest : at),
			undefined,
		);
	if (lastAward && lastAward >= yearAgo) return undefined;
	return lastAward ?? start;
}

// The messages that answer /afsm for `department` at `now`.
export function afsmReply(
	department: Department,
	now: Date,
	lookups?: RosterLookups,
) {
	return rosterReport(
		{
			department,
			award: "AFSM",
			// A member holding the department as their primary position is excluded.
			candidate: (member) =>
				member.secondaries.some((position) =>
					position.positionTitle.includes(department),
				) && !member.primary.positionTitle.includes(department),
			lines: (_, history) => {
				const since = afsmSince(history, department, now);
				return since
					? [{ at: since.getTime(), detail: `(${timeSince(since, now)})` }]
					: [];
			},
		},
		lookups,
	);
}

export default {
	data: new SlashCommandBuilder()
		.setName("afsm")
		.setDescription(
			"Return any users eligible for AFSM for the chosen department",
		)
		.addStringOption((option) =>
			option
				.setName("department")
				.setDescription("Department to check for AFSM eligibility")
				.setRequired(true)
				.addChoices(...departments.map((name) => ({ name, value: name }))),
		),

	async execute(interaction) {
		await interaction.deferReply();
		const choice = interaction.options.getString("department", true);
		const department = departments.find((name) => name === choice);
		// Discord sends only one of the choices.
		if (!department) throw new Error(`unknown department ${choice}`);
		await sendMessages(interaction, await afsmReply(department, new Date()));
	},
} satisfies Command;
