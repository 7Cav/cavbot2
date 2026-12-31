import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { timeSince } from "./time.ts";

describe("timeSince", () => {
	for (const [from, to, want] of [
		["2026-08-04", "2026-08-04", "0 days"],
		["2025-08-04", "2026-08-04", "1 year"],
		["2025-07-03", "2026-08-04", "1 year, 1 month, 1 day"],
		["2023-03-10", "2026-08-04", "3 years, 4 months, 25 days"],
		// The days borrowed are February's 28, the month before the end.
		["2026-01-20", "2026-03-04", "1 month, 12 days"],
		["2025-12-20", "2026-01-04", "15 days"],
	] as const) {
		it(`${from} to ${to} is ${want}`, () => {
			assert.equal(timeSince(new Date(from), new Date(to)), want);
		});
	}
});
