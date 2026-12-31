import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { suggestionId, suggestionRow, suggestNames } from "./names.ts";

// The billets are in the forms the live milpacs carry.
describe("the names suggested from a member's billets", () => {
	for (const [what, billets, scope, names] of [
		[
			"a company HQ billet adds a knock HQ",
			["Commander A/3-7"],
			"A/3-7 Voice ▬ A/3-7 ▬",
			["3-7 Lounge", "A/3-7 Lounge", "🚦 A/3-7 HQ"],
		],
		[
			"a battalion HQ billet names the battalion first",
			["3-7 Executive Officer"],
			"3-7 Voice",
			["3-7 Lounge", "🚦 3-7 HQ"],
		],
		[
			"a section leader gets a lounge for each level, and SP",
			["Section Leader 1/1/A/3-7"],
			"3-7 Voice",
			[
				"3-7 Lounge",
				"A/3-7 Lounge",
				"1/A/3-7 Lounge",
				"1/1/A/3-7 Lounge",
				"1/1/A/3-7 SP",
			],
		],
		[
			"an assistant section leader gets SP, in a battalion named by a word",
			["Assistant Section Leader 1/2/D/DEVCOM"],
			"DEVCOM Voice",
			[
				"DEVCOM Lounge",
				"D/DEVCOM Lounge",
				"2/D/DEVCOM Lounge",
				"1/2/D/DEVCOM Lounge",
				"1/2/D/DEVCOM SP",
			],
		],
		[
			"a platoon leader gets lounges only",
			["Platoon Leader 1/A/1-7"],
			"A/1-7 Voice",
			["1-7 Lounge", "A/1-7 Lounge", "1/A/1-7 Lounge"],
		],
		[
			"a billet related to the hub comes before one that is not",
			["S6 Game Staff", "Trooper 1/2/A/1-7"],
			"Voice ▬ A/1-7 ▬",
			[
				"1-7 Lounge",
				"A/1-7 Lounge",
				"2/A/1-7 Lounge",
				"1/2/A/1-7 Lounge",
				"S6 Lounge",
			],
		],
		[
			"a department hub puts staff billets first",
			["Trooper 1/2/A/1-7", "S6 Game Staff"],
			"Department Channel Departmental VC",
			[
				"S6 Lounge",
				"1-7 Lounge",
				"A/1-7 Lounge",
				"2/A/1-7 Lounge",
				"1/2/A/1-7 Lounge",
			],
		],
		[
			"an HQ hub puts the knock HQ first",
			["S3 Squad Operations Staff", "3-7 Executive Officer"],
			"🚦HQ ▬▬▬ Regimental HQ ▬▬▬",
			["🚦 3-7 HQ", "S3 Lounge", "3-7 Lounge"],
		],
		[
			"a department matches a whole word of the scope only",
			["MP Administrator IT", "Trooper 1/A/3-7"],
			"A/3-7 Company",
			["3-7 Lounge", "A/3-7 Lounge", "1/A/3-7 Lounge", "MP Lounge"],
		],
		[
			"a name two billets share shows once, and five at most",
			["Commander A/3-7", "Trooper 1/1/B/3-7"],
			"3-7 Voice",
			[
				"3-7 Lounge",
				"A/3-7 Lounge",
				"🚦 A/3-7 HQ",
				"B/3-7 Lounge",
				"1/B/3-7 Lounge",
			],
		],
		[
			"a billet with no unit and no department gives nothing",
			["Reservist", "Regimental Executive Officer", "Aide to the XO", ""],
			"Voice",
			[],
		],
	] as const)
		it(what, () => assert.deepEqual(suggestNames(billets, scope), names));
});

it("puts the channel and the name in a button, so a press can read them back", () => {
	const [button] = suggestionRow("123", ["🚦 A/3-7 HQ"]).toJSON().components;
	assert.ok(button && "custom_id" in button);
	const [, channelId, name] = suggestionId.exec(button.custom_id) ?? [];
	assert.deepEqual([channelId, name], ["123", "🚦 A/3-7 HQ"]);
});
