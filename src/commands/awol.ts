import {
	AttachmentBuilder,
	escapeMarkdown,
	SlashCommandBuilder,
} from "discord.js";
import {
	getLoas,
	type Loa,
	profileUrl,
	type Roster,
	searchRosterByPosition,
	threadUrl,
} from "../cavApi.ts";
import { db } from "../db/index.ts";
import { log } from "../log.ts";
import { dayMs, isoDay, utcDay, utcDayOf, zuluStamp } from "../time.ts";
import { type Line, listPages, sendPages } from "./pagedList.ts";
import { lookupFailed, noTroopers } from "./replies.ts";
import { rosterUnreadable } from "./rosterReport.ts";
import type { Command } from "./types.ts";

// The forum asks for a post at least once every 7 days.
const requiredDays = 7;
// How far back the API is asked for ended LOAs. It refuses over 365 days,
// and the spare day absorbs a bot clock behind the API's across midnight.
const loaHistoryDays = 364;
// How many days before a trooper's last post a needs-review LOA can be
// posted and still tag their row.
const reviewLookbackDays = 14;

// An LOA as a row reads it. start and end are UTC days, both included.
type Leave = { start: number; end: number; threadId: string };

// Days AWOL: the accountable days, the days after the last post through
// today that no leave covers, past the 7 the forum allows.
export function daysAwol(
	lastPostDay: number,
	today: number,
	leaves: readonly Leave[],
) {
	let accountable = 0;
	for (let day = lastPostDay + 1; day <= today; day++)
		if (!leaves.some((leave) => leave.start <= day && day <= leave.end))
			accountable++;
	return Math.max(0, accountable - requiredDays);
}

