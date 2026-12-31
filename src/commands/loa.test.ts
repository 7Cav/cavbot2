import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { Loa, LookupMiss, Roster } from "../cavApi.ts";
import { isoDay } from "../time.ts";
import {
	headings,
	type LoaLookups,
	type LoaReport,
	loaPages,
	loaReport,
	loasUnavailable,
	otherRule,
} from "./loa.ts";
import { lookupFailed, noTroopers } from "./replies.ts";
import { rosterUnreadable } from "./rosterReport.ts";

type Member = Roster["profiles"][string];
const member = (username: string, uniformUrl = "/0/9.jpg"): Member => ({
	user: { userId: `id-${username}`, username },
	rank: { rankFull: "Specialist" },
	uniformUrl,
	primary: { positionTitle: "Rifleman" },
	secondaries: [],
	lastForumPostDate: "2026-05-20 08:00:00",
});

function loa(
	username: string,
	state: string,
	threadId: string,
	startDate = "",
	endDate = "",
	reviewReason = "LOA_REVIEW_REASON_UNSPECIFIED",
): Loa {
	return {
		threadId,
		postDate: 0,
		// The Subject's username can differ after a rename. Only the ID matches.
		subject: { userId: `id-${username}`, username: "Old.Name" },
		startDate,
		endDate,
		state,
		reviewReason,
	};
}

function serve(
	t: TestContext,
	members: Member[],
	loas: readonly Loa[] | LookupMiss,
): LoaLookups {
	t.mock.method(process.stdout, "write", () => true);
	return {
		searchRosterByPosition: async () => ({
			profiles: Object.fromEntries(members.map((m, i) => [String(i), m])),
		}),
		getCurrentLoas: async () =>
			typeof loas === "string" ? loas : { loas: [...loas] },
	};
}

async function report(t: TestContext, members: Member[], loas: Loa[]) {
	const out = await loaReport("1-7", serve(t, members, loas));
	assert.ok(typeof out !== "string");
	return out;
}

const threads = (list: { threadId: string }[]) => list.map((l) => l.threadId);

describe("loaReport", () => {
	it("lists open LOAs soonest end first and upcoming ones soonest start first", async (t) => {
		const out = await report(
			t,
			[member("A"), member("B")],
			[
				loa("A", "LOA_STATE_OPEN", "1", "2026-05-20", "2026-05-30"),
				loa("B", "LOA_STATE_OPEN", "2", "2026-05-21", "2026-05-22"),
				loa("A", "LOA_STATE_UPCOMING", "3", "2026-06-10", "2026-06-12"),
				loa("B", "LOA_STATE_UPCOMING", "4", "2026-06-01", "2026-06-12"),
				loa("B", "LOA_STATE_ENDED", "5", "2026-05-01", "2026-05-02"),
			],
		);
		assert.deepEqual(threads(out.active), ["2", "1"]);
		assert.deepEqual(threads(out.upcoming), ["4", "3"]);
		assert.deepEqual(out.reviews, []);
		assert.deepEqual(
			[out.active[0]?.username, out.active[0]?.start, out.active[0]?.end],
			["B", isoDay("2026-05-21"), isoDay("2026-05-22")],
		);
	});

	it("lists each needs-review LOA with its problem, and one whose rule has no phrase as one that can't be taken as written", async (t) => {
		// The rules the 7Cav API names.
		const reasons = [
			"LOA_REVIEW_REASON_DATES_UNREADABLE",
			"LOA_REVIEW_REASON_END_BEFORE_START",
			"LOA_REVIEW_REASON_TOO_LONG",
			"LOA_REVIEW_REASON_NEW_RULE",
		];
		const out = await report(
			t,
			[member("A")],
			reasons.map((reason, i) =>
				loa("A", "LOA_STATE_NEEDS_REVIEW", String(i), "", "", reason),
			),
		);
		assert.deepEqual(out.active, []);
		const problems = out.reviews.map((r) => r.problem);
		// Each named rule has a phrase of its own.
		assert.equal(new Set(problems.slice(0, 3)).size, 3);
		assert.ok(!problems.slice(0, 3).includes(otherRule));
		assert.equal(problems[3], otherRule);
	});

	it("lists no LOA whose Subject is not on the roster, nor an open one whose dates don't read", async (t) => {
		const out = await report(
			t,
			[member("A")],
			[
				loa("Stranger", "LOA_STATE_OPEN", "1", "2026-05-20", "2026-05-25"),
				// The API's Subject for an LOA that names no member.
				{
					...loa("A", "LOA_STATE_NEEDS_REVIEW", "2"),
					subject: { userId: "0", username: "A" },
				},
				// June has no 31st.
				loa("A", "LOA_STATE_OPEN", "3", "2026-05-20", "2026-06-31"),
			],
		);
		assert.deepEqual(out, {
			position: "1-7",
			active: [],
			upcoming: [],
			reviews: [],
		});
	});

	it("lists a member whose uniform URL names no milpac by name alone", async (t) => {
		const out = await report(
			t,
			[member("A", "")],
			[loa("A", "LOA_STATE_OPEN", "1", "2026-05-20", "2026-05-25")],
		);
		assert.equal(out.active[0]?.username, "A");
		assert.equal(out.active[0]?.profileUrl, undefined);
	});

	for (const [name, roster, want] of [
		["an empty roster", { profiles: {} }, noTroopers("1-7")],
		["an unreadable roster", "unreadable", rosterUnreadable],
		["a failed roster lookup", "failed", lookupFailed],
	] as const) {
		it(`answers ${name} with its error reply, without waiting on the LOAs`, async (t) => {
			const lookups = serve(t, [], []);
			lookups.searchRosterByPosition = async () => roster;
			lookups.getCurrentLoas = () => new Promise(() => {});
			assert.equal(await loaReport("1-7", lookups), want);
		});
	}

	it("answers LOAs that can't be read with one error reply in place of the list", async (t) => {
		const lookups = serve(t, [member("A")], "not_found");
		assert.equal(await loaReport("1-7", lookups), loasUnavailable);
	});
});

