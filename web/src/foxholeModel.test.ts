import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addConfirm, type PastedLine } from "./foxholeModel.ts";

describe("the add Confirm", () => {
	const lines: PastedLine[] = [
		{
			line: 1,
			text: "a",
			memberId: "1",
			matchedBy: "username",
			result: "gets",
		},
		{ line: 2, text: "b", memberId: "2", matchedBy: "id", result: "holding" },
		{
			line: 3,
			text: "a",
			memberId: "1",
			matchedBy: "nickname",
			result: "same-member",
			sameAs: 1,
		},
		{ line: 4, text: "zz", result: "no-match" },
		{
			line: 5,
			text: "pell",
			result: "pick",
			choices: [
				{ memberId: "5", matchedBy: "nickname", result: "gets" },
				{ memberId: "6", matchedBy: "nickname", result: "holding" },
			],
		},
		{
			line: 6,
			text: "pell.r",
			result: "pick",
			choices: [
				{ memberId: "5", matchedBy: "global-name", result: "gets" },
				{ memberId: "7", matchedBy: "global-name", result: "gets" },
			],
		},
	];

	it("posts each line's member and each pick, and counts who gets the role once", () => {
		const { memberIds, gets } = addConfirm(
			lines,
			new Map([
				[5, "5"],
				[6, "5"],
			]),
		);
		assert.deepEqual(memberIds.sort(), ["1", "2", "5"]);
		assert.equal(gets, 2);
	});

	it("posts each line that adds nobody, with why", () => {
		const same = { line: 3, text: "a", reason: "same-member", sameAs: 1 };
		const zz = { line: 4, text: "zz", reason: "no-match" };
		assert.deepEqual(
			addConfirm(
				lines,
				new Map([
					[5, "5"],
					[6, "5"],
				]),
			).unmatched,
			[same, zz, { line: 6, text: "pell.r", reason: "same-member", sameAs: 5 }],
		);
		assert.deepEqual(addConfirm(lines, new Map()).unmatched, [
			same,
			zz,
			{ line: 5, text: "pell", reason: "none-picked", matches: 2 },
			{ line: 6, text: "pell.r", reason: "none-picked", matches: 2 },
		]);
	});

	it("leaves out a pick line with no pick, and a pick that already holds the role gets nothing", () => {
		const { memberIds, gets } = addConfirm(lines, new Map());
		assert.deepEqual({ memberIds, gets }, { memberIds: ["1", "2"], gets: 1 });
		assert.equal(addConfirm(lines, new Map([[5, "6"]])).gets, 1);
	});
});
