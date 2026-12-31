import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { LookupMiss, Roster, ServiceHistory } from "../cavApi.ts";
import { lookupFailed } from "./replies.ts";
import {
	disclaimer,
	eligibleHeading,
	emptyRoster,
	noneEligible,
	type Report,
	type RosterMember,
	rosterReport,
	rosterUnreadable,
	skipped,
} from "./rosterReport.ts";

// Checks members who hold an S6 position, and gives a line for each record.
const report: Report = {
	department: "S6",
	award: "Testing",
	candidate: (member) =>
		member.secondaries.some((position) => position.positionTitle === "S6"),
	lines: (_, history) =>
		history.records.map((record) => ({
			at: record.recordDate.getTime(),
			detail: record.recordDetails,
		})),
};

function member(username: string, id: number, position = "S6"): RosterMember {
	return {
		user: { userId: String(id), username },
		rank: { rankFull: "Private" },
		lastForumPostDate: "",
		uniformUrl: `https://7cav.us/data/roster_uniforms/0/${id}.jpg`,
		primary: { positionTitle: "Trooper" },
		secondaries: [{ positionTitle: position }],
	};
}

// A history with one record on each of `dates`.
const history = (...dates: string[]): ServiceHistory => ({
	records: dates.map((date) => ({
		recordType: "RECORD_TYPE_ASSIGNMENT",
		recordDetails: `since ${date}`,
		recordDate: new Date(date),
	})),
	awards: [],
});

function serve(
	t: TestContext,
	members: RosterMember[],
	histories: Record<string, ServiceHistory | LookupMiss>,
) {
	t.mock.method(process.stdout, "write", () => true);
	const fetched: string[] = [];
	const lookups = {
		searchRosterByPosition: async () => ({
			profiles: Object.fromEntries(members.map((m, i) => [String(i), m])),
		}),
		getServiceHistory: async (username: string) => {
			fetched.push(username);
			return histories[username] ?? "failed";
		},
	};
	return { lookups, fetched };
}

describe("rosterReport", () => {
	it("links each eligible line, oldest first, and names the members it skipped", async (t) => {
		const { lookups, fetched } = serve(
			t,
			[
				member("Recent.A", 1),
				member("Old.B", 2),
				member("Other.C", 3, "S1"),
				member("Broken.D", 4),
				{ ...member("No_Link.E", 5), uniformUrl: "https://7cav.us/x.png" },
				// Not eligible, so the missing link does not matter.
				{ ...member("Quiet.F", 6), uniformUrl: "https://7cav.us/x.png" },
			],
			{
				"Recent.A": history("2025-06-01"),
				"Old.B": history("2024-06-01", "2025-01-01"),
				"Broken.D": "unreadable",
				"No_Link.E": history("2020-01-01"),
				"Quiet.F": history(),
			},
		);

		const [message, ...rest] = await rosterReport(report, lookups);

		assert.deepEqual(rest, []);
		assert.deepEqual(message?.split("\n"), [
			disclaimer,
			eligibleHeading(report),
			"[Old.B](<https://7cav.us/rosters/profile/2>) since 2024-06-01",
			"[Old.B](<https://7cav.us/rosters/profile/2>) since 2025-01-01",
			"[Recent.A](<https://7cav.us/rosters/profile/1>) since 2025-06-01",
			skipped(2),
			"Broken.D",
			String.raw`No\_Link.E`,
		]);
		// A member the report does not check is never fetched.
		assert.ok(!fetched.includes("Other.C"));
	});

	it("says so when no one is eligible, under the disclaimer", async (t) => {
		const { lookups } = serve(t, [member("Quiet.A", 1)], {
			"Quiet.A": history(),
		});

		assert.deepEqual(await rosterReport(report, lookups), [
			`${disclaimer}\n${noneEligible(report)}`,
		]);
	});

	for (const [name, roster, want] of [
		["a failed roster lookup", "failed", lookupFailed],
		// A search that matches no one sends an empty roster, not a 404.
		["a roster 404", "not_found", lookupFailed],
		["an unreadable roster", "unreadable", rosterUnreadable],
		["an empty roster", { profiles: {} }, emptyRoster("S6")],
	] as const satisfies readonly (readonly [
		string,
		Roster | LookupMiss,
		string,
	])[]) {
		it(`answers ${name} with its own text`, async (t) => {
			t.mock.method(process.stdout, "write", () => true);

			const reply = await rosterReport(report, {
				searchRosterByPosition: async () => roster,
				getServiceHistory: async () => assert.fail("no milpac is fetched"),
			});

			assert.deepEqual(reply, [want]);
			assert.match(reply[0] ?? "", /^❌ /);
		});
	}

	it("splits a long report into messages that fit Discord's limit, keeping each line whole", async (t) => {
		const eligible = Array.from({ length: 60 }, (_, i) =>
			member(`Member.${i}`, i),
		);
		// No history is served for these, so every one is skipped.
		const broken = Array.from({ length: 60 }, (_, i) =>
			member(`Broken.${String(i).padStart(25, "0")}`, 100 + i),
		);
		const { lookups } = serve(
			t,
			[...eligible, ...broken],
			Object.fromEntries(
				eligible.map((m) => [m.user.username, history("2024-01-01")]),
			),
		);

		const messages = await rosterReport(report, lookups);

		assert.ok(messages.length > 1);
		for (const message of messages) assert.ok(message.length <= 2000);
		const text = messages.join("\n");
		// The disclaimer and two headings, then one line for each member: a cut line would add one.
		assert.equal(text.split("\n").length, 3 + eligible.length + broken.length);
		for (const { user } of eligible)
			assert.ok(text.includes(`[${user.username}](`), user.username);
		assert.ok(text.includes(skipped(broken.length)));
		for (const { user } of broken)
			assert.ok(text.includes(user.username), user.username);
	});
});
