import { type ChatInputCommandInteraction, escapeMarkdown } from "discord.js";
import {
	fetchEach,
	getServiceHistory,
	type Roster,
	type ServiceHistory,
	searchRosterByPosition,
} from "../cavApi.ts";
import { log } from "../log.ts";
import { lookupFailed, profileLink } from "./replies.ts";

export type RosterMember = Roster["profiles"][string];

// A report on the members of a department who are due an award.
export type Report = {
	department: string;
	award: string;
	// Whether to check a roster member. Only those checked are fetched.
	candidate(member: RosterMember): boolean;
	// What follows the member's name on each line, with the time the line
	// sorts by, oldest first. None when the member is not eligible.
	lines(
		member: RosterMember,
		history: ServiceHistory,
	): { at: number; detail: string }[];
};

export type RosterLookups = {
	searchRosterByPosition: typeof searchRosterByPosition;
	getServiceHistory: typeof getServiceHistory;
};

// The reports read milpac records typed by hand, so their answer can be wrong.
export const disclaimer =
	"⚠️ This command cannot be made completely accurate. Please check the output carefully.";
export const rosterUnreadable =
	"❌ The 7Cav API sent a roster the bot can't read, so it can't check it.";
export const emptyRoster = (department: string) =>
	`❌ The 7Cav API sent an empty ${department} roster. A department always has members, so try again in a few minutes.`;
export const eligibleHeading = (report: Pick<Report, "department" | "award">) =>
	`The following ${report.department} members are eligible for ${report.award}:`;
export const noneEligible = (report: Pick<Report, "department" | "award">) =>
	`No ${report.department} members found eligible for ${report.award}`;
export const skipped = (count: number) =>
	`⚠️ Skipped ${count === 1 ? "1 member" : `${count} members`} the bot couldn't check:`;

const messageLimit = 2000;

// Packs lines into as few messages as Discord's limit allows, keeping each
// line whole.
function toMessages(lines: readonly string[]) {
	const messages: string[] = [];
	for (const line of lines) {
		const last = messages.at(-1);
		if (last !== undefined && last.length + 1 + line.length <= messageLimit)
			messages[messages.length - 1] = `${last}\n${line}`;
		else messages.push(line);
	}
	return messages;
}

// The messages that answer `report`. A member whose milpac can't be read, or
// who is eligible but has no profile to link, is skipped and named.
export async function rosterReport(
	report: Report,
	lookups: RosterLookups = { searchRosterByPosition, getServiceHistory },
) {
	const { department } = report;
	const roster = await lookups.searchRosterByPosition(department);
	if (roster === "unreadable") return [rosterUnreadable];
	// A search that matches no one gets an empty roster, so a 404 is a fault too.
	if (typeof roster === "string") return [lookupFailed];
	const members = Object.values(roster.profiles);
	if (members.length === 0) {
		log.error("roster_empty", { department });
		return [emptyRoster(department)];
	}

	const candidates = members.filter(report.candidate);
	const checked = await fetchEach(candidates, async (member) => {
		const { username } = member.user;
		const history = await lookups.getServiceHistory(username);
		if (typeof history === "string") {
			log.error("roster_member_skipped", {
				department,
				username,
				miss: history,
			});
			return username;
		}
		const lines = report.lines(member, history);
		if (lines.length === 0) return [];
		const link = profileLink(member, username);
		if (!link) {
			log.error("roster_member_skipped", {
				department,
				username,
				uniformUrl: member.uniformUrl,
			});
			return username;
		}
		return lines.map(({ at, detail }) => ({ at, text: `${link} ${detail}` }));
	});

	const lines = checked
		.filter((result) => typeof result !== "string")
		.flat()
		.toSorted((a, b) => a.at - b.at)
		.map((line) => line.text);
	const skippedNames = checked.filter((result) => typeof result === "string");
	return toMessages([
		disclaimer,
		lines.length > 0 ? eligibleHeading(report) : noneEligible(report),
		...lines,
		// A name to a line, so a long list of them still splits.
		...(skippedNames.length > 0
			? [
					skipped(skippedNames.length),
					...skippedNames.map((name) => escapeMarkdown(name)),
				]
			: []),
	]);
}

// Fills the deferred reply with the first message and follows it with the rest.
export async function sendMessages(
	interaction: ChatInputCommandInteraction,
	messages: readonly string[],
) {
	for (const [i, message] of messages.entries())
		await (i === 0
			? interaction.editReply(message)
			: interaction.followUp(message));
}
