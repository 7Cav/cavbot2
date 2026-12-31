import type { HubRefusal } from "../../src/tempVoice/hubs.ts";

type Refused = { refused: HubRefusal } | { refused: "discord"; why: string };

const refusals: Record<HubRefusal, string> = {
	"no-guild": "Discord hasn't sent the server yet. Try again in a moment.",
	"category-gone": "That category is no longer in the server. Choose another.",
	"channel-gone":
		"That channel is no longer a voice channel in the server. Choose another.",
	"no-category": "That channel has no category. Move it into one first.",
	"already-hub": "That channel is already a hub.",
	gone: "Someone removed this hub, so nothing was saved.",
	stale:
		"Someone saved this hub after you opened this form, so your changes were not saved. Their save is at the top of the change log. Your changes are still in the form, over their settings. Save again to keep them.",
	broken:
		"This hub's voice channel is gone or has no category, so nothing was saved.",
	ineligible: "One of those roles cannot be a moderator role. Choose again.",
	bitrate: "The server's boost tier no longer allows that bitrate.",
	unchanged: "Those are already this hub's settings, so nothing was saved.",
};

// Why a hub's save was refused, and nothing changed.
export const refusalText = (refusal: Refused) =>
	"why" in refusal
		? `Discord refused the change, so nothing was saved: ${refusal.why}.`
		: refusals[refusal.refused];

// Trimmed, or undefined when it is empty or over the limit, counted in
// characters as the server counts them.
export function fitted(text: string, max: number) {
	const trimmed = text.trim();
	return trimmed && [...trimmed].length <= max ? trimmed : undefined;
}

export const fieldClasses = {
	label: "field-label",
	description: "field-hint",
	error: "errtext",
	input: "field",
};
