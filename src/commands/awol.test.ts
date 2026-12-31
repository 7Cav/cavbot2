import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { Loa, LookupMiss, Roster } from "../cavApi.ts";
import {
	type AwolLookups,
	type AwolReport,
	type AwolRow,
	allClear,
	allClearReply,
	awolFile,
	awolPages,
	awolReport,
	daysAwol,
	loasUnread,
	skippedNote,
	tiers,
} from "./awol.ts";
import { lookupFailed, noTroopers } from "./replies.ts";
import { rosterUnreadable } from "./rosterReport.ts";

// UTC day numbers, so a leave reads as dates.
const d = (date: string) => Date.parse(date) / 86_400_000;
const leave = (start: string, end: string) => ({
	start: d(start),
	end: d(end),
	threadId: "1",
});

describe("daysAwol", () => {
	const post = d("2026-01-01");
	for (const [name, today, leaves, want] of [
		["7 accountable days are allowed", "2026-01-08", [], 0],
		["the 8th is 1 day AWOL", "2026-01-09", [], 1],
		[
			"a leave subtracts the days it covers, both ends included",
			"2026-01-20",
			[leave("2026-01-05", "2026-01-09")],
			7,
		],
		[
			"overlapping leaves count a day once",
			"2026-01-20",
			[leave("2026-01-05", "2026-01-09"), leave("2026-01-08", "2026-01-10")],
			6,
		],
		[
			"a leave before the post or after today subtracts nothing",
			"2026-01-15",
			[leave("2025-12-20", "2026-01-01"), leave("2026-01-16", "2026-01-30")],
			7,
		],
		[
			"a leave that ends before it starts covers nothing",
			"2026-01-15",
			[leave("2026-01-10", "2026-01-05")],
			7,
		],
		["a post today leaves nothing to count", "2026-01-01", [], 0],
	] as const) {
		it(name, () => {
			assert.equal(daysAwol(post, d(today), leaves), want);
		});
	}
});

const now = new Date("2026-05-31T12:00:00Z");

type Member = Roster["profiles"][string];
function member(
	username: string,
	lastPost: string,
	extra: Partial<Member> = {},
): Member {
	return {
		user: { userId: `id-${username}`, username },
		rank: { rankFull: "Private First Class" },
		uniformUrl: `https://7cav.us/data/roster_uniforms/0/${username.length}.jpg`,
		primary: { positionTitle: "Rifleman" },
		secondaries: [],
		lastForumPostDate: lastPost,
		...extra,
	};
}

function loa(
	username: string,
	state: string,
	startDate: string,
	endDate: string,
	threadId = "77",
	postDate = "2026-05-10",
): Loa {
	return {
		threadId,
		postDate: Date.parse(postDate) / 1000,
		// The Subject's username can differ after a rename. Only the ID matches.
		subject: { userId: `id-${username}`, username: "Old.Name" },
		startDate,
		endDate,
		state,
		reviewReason: "LOA_REVIEW_REASON_UNSPECIFIED",
	};
}

function serve(
	t: TestContext,
	members: Member[],
	loas: Loa[] | LookupMiss,
): AwolLookups {
	t.mock.method(process.stdout, "write", () => true);
	return {
		searchRosterByPosition: async () => ({
			profiles: Object.fromEntries(members.map((m, i) => [String(i), m])),
		}),
		getLoas: async () => (typeof loas === "string" ? loas : { loas }),
	};
}

