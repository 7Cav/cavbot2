import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Milpac } from "../cavApi.ts";
import { gamertagNotFound, gamertagReply } from "./gamertagSearch.ts";
import { lookupFailed, milpacUnreadable } from "./replies.ts";

const found = (uniformUrl: string) =>
	Milpac.assert({
		user: { username: "Spec.Ops" },
		consoleGamertag: "SpecOps",
		rank: { rankShort: "SPC", rankFull: "Specialist", rankImageUrl: "" },
		realName: "Test Trooper",
		uniformUrl,
		roster: "ROSTER_TYPE_COMBAT",
		primary: { positionTitle: "Trooper" },
		secondaries: [],
		records: [],
		joinDate: "2023-01-15",
		promotionDate: "",
	});

describe("gamertag_search", () => {
	it("links the trooper with that gamertag to their roster profile", () => {
		const reply = gamertagReply(
			found("https://7cav.us/data/roster_uniforms/0/456.jpg"),
			"SpecOps",
		).content;

		assert.match(reply, /^✅ /);
		assert.match(reply, /SpecOps/);
		assert.ok(
			reply.includes("[SPC Spec.Ops](<https://7cav.us/rosters/profile/456>)"),
		);
	});

	it("names the trooper without a link when the uniform URL names no milpac", () => {
		const reply = gamertagReply(
			found("https://7cav.us/x.png"),
			"SpecOps",
		).content;

		assert.match(reply, /^✅ /);
		assert.ok(reply.includes("SPC Spec.Ops"));
		assert.doesNotMatch(reply, /\]\(/);
	});

	it("names the gamertag no trooper has, its markdown shown as typed", () => {
		const reply = gamertagReply("not_found", "x_Tag_x").content;

		assert.equal(reply, gamertagNotFound("x_Tag_x"));
		assert.match(reply, /^❌ /);
		assert.ok(reply.includes(String.raw`x\_Tag\_x`));
	});

	for (const [miss, want] of [
		["failed", lookupFailed],
		["unreadable", milpacUnreadable],
	] as const) {
		it(`answers a ${miss} lookup with its own text`, () => {
			assert.equal(gamertagReply(miss, "SpecOps").content, want);
		});
	}
});
