import assert from "node:assert/strict";
import {
	afterEach,
	beforeEach,
	describe,
	it,
	mock,
	type TestContext,
} from "node:test";
import { createGatewayWatch } from "./gatewayWatch.ts";
import { log } from "./log.ts";

const minute = 60_000;

describe("gateway watch", () => {
	beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
	afterEach(() => mock.timers.reset());

	// The level is the contract, since an ERROR line pages. Mocks log, not
	// stdout: the test runner reads its results from stdout.
	function capture(t: TestContext) {
		const lines: string[] = [];
		for (const level of ["info", "error"] as const)
			t.mock.method(log, level, () => lines.push(level));
		return lines;
	}

	it("pages once for an outage that lasts a minute, and again for the next one", (t) => {
		const lines = capture(t);
		const watch = createGatewayWatch();
		watch.offline();
		mock.timers.tick(minute / 2);
		watch.offline();
		mock.timers.tick(minute / 2 - 1);
		assert.deepEqual(lines, []);
		mock.timers.tick(1);
		assert.deepEqual(lines, ["error"]);
		watch.offline();
		mock.timers.tick(10 * minute);
		assert.deepEqual(lines, ["error"]);
		watch.online();
		watch.offline();
		mock.timers.tick(minute);
		assert.deepEqual(lines, ["error", "info", "error"]);
	});

	it("sends nothing for an outage that ends sooner", (t) => {
		const lines = capture(t);
		const watch = createGatewayWatch();
		watch.offline();
		mock.timers.tick(minute - 1);
		watch.online();
		mock.timers.tick(minute);
		assert.deepEqual(lines, []);
	});
});
