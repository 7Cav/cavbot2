import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { getMilpacByDiscordId } from "../../src/cavApi.ts";
import { env } from "../../src/env.ts";
import { cavApiStandIn } from "./cavapi.ts";

const upstreamPosition = "1/A/1-7";

// A milpac as the real API sends it.
const upstreamMilpac = {
	user: { userId: "42", username: "Upstream.Trooper" },
	consoleGamertag: "",
	rank: { rankShort: "SPC", rankFull: "Specialist", rankImageUrl: "" },
	realName: "Upstream Trooper",
	uniformUrl: "https://7cav.us/data/roster_uniforms/0/456.jpg",
	roster: "ROSTER_TYPE_COMBAT",
	primary: { positionTitle: upstreamPosition },
	secondaries: [],
	records: [],
	awards: [],
	joinDate: "2023-01-15",
	promotionDate: "",
	discordId: "111",
};

// The stand-in in front of a fake upstream, with the bot's own 7Cav API
// client sending its lookups to it. Returns the requests the upstream got.
function start(t: TestContext, upstream: (req: Request) => Response) {
	t.mock.method(process.stdout, "write", () => true);
	const seen: Request[] = [];
	const standIn = cavApiStandIn({
		upstream: "http://upstream.test",
		log: () => {},
		fetcher: async (...args) => {
			const req = new Request(...args);
			seen.push(req.clone());
			return upstream(req);
		},
	});
	t.mock.method(
		globalThis,
		"fetch",
		(...args: ConstructorParameters<typeof Request>) =>
			standIn.app.request(...args),
	);
	return { standIn, seen };
}

const milpacUpstream = () => Response.json(upstreamMilpac);

const positionOf = async (discordId: string) => {
	const milpac = await getMilpacByDiscordId(discordId);
	return typeof milpac === "string" ? milpac : milpac.primary.positionTitle;
};

test("an account with no set state gets the real answer, with the bot's token", async (t) => {
	const { seen } = start(t, milpacUpstream);
	assert.equal(await positionOf("111"), upstreamPosition);
	assert.equal(seen.length, 1);
	assert.equal(seen[0]?.url, "http://upstream.test/api/v1/milpac/discord/111");
	assert.equal(
		seen[0]?.headers.get("authorization"),
		`Bearer ${env.cavApiToken}`,
	);
});

test("a set state answers the account's milpac lookup", async (t) => {
	const { standIn, seen } = start(t, milpacUpstream);
	for (const [id, state, read] of [
		["1", "active", "2/B/1-7"],
		["2", "discharged", "Discharged"],
		["3", "dishonorably-discharged", "Dishonorably Discharged"],
		["4", "retired", "Retired"],
		["5", "none", "not_found"],
		["6", "unreadable", "failed"],
	] as const) {
		standIn.setState(id, state);
		assert.equal(await positionOf(id), read, state);
	}
	assert.equal(seen.length, 0);
	assert.equal(await positionOf("7"), upstreamPosition);
	standIn.setState("2", "real");
	assert.equal(await positionOf("2"), upstreamPosition);
});

test("any other request passes through unchanged, for a set account too", async (t) => {
	const { standIn, seen } = start(
		t,
		() => new Response("upstream", { status: 418, headers: { "x-up": "1" } }),
	);
	standIn.setState("111", "none");
	const res = await standIn.app.request(
		"http://stand-in.test/api/v1/milpac/gamertag/111?q=1",
		{
			method: "POST",
			headers: { Authorization: "Bearer token", "Content-Type": "text/plain" },
			body: "the body",
		},
	);
	assert.equal(res.status, 418);
	assert.equal(res.headers.get("x-up"), "1");
	assert.equal(await res.text(), "upstream");

	const [req] = seen;
	assert.ok(req);
	assert.equal(req.method, "POST");
	assert.equal(req.url, "http://upstream.test/api/v1/milpac/gamertag/111?q=1");
	assert.equal(req.headers.get("authorization"), "Bearer token");
	assert.equal(await req.text(), "the body");
});
