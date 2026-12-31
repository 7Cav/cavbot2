import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ServiceHistory } from "../cavApi.ts";
import { timeSince } from "../time.ts";
import { afsmReply, afsmSince } from "./afsm.ts";
import { eligibleHeading, type RosterMember } from "./rosterReport.ts";

const now = new Date("2026-05-15T12:00:00Z");

function history(
	records: [date: string, details: string, type?: string][],
	awards: [date: string, name: string, details: string][] = [],
): ServiceHistory {
	return {
		records: records.map(([date, recordDetails, recordType]) => ({
			recordType: recordType ?? "RECORD_TYPE_ASSIGNMENT",
			recordDetails,
			recordDate: new Date(date),
		})),
		awards: awards.map(([date, awardName, awardDetails]) => ({
			awardName,
			awardDetails,
			awardDate: new Date(date),
		})),
	};
}

const afsm = "Armed Forces Service Medal";

describe("afsmSince", () => {
	for (const [name, given, want] of [
		[
			"a year of service with no AFSM counts from its start",
			history([["2024-01-01", "Assigned S6 Operations Staff IT"]]),
			"2024-01-01",
		],
		[
			"under a year of service is not eligible",
			history([["2025-06-01", "Assigned S6 Operations Staff IT"]]),
			undefined,
		],
		[
			"a later assignment in the department keeps the first start",
			history([
				["2023-01-01", "Assigned S6 Forums Staff"],
				["2025-12-01", "Assigned S6 Operations Staff IT"],
			]),
			"2023-01-01",
		],
		[
			"an AFSM over a year old counts from the latest one",
			history(
				[["2022-01-01", "Assigned S6 Operations Staff IT"]],
				[
					["2023-03-01", afsm, "S6"],
					["2025-03-01", afsm, "S6 Operations"],
					["2024-03-01", afsm, "S6"],
				],
			),
			"2025-03-01",
		],
		[
			"an AFSM under a year old is not eligible",
			history(
				[["2022-01-01", "Assigned S6 Operations Staff IT"]],
				[["2025-08-01", afsm, "S6"]],
			),
			undefined,
		],
		[
			"an AFSM for another department or another medal counts nothing",
			history(
				[["2022-01-01", "Assigned S6 Operations Staff IT"]],
				[
					["2025-08-01", afsm, "S1"],
					["2025-08-01", "Armed Forces Expeditionary Medal", "S6"],
				],
			),
			"2022-01-01",
		],
		[
			"being relieved of a department position restarts service at the next one",
			history([
				["2022-01-01", "Assigned S6 Forums Staff"],
				["2023-01-01", "Relieved of Duties as S6 Forums Staff"],
				["2024-02-01", "Assigned S6 Operations Staff IT"],
			]),
			"2024-02-01",
		],
		[
			"being relieved of a position outside the department changes nothing",
			history([
				["2022-01-01", "Assigned S6 Forums Staff"],
				[
					"2023-01-01",
					"Relieved of Duties as Squad Leader 1/A/1-7, Assigned Trooper 1/A/1-7",
					"RECORD_TYPE_TRANSFER",
				],
			]),
			"2022-01-01",
		],
		[
			"a discharge breaks service, and a rejoin under a year ago is not eligible",
			history([
				["2020-01-01", "Assigned S6 Forums Staff"],
				["2021-01-01", "Discharged", "RECORD_TYPE_DISCHARGE"],
				["2025-09-01", "Assigned S6 Forums Staff"],
			]),
			undefined,
		],
		[
			"going on ELOA breaks service",
			history([
				["2022-01-01", "Assigned S6 Forums Staff"],
				["2023-01-01", "Placed on ELOA", "RECORD_TYPE_ELOA"],
			]),
			undefined,
		],
		[
			"retiring breaks service",
			history([
				["2022-01-01", "Assigned S6 Forums Staff"],
				["2023-01-01", "Retired", "RECORD_TYPE_DISCHARGE"],
			]),
			undefined,
		],
		[
			"records of other types count nothing",
			history([
				["2022-01-01", "Graduated S6 course", "RECORD_TYPE_GRADUATION"],
			]),
			undefined,
		],
	] as const) {
		it(name, () => {
			assert.equal(
				afsmSince(given, "S6", now)?.toISOString().slice(0, 10),
				want,
			);
		});
	}
});

function member(
	username: string,
	id: number,
	primary = "Trooper 1/A/1-7",
): RosterMember {
	return {
		user: { userId: String(id), username },
		rank: { rankFull: "Private" },
		lastForumPostDate: "",
		uniformUrl: `https://7cav.us/data/roster_uniforms/0/${id}.jpg`,
		primary: { positionTitle: primary },
		secondaries: [{ positionTitle: "S6 Operations Staff IT" }],
	};
}

const served = (start: string) =>
	history([[start, "Assigned S6 Operations Staff IT"]]);

describe("afsmReply", () => {
	it("lists members who hold the department as a secondary, with their wait", async () => {
		const roster = {
			profiles: {
				"1": member("Recent.A", 1),
				"2": member("Old.B", 2),
				"3": member("Lead.C", 3, "S6 Operations Lead"),
				"4": {
					...member("Other.D", 4),
					secondaries: [{ positionTitle: "S1 Clerk" }],
				},
			},
		};
		const fetched: string[] = [];

		const [reply] = await afsmReply("S6", now, {
			searchRosterByPosition: async () => roster,
			getServiceHistory: async (username) => {
				fetched.push(username);
				return username === "Old.B"
					? served("2024-06-01")
					: served("2025-12-01");
			},
		});

		assert.ok(
			reply?.includes(eligibleHeading({ department: "S6", award: "AFSM" })),
		);
		const line = reply?.split("\n").find((text) => text.includes("Old.B"));
		assert.ok(line?.includes("[Old.B](<https://7cav.us/rosters/profile/2>)"));
		assert.ok(line?.includes(timeSince(new Date("2024-06-01"), now)));
		assert.ok(!reply?.includes("Recent.A"));
		// A member who holds the department as primary, or not as secondary, is never fetched.
		assert.deepEqual(fetched.toSorted(), ["Old.B", "Recent.A"]);
	});
});
