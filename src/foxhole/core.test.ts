import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rankLadder } from "../rankLadder.ts";
import {
	type FoxholeRecord,
	findRoleIds,
	holderList,
	type Member,
	matchLines,
	maxPasteLines,
	misses,
	plan,
	roleNames,
	rosterRows,
} from "./core.ts";

const roleIds = { internal: "ri", external: "re" };
const ladder = rankLadder({ ranks: { SGT: "sgt" }, discharged: "dis" });

function member(
	id: string,
	username: string,
	roleIds: string[] = [],
	names: { nick?: string; globalName?: string } = {},
): Member {
	return {
		id,
		username,
		nick: names.nick ?? null,
		globalName: names.globalName ?? null,
		roleIds,
	};
}

const byId = (list: Member[]) => new Map(list.map((m) => [m.id, m]));

function record(
	memberId: string,
	fields: Partial<FoxholeRecord> = {},
): FoxholeRecord {
	return {
		memberId,
		note: "",
		approvedInternal: false,
		approvedExternal: false,
		displayName: `seen-${memberId}`,
		username: `seen-${memberId}`,
		...fields,
	};
}
const records = (list: FoxholeRecord[]) =>
	new Map(list.map((r) => [r.memberId, r]));

describe("finding the Foxhole roles", () => {
	it("takes a role by its exact name, and none when two roles share it", () => {
		assert.deepEqual(
			findRoleIds([
				{ id: "1", name: roleNames.internal },
				{ id: "2", name: roleNames.external },
				{ id: "3", name: roleNames.external },
				{ id: "4", name: roleNames.internal.toLowerCase() },
			]),
			{ internal: "1" },
		);
	});
});

describe("the holder list", () => {
	it("lists holders and approved Foxholers with their flags, and notes on anyone else apart", () => {
		const members = byId([
			member("a", "alpha", ["ri"]),
			member("b", "bravo", ["ri", "sgt", "dis"]),
			member("c", "charlie", ["re"]),
			member("d", "delta", ["ri", "sgt"], { nick: "Aardvark" }),
			member("f", "foxtrot"),
			member("h", "hotel"),
		]);
		const { holders, noRole } = holderList(
			members,
			records([
				record("c", { approvedInternal: true }),
				record("e", { approvedExternal: true, displayName: "echo" }),
				record("f", { note: "ask about it" }),
				record("g", { note: "left", displayName: "golf" }),
			]),
			roleIds,
			ladder,
		);
		assert.deepEqual(
			holders.map((h) => [h.displayName, h.flags]),
			[
				["Aardvark", []],
				["alpha", ["no-rank-role"]],
				["bravo", ["discharged"]],
				["charlie", ["no-rank-role", "approved-no-internal"]],
				["echo", ["not-in-server"]],
			],
		);
		assert.deepEqual(
			noRole.map((r) => r.id),
			["f", "g"],
		);
	});
});

describe("reading the Add members paste box", () => {
	const members = byId([
		member("100000000000000001", "alpha", [], { nick: "Al" }),
		member("100000000000000002", "bravo", ["ri"], { globalName: "Bee" }),
		member("100000000000000003", "twin", [], { nick: "Same" }),
		member("100000000000000004", "other", [], { globalName: "same" }),
		...Array.from({ length: 6 }, (_, i) =>
			member(`9${i}`, `crowd${i}`, [], { nick: "Crowd" }),
		),
	]);
	const read = (text: string) => {
		const out = matchLines(text, members, roleIds, "internal");
		assert.ok("lines" in out);
		return out.lines;
	};

	it("matches each line whole by mention, ID, username, nickname or global name, ignoring case", () => {
		assert.deepEqual(
			read(
				"<@100000000000000001>\n\n  @ALPHA  \nal\nbee\n100000000000000002\n<@!100000000000000009>\n100000000000000009\nalph\nsame\ncrowd",
			).map((l) => {
				const { line, result } = l;
				switch (l.result) {
					case "gets":
					case "holding":
						return [line, result, l.memberId, l.matchedBy];
					case "same-member":
						return [line, result, l.memberId, l.sameAs];
					case "pick":
						return [line, result, l.choices.map((c) => c.memberId)];
					case "too-many":
						return [line, result, l.matches];
					default:
						return [line, result];
				}
			}),
			[
				[1, "gets", "100000000000000001", "id"],
				// Blank lines count in the numbering.
				[3, "same-member", "100000000000000001", 1],
				[4, "same-member", "100000000000000001", 1],
				[5, "holding", "100000000000000002", "global-name"],
				[6, "same-member", "100000000000000002", 5],
				[7, "no-such-id"],
				[8, "no-such-id"],
				[9, "no-match"],
				[10, "pick", ["100000000000000003", "100000000000000004"]],
				[11, "too-many", 6],
			],
		);
	});

	it("weighs a pick's choices against the lines that name one member", () => {
		const [pick] = read("same\nother");
		assert.ok(pick?.result === "pick");
		assert.deepEqual(
			pick.choices.map((c) => c.result),
			["gets", "same-member"],
		);
	});

	it("refuses a paste over the line limit", () => {
		assert.deepEqual(
			matchLines(
				"x\n\n".repeat(maxPasteLines + 1),
				members,
				roleIds,
				"internal",
			),
			{ refused: "too-many-lines" },
		);
	});
});

