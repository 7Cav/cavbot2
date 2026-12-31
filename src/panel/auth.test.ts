import assert from "node:assert/strict";
import { it } from "node:test";
import { returnPath } from "./auth.ts";

// A sign-in redirects to what it came back for, so a path that leaves the
// panel would be an open redirect.
it("comes back only to a path on the panel", () => {
	for (const [raw, back] of [
		["/settings", "/settings"],
		["/settings?saved=warnings#warnings", "/settings?saved=warnings#warnings"],
		["/settings#not/an-id", "/settings"],
		["/x#/../\\host", "/x"],
		["", "/"],
		["settings", "/"],
		["//evil.example", "/"],
		["/\\evil.example", "/"],
		["/\t/evil.example", "/"],
		["https://evil.example/", "/"],
		["/sé", "/"],
		[`/${"a".repeat(9000)}`, "/"],
	]) {
		assert.equal(returnPath(raw ?? ""), back, raw);
	}
});
