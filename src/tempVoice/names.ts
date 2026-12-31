import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

// The names a member can give a spawned channel with one press: each built
// from the owner's billets, as a button on the ownership notice (GLOSSARY.md).

// What a knock channel's name starts with (GLOSSARY.md).
export const knockPrefix = "🚦 ";

// One row of buttons.
const maxSuggestions = 5;

// A billet's unit: "A/3-7", "1/1/A/3-7", "1/2/D/DEVCOM", or a bare battalion,
// "3-7". A bare word such as "MP" is no unit.
const unitPath = /^(?:[0-9A-Z]+\/)+(?:\d+-\d+|[A-Z]+)$|^\d+-\d+$/;
// The department a staff billet starts with: "S6", "RRD", "NCOA".
const department = /^[A-Z][A-Z0-9]+$/;

// The positions, as a billet names them without its unit, that add a name to
// the unit's lounges.
const hqPositions = new Set([
	"Commander",
	"Commanding Officer",
	"Executive Officer",
	"First Sergeant",
	"Sergeant Major",
]);
// SP is section practice.
const spPositions = new Set(["Section Leader", "Assistant Section Leader"]);

// The names to offer for a member's billets, given as position titles. The
// ones related to `scope`, the hub's base string and category name, come
// first, then the rest, each in billet order.
export function suggestNames(billets: readonly string[], scope: string) {
	const lower = scope.toLowerCase();
	const scopeWords = lower.split(/[^\p{L}\p{N}]+/u);
	// Each name once, in the order first added, with whether it is related.
	const names = new Map<string, boolean>();
	const add = (name: string, related: boolean) =>
		names.set(name, related || names.get(name) === true);

	for (const title of billets) {
		const words = title.split(/\s+/).filter(Boolean);
		const unit = words.find((word) => unitPath.test(word));
		if (!unit) {
			const [word] = words;
			if (word && department.test(word))
				add(
					`${word} Lounge`,
					scopeWords.some(
						(w) => w === word.toLowerCase() || w.startsWith("department"),
					),
				);
			continue;
		}
		const position = words.toSpliced(words.indexOf(unit), 1).join(" ");
		// Battalion first: 1/1/A/3-7 is 3-7, A/3-7, 1/A/3-7 and 1/1/A/3-7.
		const parts = unit.split("/");
		const levels = parts.map((_, i) => parts.slice(-1 - i).join("/"));
		const related = levels.some((level) => lower.includes(level.toLowerCase()));
		for (const level of levels) add(`${level} Lounge`, related);
		if (hqPositions.has(position))
			add(`${knockPrefix}${unit} HQ`, related || scopeWords.includes("hq"));
		else if (spPositions.has(position)) add(`${unit} SP`, related);
	}
	return [...names]
		.sort(([, a], [, b]) => Number(b) - Number(a))
		.slice(0, maxSuggestions)
		.map(([name]) => name);
}

// A button names the channel and its new name, so a press needs no stored
// state and works after a restart. The ID is the Go bot's, as lockButtonId is.
export const suggestionId = /^voice-rename::name::(\d+)::(.+)$/;

export const suggestionRow = (channelId: string, names: readonly string[]) =>
	new ActionRowBuilder<ButtonBuilder>().addComponents(
		names.map((name) =>
			new ButtonBuilder()
				.setCustomId(`voice-rename::name::${channelId}::${name}`)
				.setLabel(name)
				.setStyle(ButtonStyle.Primary),
		),
	);