describe("planning a Foxhole action", () => {
	const members = byId([
		member("a", "zulu", ["ri", "re"]),
		member("b", "alpha", ["ri"]),
		member("c", "mike", ["re"]),
		member("d", "kilo"),
	]);
	const recs = records([
		record("a", { approvedExternal: true }),
		record("c", { approvedInternal: true }),
		record("e", { approvedInternal: true, displayName: "echo" }),
	]);
	const planned = (spec: Parameters<typeof plan>[0]) =>
		plan(spec, members, recs, roleIds).map((p) =>
			[p.role, p.displayName, p.skip, p.clearApproval].filter(
				(v) => v !== undefined,
			),
		);

	it("purges External holders before Internal, each by name, and only the role changes its preview showed", () => {
		assert.deepEqual(planned({ kind: "purge", scope: "both" }), [
			["external", "mike"],
			["external", "zulu"],
			["internal", "alpha"],
			["internal", "zulu"],
		]);
		// zulu holds External again, but only their Internal was posted, and
		// mike lost Internal after the preview.
		assert.deepEqual(
			planned({
				kind: "purge",
				scope: "both",
				pairs: [
					{ id: "a", role: "internal" },
					{ id: "c", role: "internal" },
				],
			}),
			[
				["internal", "mike", "not-holding"],
				["internal", "zulu"],
			],
		);
	});

	it("re-adds Internal approvals then External, skipping holders and members who left", () => {
		assert.deepEqual(planned({ kind: "re_add" }), [
			["internal", "echo", "left"],
			["internal", "mike"],
			["external", "zulu", "holding"],
		]);
	});

	it("adds once per member in the order given", () => {
		assert.deepEqual(
			planned({
				kind: "add",
				role: "external",
				memberIds: ["d", "b", "d", "a", "x"],
			}),
			[
				["external", "kilo"],
				["external", "alpha"],
				["external", "zulu", "holding"],
				["external", "x", "left"],
			],
		);
	});

	it("removes by name, and marks only the approvals its preview named to clear", () => {
		assert.deepEqual(
			planned({
				kind: "removal",
				role: "internal",
				memberIds: ["a", "d", "b"],
				clearApprovals: ["a"],
			}),
			[
				["internal", "alpha"],
				["internal", "kilo", "not-holding"],
				["internal", "zulu", true],
			],
		);
	});

	it("adds a roster once per Discord ID under each trooper's forum name", () => {
		const spec = {
			kind: "roster_add",
			unit: "D/ACD",
			troopers: [
				{ trooper: "Kilo.K", memberId: "d" },
				{ trooper: "None.N" },
				{ trooper: "Kilo.K", memberId: "d" },
				{ trooper: "Alpha.A", memberId: "b" },
				{ trooper: "Ex.X", memberId: "x" },
			],
		} as const;
		assert.deepEqual(
			plan(spec, members, recs, roleIds).map((p) => [p.trooper, p.skip]),
			[
				["Kilo.K", undefined],
				["Alpha.A", "holding"],
				["Ex.X", "left"],
			],
		);
	});

	it("previews a roster add by forum username", () => {
		assert.deepEqual(
			rosterRows(
				[
					{ username: "Zed", discordId: "c" },
					{ username: "amy", discordId: "b" },
					{ username: "Ben", discordId: " " },
					{ username: "cal", discordId: "x" },
				],
				members,
				roleIds,
			).map((r) => [r.trooper, r.result]),
			[
				["amy", "holding"],
				["Ben", "no-discord"],
				["cal", "not-in-server"],
				["Zed", "gets"],
			],
		);
	});
});

describe("a report's misses", () => {
	it("are the failed members, then those never reached, in report order", () => {
		const m = (id: string) => ({
			id,
			displayName: id,
			username: id,
			role: "internal" as const,
		});
		assert.deepEqual(
			misses([
				{ ...m("a"), result: "pending" },
				{ ...m("b"), result: "failed", failure: "no" },
				{ ...m("c"), result: "changed" },
				{ ...m("d"), result: "skipped", skip: "left" },
				{ ...m("e"), result: "failed", failure: "no" },
			]).map((x) => x.id),
			["b", "e", "a"],
		);
	});
});