describe("awolReport", () => {
	it("lists members past 7 accountable days, worst first, then by name", async (t) => {
		const report = await awolReport(
			"2/B/1-7",
			now,
			serve(
				t,
				[
					member("Fresh.A", "2026-05-30 23:59:59"),
					member("Late.B", "2026-05-20 08:00:00"),
					member("Late.A", "2026-05-20 08:00:00"),
					member("Gone.C", "2026-05-01 08:00:00"),
				],
				[],
			),
		);
		assert.ok(typeof report !== "string");
		assert.deepEqual(
			report.rows.map((row) => [row.username, row.daysAwol, row.daysSincePost]),
			[
				["Gone.C", 23, 30],
				["Late.A", 4, 11],
				["Late.B", 4, 11],
			],
		);
		assert.equal(report.loasRead, true);
	});

	it("subtracts a member's LOAs by forum user ID and tags the one that includes today", async (t) => {
		const report = await awolReport(
			"S1",
			now,
			serve(
				t,
				[member("Away.A", "2026-05-01 08:00:00")],
				[
					loa("Away.A", "LOA_STATE_ENDED", "2026-05-02", "2026-05-11", "10"),
					// Ends today, which still counts as on LOA.
					loa("Away.A", "LOA_STATE_OPEN", "2026-05-29", "2026-05-31", "11"),
					// June has no 31st, so this LOA covers nothing.
					loa("Away.A", "LOA_STATE_OPEN", "2026-05-12", "2026-06-31", "12"),
				],
			),
		);
		assert.ok(typeof report !== "string");
		// 30 days since the post, 10 + 3 covered, 7 allowed.
		assert.deepEqual(report.rows, [
			{
				username: "Away.A",
				profileUrl: "https://7cav.us/rosters/profile/6",
				daysAwol: 10,
				daysSincePost: 30,
				loa: { threadId: "11" },
			},
		]);
	});

	it("tags a recent needs-review LOA without subtracting its days", async (t) => {
		const report = await awolReport(
			"S1",
			now,
			serve(
				t,
				[
					member("Odd.A", "2026-05-20 08:00:00"),
					member("Old.B", "2026-05-20 08:00:00"),
				],
				[
					loa("Odd.A", "LOA_STATE_NEEDS_REVIEW", "", "", "20", "2026-05-06"),
					// Posted 15 days before the last post, so too old to tag.
					loa("Old.B", "LOA_STATE_NEEDS_REVIEW", "", "", "21", "2026-05-05"),
				],
			),
		);
		assert.ok(typeof report !== "string");
		assert.deepEqual(
			report.rows.map((row) => [row.username, row.daysAwol, row.review]),
			[
				["Odd.A", 4, { threadId: "20" }],
				["Old.B", 4, undefined],
			],
		);
	});

	it("counts raw inactivity and says so when the LOAs can't be read", async (t) => {
		const report = await awolReport(
			"S1",
			now,
			serve(t, [member("Away.A", "2026-05-01 08:00:00")], "failed"),
		);
		assert.ok(typeof report !== "string");
		assert.equal(report.loasRead, false);
		assert.equal(report.rows[0]?.daysAwol, 23);
	});

	it("skips and counts members whose post date or profile doesn't read, and leaves out generals and the test account", async (t) => {
		const report = await awolReport(
			"S1",
			now,
			serve(
				t,
				[
					member("Blank.A", ""),
					// 2026 is no leap year.
					member("Leap.E", "2026-02-29 08:00:00"),
					member("NoLink.B", "2026-05-01 08:00:00", { uniformUrl: "" }),
					member("Tester.B", "2026-01-01 08:00:00"),
					member("Big.C", "2026-01-01 08:00:00", {
						rank: { rankFull: "Brigadier General" },
					}),
				],
				[],
			),
		);
		assert.ok(typeof report !== "string");
		assert.deepEqual(report.rows, []);
		assert.equal(report.skipped, 3);
	});

	for (const [name, roster, want] of [
		["an empty roster", { profiles: {} }, noTroopers("S1")],
		["an unreadable roster", "unreadable", rosterUnreadable],
		["a failed lookup", "failed", lookupFailed],
	] as const) {
		it(`answers ${name} with its error reply`, async (t) => {
			const lookups = serve(t, [], []);
			lookups.searchRosterByPosition = async () => roster;
			assert.equal(await awolReport("S1", now, lookups), want);
		});
	}
});

const row = (
	username: string,
	daysAwol: number,
	extra: Partial<AwolRow> = {},
) => ({
	username,
	profileUrl: "https://7cav.us/rosters/profile/1",
	daysAwol,
	daysSincePost: daysAwol + 7,
	...extra,
});
const report = (rows: AwolRow[], extra: Partial<AwolReport> = {}) => ({
	position: "S1",
	rows,
	skipped: 0,
	loasRead: true,
	...extra,
});

describe("awolPages", () => {
	it("puts each row under its tier, and an LOA that includes today under On LOA", () => {
		const [page, ...rest] = awolPages(
			report([
				row("Away.A", 20, { loa: { threadId: "5" } }),
				row("Gone.B", 15),
				row("Late.C", 8),
				row("Late.D", 1),
			]),
		);
		assert.equal(rest.length, 0);
		// Each heading, then the names of the rows under it.
		const sections = (page?.description ?? "")
			.split("\n\n")
			.map((section) =>
				[...section.matchAll(/^\*\*(.+)\*\*$|^\[([^\]]+)\]\(/gm)].map(
					([, heading, name]) => heading ?? name,
				),
			);
		assert.deepEqual(sections, [
			[tiers.over14, "Gone.B"],
			[tiers.over7, "Late.C"],
			[tiers.under8, "Late.D"],
			[tiers.onLoa, "Away.A"],
		]);
	});

	it("warns on every page when the LOAs couldn't be read", () => {
		const pages = awolPages(
			report(
				Array.from({ length: 80 }, (_, i) => row(`Trooper.${i}`, 30)),
				{ loasRead: false },
			),
		);
		assert.ok(pages.length > 1);
		assert.ok(pages.every((page) => page.footer.includes(loasUnread)));
	});
});

describe("allClearReply", () => {
	it("never reads as a plain all clear when members were skipped or the LOAs couldn't be read", () => {
		assert.equal(allClearReply(report([])), allClear("S1"));
		const reply = allClearReply(report([], { skipped: 2, loasRead: false }));
		assert.ok(reply.includes(skippedNote(2)));
		assert.ok(reply.includes(loasUnread));
	});
});

describe("awolFile", () => {
	it("keeps each LOA tag, linked when its thread ID reads and bare when not", () => {
		const lines = awolFile(
			report([
				row("Away.A", 20, {
					loa: { threadId: "5" },
					review: { threadId: "x" },
				}),
			]),
			now,
		).split("\n");
		assert.ok(lines.includes("  LOA: https://7cav.us/threads/5/"));
		assert.ok(lines.includes("  LOA needs review"));
	});

	it("starts with a byte order mark, so Discord reads it as UTF-8", () => {
		assert.ok(awolFile(report([row("Away.A", 20)]), now).startsWith("\uFEFF"));
	});
});
