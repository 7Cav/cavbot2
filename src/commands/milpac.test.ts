import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Milpac } from "../cavApi.ts";
import { milpacNotFound, milpacReply, serviceMs } from "./milpac.ts";
import { lookupFailed, milpacUnreadable } from "./replies.ts";

const now = new Date("2026-08-04T12:00:00Z");
const day = 24 * 60 * 60 * 1000;

// A milpac as the 7Cav API sends it.
const wire = {
	user: { userId: "42", username: "Test.Trooper" },
	consoleGamertag: "TestGamer",
	rank: {
		rankShort: "SPC",
		rankFull: "Specialist",
		rankImageUrl: "https://7cav.us/data/ranks/spc.png",
		rankId: "5",
	},
	realName: "Test Trooper",
	uniformUrl: "https://7cav.us/data/roster_uniforms/0/456.jpg",
	roster: "ROSTER_TYPE_COMBAT",
	primary: { positionTitle: "Trooper 3/2/A/1-7", positionId: "1" },
	secondaries: [{ positionTitle: "S6 Operations Staff IT", positionId: "2" }],
	records: [
		{
			recordType: "RECORD_TYPE_ASSIGNMENT",
			recordDate: "2023-01-15",
			recordDetails: "Enlisted into the 7th Cavalry",
			recordUid: "9",
		},
	],
	awards: [],
	joinDate: "2023-01-15",
	promotionDate: "2024-02-20",
	discordId: "111",
	lastForumPostDate: "2026-08-01",
	mos: "11B",
};

function embedOf(overrides: Partial<typeof wire> = {}) {
	const reply = milpacReply(
		Milpac.assert({ ...wire, ...overrides }),
		now,
		"111",
	);
	const embed = reply.embeds?.[0];
	assert.ok(embed);
	return {
		...embed,
		fields: new Map(embed.fields.map((field) => [field.name, field.value])),
	};
}

function record(recordDate: string, recordDetails: string, recordType = "") {
	return {
		recordType: recordType || "RECORD_TYPE_ASSIGNMENT",
		recordDetails,
		recordDate: new Date(recordDate),
	};
}

describe("milpac", () => {
	it("names the member who has no milpac", () => {
		const reply = milpacReply("not_found", now, "111");

		assert.equal(reply.content, milpacNotFound("111"));
		assert.match(reply.content, /^❌ <@111> /);
	});

	for (const [miss, want] of [
		["failed", lookupFailed],
		["unreadable", milpacUnreadable],
	] as const) {
		it(`answers a ${miss} lookup with its own text`, () => {
			assert.deepEqual(milpacReply(miss, now, "111"), { content: want });
		});
	}

	it("shows the milpac in an embed linked to its roster profile", () => {
		const embed = embedOf();

		assert.equal(embed.title, "Specialist Test Trooper");
		assert.equal(embed.url, "https://7cav.us/rosters/profile/456");
		assert.deepEqual(
			[...embed.fields.keys()],
			[
				"Username",
				"Gamertag",
				"Roster",
				"Primary Position",
				"Secondary Positions",
				"Rank",
				"Time in Service",
			],
		);
		assert.equal(embed.fields.get("Gamertag"), "TestGamer");
		assert.equal(embed.fields.get("Roster"), "Active Duty");
		const rank = embed.fields.get("Rank") ?? "";
		assert.match(rank, /20FEB2024/);
		assert.match(rank, /2 years, 5 months, 15 days/);
		const service = embed.fields.get("Time in Service") ?? "";
		assert.match(service, /15JAN2023/);
		assert.match(service, /3 years, 6 months, 20 days/);
	});

	it("lists every secondary position, one to a line", () => {
		const embed = embedOf({
			secondaries: [
				{ positionTitle: "S6 Operations Staff IT", positionId: "2" },
				{ positionTitle: "S1 Clerk", positionId: "3" },
			],
		});

		assert.equal(
			embed.fields.get("Secondary Positions"),
			"S6 Operations Staff IT\nS1 Clerk",
		);
	});

	it("leaves out the gamertag and secondary positions a trooper lacks", () => {
		const embed = embedOf({ consoleGamertag: "", secondaries: [] });

		assert.equal(embed.fields.has("Gamertag"), false);
		assert.equal(embed.fields.has("Secondary Positions"), false);
		assert.equal(embed.fields.size, 5);
	});

	it("dates the rank from the join date when the trooper was never promoted", () => {
		const rank = embedOf({ promotionDate: "" }).fields.get("Rank") ?? "";

		assert.match(rank, /15JAN2023/);
		assert.match(rank, /3 years, 6 months, 20 days/);
	});

	it("shows a roster the bot has no name for as the API sent it", () => {
		const embed = embedOf({ roster: "ROSTER_TYPE_NEW" });

		assert.equal(embed.fields.get("Roster"), "ROSTER_TYPE_NEW");
	});

	it("drops the profile link when the uniform URL names no milpac", () => {
		assert.equal(
			embedOf({ uniformUrl: "https://7cav.us/x.png" }).url,
			undefined,
		);
	});
});

describe("serviceMs", () => {
	for (const [name, records, want] of [
		[
			"an open period runs to now",
			[record("2026-07-04", "Enlisted")],
			31 * day + day / 2,
		],
		[
			"a leave closes the period, and a rejoin opens another",
			[
				record("2020-01-01", "Enlisted"),
				record("2021-01-01", "Discharged"),
				record("2026-08-01", "Reinstated"),
			],
			366 * day + 3.5 * day,
		],
		[
			"a second join keeps the first start, and a leave with nothing open counts nothing",
			[
				record("2019-01-01", "Retired"),
				record("2020-01-01", "Enlisted"),
				record("2020-03-01", "Reinstated"),
				record("2020-06-01", "Retired"),
			],
			152 * day,
		],
		[
			"records come in any order",
			[record("2020-06-01", "Retired"), record("2020-01-01", "Enlisted")],
			152 * day,
		],
		[
			"returning from ELOA is a join, and going on ELOA a leave",
			[
				record("2020-01-01", "Placed on ELOA", "RECORD_TYPE_ELOA"),
				record("2020-03-01", "Returned from ELOA", "RECORD_TYPE_ELOA"),
				record("2020-06-01", "Placed on ELOA", "RECORD_TYPE_ELOA"),
			],
			92 * day,
		],
		[
			"other record types and details count nothing",
			[
				record("2020-01-01", "Enlisted", "RECORD_TYPE_PROMOTION"),
				record("2020-03-01", "Assigned to 1/A/1-7"),
				record("2020-06-01", "Discharged"),
			],
			0,
		],
	] as const) {
		it(name, () => {
			assert.equal(serviceMs(records, now), want);
		});
	}
});