// The forum's "2026-05-15 13:04:05", in UTC.
const lastPostDay = (date: string) =>
	utcDayOf(date, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

// The LOAs that count and the needs-review ones, keyed by the Subject's forum
// user ID. A username is never compared, so a rename keeps a trooper's LOAs.
// A needs-review LOA covers none of its days, so a mistyped LOA hides no one.
function loasBySubject(loas: readonly Loa[]) {
	const leaves = new Map<string, Leave[]>();
	const reviews = new Map<string, { posted: number; threadId: string }[]>();
	for (const loa of loas) {
		const id = loa.subject.userId;
		if (loa.state === "LOA_STATE_NEEDS_REVIEW") {
			reviews.set(id, [
				...(reviews.get(id) ?? []),
				{ posted: loa.postDate * 1000, threadId: loa.threadId },
			]);
			continue;
		}
		if (
			!["LOA_STATE_OPEN", "LOA_STATE_UPCOMING", "LOA_STATE_ENDED"].includes(
				loa.state,
			)
		)
			continue;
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
		leaves.set(id, [
			...(leaves.get(id) ?? []),
			{ start, end, threadId: loa.threadId },
		]);
	}
	return { leaves, reviews };
}

export type AwolRow = {
	username: string;
	profileUrl: string;
	daysAwol: number;
	daysSincePost: number;
	// The LOA that includes today. It turns the row's severity to "on LOA".
	loa?: { threadId: string };
	// The latest needs-review LOA posted since 14 days before the last post,
	// which a leader reads before acting on the row.
	review?: { threadId: string };
};

export type AwolReport = {
	position: string;
	rows: AwolRow[];
	// Members whose last post date or profile link didn't read.
	skipped: number;
	// False when the LOAs couldn't be read. Then no LOA days are subtracted
	// and the figures are raw inactivity, and the reply must say so.
	loasRead: boolean;
};

export type AwolLookups = {
	searchRosterByPosition: typeof searchRosterByPosition;
	getLoas: typeof getLoas;
};

// The /awol report for `position` at `now`, or the error reply in its place.
export async function awolReport(
	position: string,
	now: Date,
	lookups: AwolLookups = { searchRosterByPosition, getLoas },
): Promise<AwolReport | string> {
	const [roster, loas] = await Promise.all([
		lookups.searchRosterByPosition(position),
		lookups.getLoas(new Date(+now - loaHistoryDays * dayMs)),
	]);
	if (roster === "unreadable") return rosterUnreadable;
	if (typeof roster === "string") return lookupFailed;
	const members = Object.values(roster.profiles);
	if (members.length === 0) return noTroopers(position);

	const loasRead = typeof loas !== "string";
	if (!loasRead) log.error("awol_loas_unread", { position, miss: loas });
	const { leaves, reviews } = loasBySubject(loasRead ? loas.loas : []);
	const today = utcDay(now);

	let skipped = 0;
	const rows: AwolRow[] = [];
	for (const member of members) {
		if (excluded(member)) continue;
		const { userId, username } = member.user;
		const posted = lastPostDay(member.lastForumPostDate);
		if (posted === undefined) {
			log.error("awol_member_skipped", {
				username,
				last_forum_post_date: member.lastForumPostDate,
			});
			skipped++;
			continue;
		}
		const memberLeaves = leaves.get(userId) ?? [];
		const days = daysAwol(posted, today, memberLeaves);
		if (days === 0) continue;
		const url = profileUrl(member);
		if (!url) {
			log.error("awol_member_skipped", {
				username,
				uniform_url: member.uniformUrl,
			});
			skipped++;
			continue;
		}
		const review = (reviews.get(userId) ?? [])
			.filter((r) => utcDay(r.posted) >= posted - reviewLookbackDays)
			.toSorted((a, b) => b.posted - a.posted)[0];
		const loa = memberLeaves
			.filter((leave) => leave.start <= today && today <= leave.end)
			.toSorted((a, b) => b.end - a.end)[0];
		rows.push({
			username,
			profileUrl: url,
			daysAwol: days,
			daysSincePost: today - posted,
			...(loa && { loa: { threadId: loa.threadId } }),
			...(review && { review: { threadId: review.threadId } }),
		});
	}

	return {
		position,
		// Worst first, then by name so the order is stable.
		rows: rows.toSorted(
			(a, b) => b.daysAwol - a.daysAwol || a.username.localeCompare(b.username),
		),
		skipped,
		loasRead,
	};
}

// The test account and generals are never AWOL.
const excluded = (member: Roster["profiles"][string]) =>
	member.user.username === "Tester.B" ||
	member.rank.rankFull.includes("General");

export const loasSubtracted = "Days AWOL leave out LOA days.";
export const loasUnread =
	"⚠️ LOAs couldn't be read, so NO LOA days were subtracted. Figures are raw inactivity.";
export const allClear = (position: string) =>
	`✅ Nobody in "${escapeMarkdown(position)}" is AWOL.`;
export const skippedNote = (count: number) =>
	`⚠️ Skipped ${count === 1 ? "1 member" : `${count} members`} the bot couldn't check.`;

// The headings a row sorts under, in reply order. An LOA that includes today
// puts a row under "On LOA" whatever its days.
export const tiers = {
	over14: "🔴 Over 14 days",
	over7: "🟠 8 to 14 days",
	under8: "🟡 1 to 7 days",
	onLoa: "⚪ On LOA",
} as const;

const tierOf = (row: AwolRow) =>
	row.loa
		? tiers.onLoa
		: row.daysAwol > 14
			? tiers.over14
			: row.daysAwol > 7
				? tiers.over7
				: tiers.under8;

// A row's LOA tags, each with its thread when the thread ID reads.
const tagsOf = (row: AwolRow) =>
	[
		row.review && { label: "LOA needs review", threadId: row.review.threadId },
		row.loa && { label: "LOA", threadId: row.loa.threadId },
	]
		.filter((entry) => entry !== undefined)
		.map(({ label, threadId }) => ({ label, url: threadUrl(threadId) }));

const figures = (row: AwolRow) =>
	`${row.daysAwol}d · last post ${row.daysSincePost}d`;

function rowText(row: AwolRow) {
	return [
		`[${escapeMarkdown(row.username)}](<${row.profileUrl}>) ${figures(row)}`,
		...tagsOf(row).map(({ label, url }) =>
			url ? `[${label}](<${url}>)` : label,
		),
	].join(" · ");
}

// The rows in tier order. Each tier keeps the rows worst first.
const byTier = (rows: readonly AwolRow[]) =>
	Object.values(tiers).flatMap((heading) =>
		rows
			.filter((row) => tierOf(row) === heading)
			.map((row) => ({ heading, row })),
	);

function footer(report: AwolReport) {
	return [
		`${report.rows.length} flagged.`,
		report.skipped > 0 && skippedNote(report.skipped),
		report.loasRead ? loasSubtracted : loasUnread,
	]
		.filter((part) => part !== false)
		.join(" ");
}

// The text of a report that lists nobody. It never reads as a plain all
// clear when members were skipped or the LOAs couldn't be read.
export const allClearReply = (report: AwolReport) =>
	[
		allClear(report.position),
		report.skipped > 0 && skippedNote(report.skipped),
		!report.loasRead && loasUnread,
	]
		.filter((part) => part !== false)
		.join("\n");

export function awolPages(report: AwolReport) {
	const lines: Line[] = byTier(report.rows).map(({ heading, row }) => ({
		heading: `**${heading}**`,
		text: rowText(row),
	}));
	return listPages(`AWOL: ${report.position}`, lines, footer(report));
}

// The report as the text file force_file_output asks for. Without the byte
// order mark Discord guesses the encoding, and its preview garbles the emoji.
export function awolFile(report: AwolReport, now: Date) {
	const header = [
		`AWOL report for ${report.position}`,
		`Generated ${zuluStamp(now)}`,
		footer(report),
	];
	const body = byTier(report.rows).flatMap(({ heading, row }, i, all) => [
		...(all[i - 1]?.heading === heading ? [] : ["", heading]),
		`${row.username} ${figures(row)}`,
		`  ${row.profileUrl}`,
		...tagsOf(row).map(({ label, url }) =>
			url ? `  ${label}: ${url}` : `  ${label}`,
		),
	]);
	return `\uFEFF${[...header, ...body, ""].join("\n")}`;
}

export default {
	data: new SlashCommandBuilder()
		.setName("awol")
		.setDescription("Return the AWOL users for a position.")
		.addStringOption((option) =>
			option
				.setName("position")
				.setDescription(
					"Position to check for awols. (EX: 2/B/1-7 | Reservist | S1)",
				)
				// The embed title repeats it, and Discord caps a title at 256.
				.setMaxLength(100)
				.setRequired(true),
		)
		.addBooleanOption((option) =>
			option
				.setName("force_file_output")
				.setDescription(
					"Forces the output to be a file instead of an embed. This is useful for large AWOL lists.",
				),
		),

	async execute(interaction) {
		await interaction.deferReply();
		const position = interaction.options.getString("position", true);
		const now = new Date();
		const report = await awolReport(position, now);
		if (typeof report === "string") return interaction.editReply(report);
		if (report.rows.length === 0)
			return interaction.editReply(allClearReply(report));
		if (interaction.options.getBoolean("force_file_output")) {
			const name = `awol_report_${position.replace(/[^\w-]+/g, "-")}.txt`;
			return interaction.editReply({
				content: `AWOL report for ${escapeMarkdown(position)}:`,
				files: [
					new AttachmentBuilder(Buffer.from(awolFile(report, now)), { name }),
				],
			});
		}
		return sendPages(interaction, db, awolPages(report), now);
	},
} satisfies Command;
