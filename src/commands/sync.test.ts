import assert from "node:assert/strict";
import { it } from "node:test";
import { log } from "../log.ts";
import { retrySync } from "./sync.ts";

const minute = 60_000;

it("retries the sync, doubling the wait up to 30 minutes, until Discord takes the overwrite", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	// The level is the contract: only the first failure pages through Sentry.
	const levels: string[] = [];
	for (const level of ["warn", "error"] as const)
		t.mock.method(log, level, () => levels.push(level));

	const triedAt: number[] = [];
	let now = 0;
	const done = retrySync(async () => {
		triedAt.push(now);
		if (triedAt.length < 8) throw new Error("503");
	});
	for (; now < 100; now++) {
		await new Promise(setImmediate);
		t.mock.timers.tick(minute);
	}
	await done;

	assert.deepEqual(triedAt, [0, 1, 3, 7, 15, 31, 61, 91]);
	assert.deepEqual(levels, ["error", ...Array(6).fill("warn")]);
});
