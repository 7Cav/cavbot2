import { type APIEmbedField, SlashCommandBuilder } from "discord.js";
import {
	getMilpacByDiscordId,
	type LookupMiss,
	type Milpac,
	profileUrl,
	serviceRecordTypes,
} from "../cavApi.ts";
import { months, timeSince } from "../time.ts";
import { cavYellow, failureReplies } from "./replies.ts";
import type { Command } from "./types.ts";

export const milpacNotFound = (userId: string) =>
	`❌ <@${userId}> doesn't have a milpac linked to their Discord account. Double-check that you picked the right user, or ask them to link their Discord on the forums.`;

const rosters: Record<string, string> = {
	ROSTER_TYPE_COMBAT: "Active Duty",
	ROSTER_TYPE_RESERVE: "Reserves",
	ROSTER_TYPE_ELOA: "Extended Leave of Absence",
	ROSTER_TYPE_WALL_OF_HONOR: "Wall of Honor",
	ROSTER_TYPE_ARLINGTON: "Arlington National Cemetery",
	ROSTER_TYPE_PAST_MEMBERS: "Past Members",
};

// 15JAN2023
function dateStamp(at: Date) {
	const day = String(at.getUTCDate()).padStart(2, "0");
	return `${day}${months[at.getUTCMonth()]}${at.getUTCFullYear()}`;
}

const serviceWords = [
	"Retired",
	"ELOA",
	"Discharge",
	"Returned",
	"Enlisted",
	"Reinstated",
];
const leaveWords = ["Retired", "Placed on ELOA", "Discharge"];

// Milliseconds of active service at `now`. A join opens a period and the next
// leave closes it. A join inside an open period changes nothing, and so does
// a leave outside one. A period still open runs to `now`.
export function serviceMs(records: Readonly<Milpac["records"]>, now: Date) {
	const events = records
		.filter(
			(record) =>
				serviceRecordTypes.has(record.recordType) &&
				serviceWords.some((word) => record.recordDetails.includes(word)),
		)
		.map((record) => ({
			at: record.recordDate.getTime(),
			leave: leaveWords.some((word) => record.recordDetails.includes(word)),
		}))
		.sort((a, b) => a.at - b.at);

	let total = 0;
	let openedAt: number | undefined;
	for (const { at, leave } of events) {
		if (!leave) openedAt ??= at;
		else if (openedAt !== undefined) {
			total += at - openedAt;
			openedAt = undefined;
		}
	}
	return openedAt === undefined ? total : total + now.getTime() - openedAt;
}

// The reply to /milpac at `now`, for what the lookup of `userId` found.
export function milpacReply(
	lookup: Milpac | LookupMiss,
	now: Date,
	userId: string,
) {
	// The mention names the member. The client's mention default keeps it from pinging them.
	if (lookup === "not_found") return { content: milpacNotFound(userId) };
	if (typeof lookup === "string") return { content: failureReplies[lookup] };
	const milpac = lookup;

	const promoted = milpac.promotionDate ?? milpac.joinDate;
	const active = new Date(now.getTime() - serviceMs(milpac.records, now));
	const secondaries = milpac.secondaries.map(
		(position) => position.positionTitle,
	);
	const fields: (APIEmbedField | false)[] = [
		{ name: "Username", value: milpac.user.username },
		// Most troopers play on PC and have no console gamertag.
		milpac.consoleGamertag !== "" && {
			name: "Gamertag",
			value: milpac.consoleGamertag,
		},
		{ name: "Roster", value: rosters[milpac.roster] ?? milpac.roster },
		{ name: "Primary Position", value: milpac.primary.positionTitle },
		secondaries.length > 0 && {
			name: "Secondary Positions",
			value: secondaries.join("\n"),
		},
		{
			name: "Rank",
			value: [
				`${milpac.rank.rankFull} (${milpac.rank.rankShort})`,
				`Promoted: ${dateStamp(promoted)}`,
				`Time Since Promotion: ${timeSince(promoted, now)}`,
			].join("\n"),
		},
		{
			name: "Time in Service",
			value: [
				`Initial Enlist Date: ${dateStamp(milpac.joinDate)}`,
				`Time Spent Active: ${timeSince(active, now)}`,
			].join("\n"),
		},
	];
	return {
		embeds: [
			{
				title: `${milpac.rank.rankFull} ${milpac.realName}`,
				url: profileUrl(milpac),
				fields: fields.filter((field) => field !== false),
				color: cavYellow,
				thumbnail: { url: milpac.rank.rankImageUrl },
				image: { url: milpac.uniformUrl },
			},
		],
	};
}

export default {
	data: new SlashCommandBuilder()
		.setName("milpac")
		.setDescription("Return the user's Milpac")
		.addUserOption((option) =>
			option
				.setName("user")
				.setDescription("Username to use for Milpac.")
				.setRequired(true),
		),

	async execute(interaction) {
		await interaction.deferReply();
		const user = interaction.options.getUser("user", true);
		const lookup = await getMilpacByDiscordId(user.id);
		await interaction.editReply(milpacReply(lookup, new Date(), user.id));
	},
} satisfies Command;
