import assert from "node:assert/strict";
import { it } from "node:test";
import { safeName } from "./downloads.ts";

it("makes a speaker's name one that Windows, macOS and Linux take", () => {
	for (const [name, want] of [
		["SGT.Example.A", "SGT.Example.A"],
		['a/b\\c:d*e?f"g<h>i|j', "a_b_c_d_e_f_g_h_i_j"],
		["../../etc", "_.._etc"],
		[" . .hidden ", "hidden"],
		["con", "_con"],
		["NUL.x", "_NUL.x"],
		["Conrad", "Conrad"],
		// Turns the text after it around, so a file can look like another type.
		["a‮ggo.exe\n", "aggo.exe"],
		["é", "é"],
		["\ud800", "�"],
		["...", "Unnamed"],
		["🎖".repeat(60), "🎖".repeat(50)],
	] as const)
		assert.equal(safeName(name), want);
});
