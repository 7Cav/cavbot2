import assert from "node:assert/strict";
import {
	afterEach,
	beforeEach,
	describe,
	it,
	mock,
	type TestContext,
} from "node:test";
import {
	Collection,
	GatewayRateLimitError,
	type Guild,
	type GuildMember,
	Status,
} from "discord.js";
import { log } from "./log.ts";
import { createMemberList } from "./memberList.ts";

const guildId = "100";

type Request = {
	nonce: string;
	resolve: () => void;
	reject: (err: unknown) => void;
};

// A guild whose members.fetch waits until the test answers it.
function fakeGuild() {
	const requests: Request[] = [];
	const cache = new Collection<string, GuildMember>();
	const guild = {
		id: guildId,
		available: true,
		shard: { status: Status.Ready },
		members: {
			cache,
			fetch: ({ nonce }: { nonce: string }) =>
				new Promise<void>((resolve, reject) =>
					requests.push({ nonce, resolve, reject }),
				),
		},
	};
	return { guild, asGuild: guild as unknown as Guild, requests, cache };
}

const chunk = (nonce: string, index: number, count: number) => ({
	nonce,
	index,
	count,
	notFound: [],
});

const lastRequest = (requests: Request[]) => {
	const request = requests.at(-1);
	assert.ok(request, "the bot asked for the list");
	return request;
};

// Lets the tracker's awaits run.
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Mocks log, not stdout: the test runner reads its results from stdout.
function captureLog(t: TestContext) {
	const lines: { level: string; msg: string }[] = [];
	for (const level of ["info", "warn", "error"] as const)
		t.mock.method(log, level, (msg: string) => lines.push({ level, msg }));
	return (msg: string) => lines.filter((line) => line.msg === msg);
}

describe("member list", () => {
	// The tracker's waits run on mock timers, so no test waits in real time.
	beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"] }));
	afterEach(() => mock.timers.reset());

	it("holds no members until every part arrives", async (t) => {
		captureLog(t);
		const list = createMemberList(guildId);
		const { asGuild, requests, cache } = fakeGuild();
		cache.set("1", {} as GuildMember);
		list.guildAvailable(asGuild);
		const { nonce, resolve } = lastRequest(requests);

		list.chunkArrived(asGuild, chunk(nonce, 0, 2));
		list.chunkArrived(asGuild, chunk("someone-else", 1, 2));
		assert.deepEqual(list.read(), {
			status: "arriving",
			connected: true,
			partsReceived: 1,
			partsExpected: 2,
		});

		list.chunkArrived(asGuild, chunk(nonce, 1, 2));
		resolve();
		await settle();
		const read = list.read();
		assert.equal(read.status, "complete");
		cache.clear();
		assert.ok(read.status === "complete" && read.members.has("1"));
	});

	it("asks again once a refusal's retry_after has passed", async (t) => {
		captureLog(t);
		const list = createMemberList(guildId);
		const { asGuild, requests } = fakeGuild();
		list.guildAvailable(asGuild);
		const first = lastRequest(requests);
		first.reject(
			new GatewayRateLimitError(
				{
					opcode: 8,
					retry_after: 12.5,
					meta: { guild_id: guildId, nonce: first.nonce },
				},
				{},
			),
		);
		await settle();
		assert.deepEqual(list.read(), {
			status: "refused",
			connected: true,
			retryAt: new Date(12_500),
			partsReceived: 0,
			partsExpected: 0,
		});

		mock.timers.tick(12_499);
		await settle();
		assert.equal(requests.length, 1);
		mock.timers.tick(1);
		await settle();
		assert.equal(requests.length, 2);
		assert.notEqual(lastRequest(requests).nonce, first.nonce);
		assert.equal(list.read().status, "arriving");
	});

	it("asks again at once when the parts stall", async (t) => {
		captureLog(t);
		const list = createMemberList(guildId);
		const { asGuild, requests } = fakeGuild();
		list.guildAvailable(asGuild);
		mock.timers.tick(30_000);
		lastRequest(requests).reject(new Error("timed out"));
		await settle();
		assert.equal(requests.length, 2);
	});

	it("keeps an earlier connect's answer out of the list", async (t) => {
		captureLog(t);
		const list = createMemberList(guildId);
		const { asGuild, requests } = fakeGuild();
		list.guildAvailable(asGuild);
		const old = lastRequest(requests);
		list.guildAvailable(asGuild);
		const fresh = lastRequest(requests);

		list.chunkArrived(asGuild, chunk(old.nonce, 0, 1));
		old.resolve();
		await settle();
		assert.deepEqual(list.read(), {
			status: "arriving",
			connected: true,
			partsReceived: 0,
			partsExpected: 0,
		});

		fresh.resolve();
		await settle();
		assert.equal(list.read().status, "complete");
	});

	it("reports a list still partial after five minutes once", async (t) => {
		const lines = captureLog(t);
		const list = createMemberList(guildId);
		const { asGuild, requests } = fakeGuild();
		list.guildAvailable(asGuild);

		mock.timers.tick(5 * 60_000);
		await settle();
		assert.equal(list.read().status, "late");
		assert.deepEqual(lines("member_list_late"), [
			{ level: "error", msg: "member_list_late" },
		]);

		lastRequest(requests).resolve();
		await settle();
		assert.equal(list.read().status, "complete");
	});

	it("stops asking while the guild is out", async (t) => {
		captureLog(t);
		const list = createMemberList(guildId);
		const { guild, asGuild, requests } = fakeGuild();
		list.guildAvailable(asGuild);
		guild.available = false;
		guild.shard.status = Status.Reconnecting;
		mock.timers.tick(30_000);
		lastRequest(requests).reject(new Error("timed out"));
		await settle();
		assert.equal(requests.length, 1);
		assert.deepEqual(list.read(), { status: "no_guild", connected: false });
	});
});
