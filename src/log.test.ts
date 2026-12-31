import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type ErrorEvent, flush, init } from "@sentry/node";
import { log } from "./log.ts";

const sent: ErrorEvent[] = [];
init({
	dsn: "https://key@sentry.invalid/1",
	defaultIntegrations: false,
	beforeSend: (event) => {
		sent.push(event);
		return null;
	},
});

describe("log.error", () => {
	it("sends an ERROR line to Sentry, and no other level", async (t) => {
		t.mock.method(process.stdout, "write", () => true);

		log.warn("expected_failure");
		log.error("command_failed", {
			command: "milpac",
			err: new TypeError("boom"),
		});
		log.error("roster_empty", { department: "S6", err: "answered 500" });
		await flush(1000);

		const [thrown, reported] = sent;
		assert.equal(sent.length, 2);
		assert.equal(thrown?.exception?.values?.[0]?.type, "TypeError");
		assert.equal(thrown?.tags?.command, "milpac");
		// An err with no stack still names its line, and keeps its value.
		assert.equal(reported?.message, "roster_empty");
		assert.equal(reported?.extra?.err, "answered 500");
	});
});