describe("loaPages", () => {
	const now = new Date("2026-12-20T12:00:00Z");
	const leave = (username: string, start: string, end: string) => ({
		username,
		profileUrl: "https://7cav.us/rosters/profile/1",
		threadId: "7",
		start: isoDay(start) ?? 0,
		end: isoDay(end) ?? 0,
	});
	const review = { username: "Odd.C", threadId: "x", problem: otherRule };
	const report = (extra: Partial<LoaReport>): LoaReport => ({
		position: "1-7",
		active: [],
		upcoming: [],
		reviews: [],
		...extra,
	});

	it("lists each section in order, with the year only on a date outside this one", () => {
		const [page, ...rest] = loaPages(
			report({
				active: [leave("Away.A", "2026-12-18", "2027-01-02")],
				upcoming: [leave("Soon.B", "2026-12-24", "2026-12-28")],
				reviews: [review],
			}),
			now,
		);
		assert.equal(rest.length, 0);
		const sections = (page?.description ?? "")
			.split("\n\n")
			.map((section) => section.split("\n"));
		assert.deepEqual(
			sections.map(([heading, ...lines]) => [heading, lines.length]),
			[
				[`**${headings.active}**`, 1],
				[`**${headings.upcoming}**`, 1],
				[`**${headings.reviews}**`, 1],
			],
		);
		const [away, soon, odd] = sections.map((section) => section[1]);
		assert.ok(away?.includes("Dec 18 → Jan 2, 2027"));
		assert.ok(soon?.includes("Dec 24 → Dec 28"));
		// Its thread ID doesn't read, so it names no thread.
		assert.ok(odd?.startsWith("Odd.C") && !odd.includes("Thread"));
	});

	it("counts the whole list on every page", () => {
		const active = Array.from({ length: 60 }, (_, i) =>
			leave(`Trooper.${i}`, "2026-12-18", "2026-12-30"),
		);
		const pages = loaPages(report({ active, reviews: [review] }), now);
		assert.ok(pages.length > 1);
		for (const page of pages)
			assert.deepEqual(page.footer.match(/\d+/g), ["60", "0", "1"]);
	});
});
