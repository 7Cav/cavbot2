import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { timeSince } from "../time.ts";
import { eligibleHeading } from "./rosterReport.ts";
import { noAssignment, s6ItCheckReply } from "./s6ItCheck.ts";

// The six-month cutoff falls at 2025-11-15T12:00Z.
const now = new Date("2026-05-15T12:00:00Z");

type Member = {
	username: string;
	primary?: string;
	secondaries?: readonly string[];
	// [date, details, type]. The type defaults to an assignment.
	records?: readonly (readonly [string, string, string?])[];
	uniformId?: string;
};

// The reply when the S6 roster holds `members`.
async function check(members: readonly Member[]) {
	const byName = new Map(members.map((member) => [member.username, member]));
	const [reply = ""] = await s6ItCheckReply(now, {
		searchRosterByPosition: async () => ({
			profiles: Object.fromEntries(
				members.map((member, i) => [
					String(i),
					{
						user: { userId: String(i), username: member.username },
						rank: { rankFull: "Private" },
						lastForumPostDate: "",
						uniformUrl: `https://7cav.us/data/roster_uniforms/0/${member.uniformId ?? "1"}.jpg`,
						primary: { positionTitle: member.primary ?? "Trooper 3/2/A/1-7" },
						secondaries: (member.secondaries ?? []).map((positionTitle) => ({
							positionTitle,
						})),
					},
				]),
			),
		}),
		getServiceHistory: async (username) => ({
			records: (byName.get(username)?.records ?? []).map(
				([date, recordDetails, recordType]) => ({
					recordDate: new Date(date),
					recordDetails,
					recordType: recordType ?? "RECORD_TYPE_ASSIGNMENT",
				}),
			),
			awards: [],
		}),
	});
	return reply;
}

// The member names the reply lists as eligible, in order.
const listed = (reply: string) =>
	reply
		.split("\n")
		.slice(2)
		.map((line) => /^\[([^\]]+)\]/.exec(line)?.[1]);

describe("s6ItCheckReply", () => {
	it("lists an S6 IT member of six months with a link, the position and the time", async () => {
		const reply = await check([
			{
				username: "Test.A",
				secondaries: ["S6 Operations Staff IT"],
				records: [["2024-06-01", "Assigned S6 Operations Staff IT"]],
				uniformId: "144",
			},
		]);

		const [, heading, line] = reply.split("\n");
		assert.equal(
			heading,
			eligibleHeading({ department: "S6", award: "Full Status" }),
		);
		assert.ok(
			line?.includes("[Test.A](<https://7cav.us/rosters/profile/144>)"),
		);
		assert.ok(line?.includes("S6 Operations Staff IT"));
		assert.ok(line?.includes(timeSince(new Date("2024-06-01"), now)));
	});

	for (const [name, member, eligible] of [
		[
			"the primary position counts",
			{
				primary: "S6 Game Staff IT",
				records: [["2024-06-01", "Assigned S6 Game Staff IT"]],
			},
			true,
		],
		[
			"six months to the day is eligible",
			{
				secondaries: ["S6 Forums Staff IT"],
				records: [["2025-11-15", "Assigned S6 Forums Staff IT"]],
			},
			true,
		],
		[
			"a day short of six months is not",
			{
				secondaries: ["S6 Forums Staff IT"],
				records: [["2025-11-16", "Assigned S6 Forums Staff IT"]],
			},
			false,
		],
		[
			"the latest assignment to the position is the one that counts",
			{
				secondaries: ["S6 Game Staff IT"],
				records: [
					["2024-01-01", "Assigned S6 Game Staff IT"],
					["2026-04-01", "Assigned S6 Game Staff IT"],
				],
			},
			false,
		],
		[
			"a transfer dates the position",
			{
				secondaries: ["S6 Game Staff IT"],
				records: [
					[
						"2024-01-01",
						"Transferred to S6 Game Staff IT",
						"RECORD_TYPE_TRANSFER",
					],
				],
			},
			true,
		],
		[
			"other record types do not date the position",
			{
				secondaries: ["S6 Game Staff IT"],
				records: [
					["2024-01-01", "Assigned S6 Game Staff IT"],
					["2026-04-01", "S6 Game Staff IT ribbon", "RECORD_TYPE_AWARD"],
				],
			},
			true,
		],
		[
			"a plural title matches a singular record, in any case",
			{
				secondaries: ["S6 IT SPECIALISTS"],
				records: [["2024-06-01", "assigned  s6 it specialist"]],
			},
			true,
		],
		[
			"IT outside S6 does not count",
			{
				primary: "S2 Investigator IT",
				records: [["2024-06-01", "Assigned S2 Investigator IT"]],
			},
			false,
		],
		[
			"S6 without IT does not count",
			{
				primary: "S6 Forums Staff",
				records: [["2024-06-01", "Assigned S6 Forums Staff"]],
			},
			false,
		],
	] as const) {
		it(name, async () => {
			const reply = await check([{ username: "Test.A", ...member }]);

			assert.deepEqual(listed(reply), eligible ? ["Test.A"] : []);
			// A record dated the position. Without one, the member shows anyway.
			assert.ok(!reply.includes(noAssignment));
		});
	}

	it("lists the oldest first, a position with no record last, and each position on its own line", async () => {
		const reply = await check([
			{ username: "Test.Unknown", secondaries: ["S6 Operations Staff IT"] },
			{
				username: "Test.Recent",
				secondaries: ["S6 Forums Staff IT"],
				records: [["2025-06-01", "Assigned S6 Forums Staff IT"]],
			},
			{
				username: "Test.Both",
				primary: "S6 Game Staff IT",
				secondaries: ["S6 Development Staff IT"],
				records: [
					["2024-06-01", "Assigned S6 Game Staff IT"],
					["2025-01-01", "Assigned S6 Development Staff IT"],
				],
			},
		]);

		assert.deepEqual(listed(reply), [
			"Test.Both",
			"Test.Both",
			"Test.Recent",
			"Test.Unknown",
		]);
		assert.ok(reply.split("\n").at(-1)?.endsWith(noAssignment));
	});
});
