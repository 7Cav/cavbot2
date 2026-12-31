import { escapeMarkdown, SlashCommandBuilder } from "discord.js";
import {
	getCurrentLoas,
	profileUrl,
	searchRosterByPosition,
	threadUrl,
} from "../cavApi.ts";
import { db } from "../db/index.ts";
import { log } from "../log.ts";
import { dayMs, isoDay } from "../time.ts";
import { type Line, listPages, sendPages } from "./pagedList.ts";
import { lookupFailed, noTroopers } from "./replies.ts";
import { rosterUnreadable } from "./rosterReport.ts";
import type { Command } from "./types.ts";

// What a needs-review LOA's line says is wrong with it, for each rule the
// 7Cav API names.
const reviewProblems = new Map([
	["LOA_REVIEW_REASON_DATES_UNREADABLE", "dates can't be read"],
	["LOA_REVIEW_REASON_END_BEFORE_START", "ends before it starts"],
	["LOA_REVIEW_REASON_TOO_LONG", "runs more than 14 days"],
]);
// A rule with no phrase, such as one the API added since, still lists the
// LOA, and the leader reads its thread.
export const otherRule = "can't be taken as written";

// It replaces the whole list, so a failed read never reads as nobody on leave.
export const loasUnavailable =
	"❌ LOAs couldn't be read from the 7Cav API, so they can't be listed right now. Try again in a few minutes.";

// A member's LOA. profileUrl is undefined when their uniform URL names no
// milpac, and then the line names them unlinked.
type Listed = { username: string; profileUrl?: string; threadId: string };
// start and end are UTC days, both included.
export type Leave = Listed & { start: number; end: number };
export type Review = Listed & { problem: string };

export type LoaReport = {
	position: string;
	// Soonest end first.
	active: Leave[];
	// Soonest start first.
	upcoming: Leave[];
	// In the API's order.
	reviews: Review[];
};

export type LoaLookups = {
	searchRosterByPosition: typeof searchRosterByPosition;
	getCurrentLoas: typeof getCurrentLoas;
};

// The /loa report for `position`, or the error reply in its place. Each LOA
// goes to the member whose forum user ID is its Subject's. A username is
// never compared, so an LOA filed by someone else or before a rename is
// still listed for its Subject.
export async function loaReport(
	position: string,
	lookups: LoaLookups = { searchRosterByPosition, getCurrentLoas },
): Promise<LoaReport | string> {
	// Both calls start at once, but a roster error answers without waiting
	// on the LOA call.
	const loasCall = lookups.getCurrentLoas();
	const roster = await lookups.searchRosterByPosition(position);
	if (roster === "unreadable") return rosterUnreadable;
	if (typeof roster === "string") return lookupFailed;
	const members = new Map(
		Object.values(roster.profiles).map((m) => [m.user.userId, m]),
	);
	if (members.size === 0) return noTroopers(position);
	const loas = await loasCall;
	if (typeof loas === "string") {
		log.error("loa_loas_unread", { position, miss: loas });
		return loasUnavailable;
	}

	const report: LoaReport = { position, active: [], upcoming: [], reviews: [] };
	for (const loa of loas.loas) {
		const member = members.get(loa.subject.userId);
		if (!member) continue;
		const url = profileUrl(member);
		if (!url)
			log.error("loa_member_unlinked", {
				username: member.user.username,
				uniform_url: member.uniformUrl,
			});
		const listed = {
			username: member.user.username,
			...(url && { profileUrl: url }),
			threadId: loa.threadId,
		};
		if (loa.state === "LOA_STATE_NEEDS_REVIEW") {
			const problem = reviewProblems.get(loa.reviewReason) ?? otherRule;
			report.reviews.push({ ...listed, problem });
			continue;
		}
		const list =
			loa.state === "LOA_STATE_OPEN"
				? report.active
				: loa.state === "LOA_STATE_UPCOMING"
					? report.upcoming
					: undefined;
		if (!list) continue;
		const start = isoDay(loa.startDate);
		const end = isoDay(loa.endDate);
		if (start === undefined || end === undefined) {
			log.warn("loa_skipped", {
				thread_id: loa.threadId,
				start: loa.startDate,
				end: loa.endDate,
			});
			continue;
		}
		list.push({ ...listed, start, end });
	}
	report.active.sort((a, b) => a.end - b.end);
	report.upcoming.sort((a, b) => a.start - b.start);
	return report;
}

export const noLoas = (position: string) =>
	`No active, upcoming or needs-review LOAs found for "${escapeMarkdown(position)}".`;

export const headings = {
	active: "🟢 Active",
	upcoming: "🔵 Upcoming",
	reviews: "🟠 Needs review",
} as const;

// "May 18", with the year added when it isn't `now`'s.
function dateOf(day: number, now: Date) {
	const date = new Date(day * dayMs);
	return date.toLocaleDateString("en-US", {
		timeZone: "UTC",
		month: "short",
		day: "numeric",
		...(date.getUTCFullYear() !== now.getUTCFullYear() && {
			year: "numeric",
		}),
	});
}

// The member linked to their profile and the LOA's thread, each linked only
// when its address is known.
function lineOf(listed: Listed, detail: string) {
	const name = escapeMarkdown(listed.username);
	const thread = threadUrl(listed.threadId);
	return [
		listed.profileUrl ? `[${name}](<${listed.profileUrl}>)` : name,
		detail,
		...(thread ? [`[Thread](<${thread}>)`] : []),
	].join(" · ");
}

export function loaPages(report: LoaReport, now: Date) {
	const leaves = (heading: string, list: Leave[]) =>
		list.map((leave) => ({
			heading: `**${heading}**`,
			text: lineOf(
				leave,
				`${dateOf(leave.start, now)} → ${dateOf(leave.end, now)}`,
			),
		}));
	const lines: Line[] = [
		...leaves(headings.active, report.active),
		...leaves(headings.upcoming, report.upcoming),
		...report.reviews.map((review) => ({
			heading: `**${headings.reviews}**`,
			text: lineOf(review, review.problem),
		})),
	];
	const footer = `${report.active.length} active. ${report.upcoming.length} upcoming. ${report.reviews.length} needs review.`;
	return listPages(`LOAs: ${report.position}`, lines, footer);
}

export default {
	data: new SlashCommandBuilder()
		.setName("loa")
		.setDescription(
			"Show active, upcoming and needs-review LOAs for a position.",
		)
		.addStringOption((option) =>
			option
				.setName("position")
				.setDescription(
					"Position to check for LOAs. (EX: 2/B/1-7 | Reservist | S1)",
				)
				// The embed title repeats it, and Discord caps a title at 256.
				.setMaxLength(100)
				.setRequired(true),
		),

	async execute(interaction) {
		await interaction.deferReply();
		const position = interaction.options.getString("position", true);
		const now = new Date();
		const report = await loaReport(position);
		if (typeof report === "string") return interaction.editReply(report);
		const { active, upcoming, reviews } = report;
		if (active.length + upcoming.length + reviews.length === 0)
			return interaction.editReply(noLoas(position));
		return sendPages(interaction, db, loaPages(report, now), now);
	},
} satisfies Command;
