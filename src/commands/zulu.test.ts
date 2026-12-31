import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MessageFlags } from "discord.js";
import { dateNeedsTime, invalidDate, invalidTime, zuluReply } from "./zulu.ts";

const now = new Date("2026-08-04T17:39:01Z");

// The epoch of each Discord timestamp token in a reply, by style.
function epochs(content = "") {
	return Object.fromEntries(
		[...content.matchAll(/<t:(\d+):([fR])>/g)].map(([, epoch, style]) => [
			style,
			Number(epoch) * 1000,
		]),
	);
}

describe("zulu", () => {
	it("gives the current Zulu time with no arguments", () => {
		const reply = zuluReply(now, null, null);

		assert.match(reply.content ?? "", /17:39:01 04AUG26/);
		assert.equal(reply.flags, undefined);
	});

	// Expected instants are literals, so a parser that agrees with itself still fails.
	// The echo opens the reply so the member can check what the bot understood.
	for (const [name, at, time, date, want, echo] of [
		[
			"a time still ahead is today",
			now,
			"2300",
			null,
			"2026-08-04T23:00Z",
			"2300Z 04AUG26",
		],
		[
			"a time gone by is tomorrow",
			new Date("2026-08-04T23:30Z"),
			"2300",
			null,
			"2026-08-05T23:00Z",
			"2300Z 05AUG26",
		],
		[
			"a time exactly now is tomorrow",
			new Date("2026-08-04T23:00Z"),
			"2300",
			null,
			"2026-08-05T23:00Z",
			"2300Z 05AUG26",
		],
		[
			"a past date stays past",
			now,
			"2300",
			"1MAY24",
			"2024-05-01T23:00Z",
			"2300Z 01MAY24",
		],
		["canonical", now, "1830", "10NOV25", "2025-11-10T18:30Z", "1830Z 10NOV25"],
		[
			"lowercase month",
			now,
			"0000",
			"10nov25",
			"2025-11-10T00:00Z",
			"0000Z 10NOV25",
		],
		[
			"lowercase z suffix",
			now,
			"1830z",
			"10NOV25",
			"2025-11-10T18:30Z",
			"1830Z 10NOV25",
		],
		[
			"uppercase Z suffix",
			now,
			"1830Z",
			"10NOV25",
			"2025-11-10T18:30Z",
			"1830Z 10NOV25",
		],
	] as const) {
		it(`posts a given time in each viewer's zone: ${name}`, () => {
			const reply = zuluReply(at, time, date);

			const wanted = Date.parse(want);
			assert.deepEqual(epochs(reply.content), { f: wanted, R: wanted });
			assert.ok(reply.content?.startsWith(echo), reply.content);
			assert.equal(reply.flags, undefined);
		});
	}

	// Each refusal names the field to fix: naming the one the member got right is worse.
	for (const [name, time, date, want] of [
		["a date without a time", null, "01MAY26", dateNeedsTime],
		["three digit day", "1830", "100NOV25", invalidDate],
		["unknown month", "1830", "10ZZZ25", invalidDate],
		["non-numeric day", "1830", "XXNOV25", invalidDate],
		["single digit year", "1830", "11NOV5", invalidDate],
		["all letters", "1830", "BADDATE", invalidDate],
		["day out of range for month", "1830", "31FEB26", invalidDate],
		["short time", "183", "10NOV25", invalidTime],
		["non-numeric time", "XX30", "10NOV25", invalidTime],
		["hour out of range", "2500", "10NOV25", invalidTime],
		["minute out of range", "1861", "10NOV25", invalidTime],
		["words", "half past six", null, invalidTime],
	] as const) {
		it(`refuses ${name} to the member alone`, () => {
			const reply = zuluReply(now, time, date);

			assert.equal(reply.content, want);
			assert.equal(reply.flags, MessageFlags.Ephemeral);
		});
	}
});
