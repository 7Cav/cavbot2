import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
	fetchEach,
	getMilpacByDiscordId,
	getMilpacByGamertag,
	getMilpacOwner,
} from "./cavApi.ts";
import { env } from "./env.ts";
import { log } from "./log.ts";

const milpac = {
	user: { userId: "42", username: "Test.Trooper" },
	consoleGamertag: "",
	rank: {
		rankShort: "SPC",
		rankFull: "Specialist",
		rankImageUrl: "",
		rankId: "5",
	},
	realName: "Test Trooper",
	uniformUrl: "https://7cav.us/data/roster_uniforms/0/456.jpg",
	roster: "ROSTER_TYPE_COMBAT",
	primary: { positionTitle: "Trooper", positionId: "1" },
	secondaries: [],
	records: [
		{
			recordType: "RECORD_TYPE_ASSIGNMENT",
			recordDate: "2023-01-15",
			recordDetails: "Enlisted",
			recordUid: "9",
		},
	],
	awards: [],
	joinDate: "2023-01-15",
	promotionDate: "",
	discordId: "111",
	lastForumPostDate: "",
	mos: "",
};

// Answers every fetch with `answer`, and returns the requests made.
function serve(t: TestContext, answer: () => Response) {
	t.mock.method(process.stdout, "write", () => true);
	const requests: Request[] = [];
	t.mock.method(
		globalThis,
		"fetch",
		async (...args: ConstructorParameters<typeof Request>) => {
			requests.push(new Request(...args));
			return answer();
		},
	);
	return requests;
}

describe("getMilpacByGamertag", () => {
	it("asks for the gamertag as one path segment", async (t) => {
		const requests = serve(t, () => Response.json(milpac));

		assert.ok(typeof (await getMilpacByGamertag("a/b c?")) === "object");
		assert.match(
			requests[0]?.url ?? "",
			/\/api\/v1\/milpac\/gamertag\/a%2Fb%20c%3F$/,
		);
	});
});

describe("getMilpacByDiscordId", () => {
	it("reads the milpac, with its dates as UTC midnight", async (t) => {
		const requests = serve(t, () => Response.json(milpac));

		const got = await getMilpacByDiscordId("111");

		assert.ok(typeof got === "object");
		assert.equal(got.joinDate.toISOString(), "2023-01-15T00:00:00.000Z");
		assert.equal(got.promotionDate, undefined);
		assert.equal(
			got.records[0]?.recordDate.toISOString(),
			"2023-01-15T00:00:00.000Z",
		);
		assert.match(requests[0]?.url ?? "", /\/api\/v1\/milpac\/discord\/111$/);
		assert.equal(
			requests[0]?.headers.get("authorization"),
			`Bearer ${env.cavApiToken}`,
		);
	});

	for (const [name, answer, want] of [
		["a 404", () => new Response(null, { status: 404 }), "not_found"],
		["a 500", () => new Response(null, { status: 500 }), "failed"],
		[
			"a network error",
			() => {
				throw new TypeError("fetch failed");
			},
			"failed",
		],
		[
			"a milpac without a join date",
			() => Response.json({ ...milpac, joinDate: "" }),
			"unreadable",
		],
		[
			"a date not in YYYY-MM-DD form",
			() => Response.json({ ...milpac, promotionDate: "20/02/2024" }),
			"unreadable",
		],
		["a body that is not JSON", () => new Response("<html>"), "unreadable"],
	] as const) {
		it(`answers ${name} with ${want}`, async (t) => {
			serve(t, answer);

			assert.equal(await getMilpacByDiscordId("111"), want);
		});
	}
});

describe("getMilpacOwner", () => {
	it("logs a failure as no ERROR, unlike the other lookups", async (t) => {
		for (const answer of [
			() => new Response(null, { status: 500 }),
			() => {
				throw new TypeError("fetch failed");
			},
			() => new Response("<html>"),
		]) {
			serve(t, answer);
			const error = t.mock.method(log, "error", () => {});
			await getMilpacOwner("Test.Trooper");
			assert.equal(error.mock.callCount(), 0);
			await getMilpacByDiscordId("111");
			assert.equal(error.mock.callCount(), 1);
		}
	});
});

describe("fetchEach", () => {
	it("runs 10 at a time and keeps the items' order", async () => {
		const items = Array.from({ length: 25 }, (_, i) => i);
		let inFlight = 0;
		let peak = 0;

		const got = await fetchEach(items, async (i) => {
			peak = Math.max(peak, ++inFlight);
			// Later items finish first, so order comes from the index, not from timing.
			await new Promise((resolve) => setTimeout(resolve, 25 - i));
			inFlight--;
			return i * 2;
		});

		assert.equal(peak, 10);
		assert.deepEqual(
			got,
			items.map((i) => i * 2),
		);
	});
});
