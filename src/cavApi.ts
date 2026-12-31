import { type ArkErrors, type } from "arktype";
import { env } from "./env.ts";
import { log } from "./log.ts";

// Why a 7Cav API lookup has no answer to show.
export type LookupMiss = "not_found" | "failed" | "unreadable";

// The API writes each date as YYYY-MM-DD. new Date reads that form as UTC midnight.
const isoDay = type("string.date.iso.date").pipe((day) => new Date(day));

const Position = type({ positionTitle: "string" });
const MilpacRecord = type({
	recordType: "string",
	recordDetails: "string",
	recordDate: isoDay,
});

// The record types that can start or end a member's service.
export const serviceRecordTypes = new Set([
	"RECORD_TYPE_ASSIGNMENT",
	"RECORD_TYPE_TRANSFER",
	"RECORD_TYPE_ELOA",
	"RECORD_TYPE_DISCHARGE",
]);

// The fields of a milpac that the bot reads. The API sends every key, with
// empty strings and empty lists rather than leaving a key out.
export const Milpac = type({
	user: { username: "string" },
	consoleGamertag: "string",
	rank: { rankShort: "string", rankFull: "string", rankImageUrl: "string" },
	realName: "string",
	uniformUrl: "string",
	roster: "string",
	primary: Position,
	secondaries: Position.array(),
	records: MilpacRecord.array(),
	joinDate: isoDay,
	// Empty for a trooper never promoted.
	promotionDate: isoDay.or(type("''").pipe(() => undefined)),
});
export type Milpac = typeof Milpac.infer;

export const getMilpacByDiscordId = (discordId: string) =>
	get(`milpac/discord/${encodeURIComponent(discordId)}`, Milpac);

// The records and awards of a milpac.
export const ServiceHistory = type({
	records: MilpacRecord.array(),
	awards: type({
		awardName: "string",
		awardDetails: "string",
		awardDate: isoDay,
	}).array(),
});
export type ServiceHistory = typeof ServiceHistory.infer;

export const getServiceHistory = (username: string) =>
	get(
		`milpacs/profile/username/${encodeURIComponent(username)}`,
		ServiceHistory,
	);

// Whose milpac a forum username finds, and the Discord account it names, empty
// for none.
export const MilpacOwner = type({
	// The forum user ID.
	user: { userId: "string" },
	discordId: "string",
});

// The panel words a failed look and tries again, so it pages no one.
export const getMilpacOwner = (username: string) =>
	get(
		`milpacs/profile/username/${encodeURIComponent(username)}`,
		MilpacOwner,
		"warn",
	);

export const getMilpacByGamertag = (gamertag: string) =>
	get(`milpac/gamertag/${encodeURIComponent(gamertag)}`, Milpac);

// The members holding a position whose title contains `search`, keyed by
// milpac ID. A search that matches no one gets an empty roster, not a 404.
const Roster = type({
	profiles: type.Record("string", {
		// userId is the forum user ID.
		user: { userId: "string", username: "string" },
		rank: { rankFull: "string" },
		uniformUrl: "string",
		primary: Position,
		secondaries: Position.array(),
		// UTC, as "2026-05-15 13:04:05". Read per member, so one bad date
		// skips one member and not the roster.
		lastForumPostDate: "string",
		// The Discord account the milpac names, empty or absent for none.
		"discordId?": "string | null",
	}),
});
export type Roster = typeof Roster.infer;

export const searchRosterByPosition = (search: string) =>
	get(`milpacs/position/search/${encodeURIComponent(search)}`, Roster);

// One LOA per LOA thread. The dates are YYYY-MM-DD, or empty on a
// needs-review LOA, so they are read per LOA.
const Loas = type({
	loas: type({
		threadId: "string",
		// Unix seconds.
		postDate: "number",
		subject: { userId: "string", username: "string" },
		startDate: "string",
		endDate: "string",
		state: "string",
		// The rule a needs-review LOA tripped, or a placeholder on any other.
		reviewReason: "string",
	}).array(),
});
export type Loa = (typeof Loas.infer)["loas"][number];

// Every open and upcoming LOA, and those that ended on or after
// `endedSince`'s UTC date. The API refuses a date over 365 days before its
// own UTC today.
export const getLoas = (endedSince: Date) =>
	get(`loas?endedSince=${endedSince.toISOString().slice(0, 10)}`, Loas);

// Every open and upcoming LOA, and the needs-review LOAs posted in the 14
// days before the API's UTC today.
export const getCurrentLoas = () => get("loas", Loas);

// Every milpacs rank in display order, most senior first. One entry, Tester,
// is no rank.
const Ranks = type({
	ranks: type({ rankShort: "string", rankFull: "string" }).array(),
});

export const getRanks = () => get("milpacs/ranks", Ranks);

// The uniform image is named for the milpac's ID, as in .../roster_uniforms/0/456.jpg.
export function profileUrl(milpac: Pick<Milpac, "uniformUrl">) {
	const id = /\/\d+\/(\d+)\.jpg/.exec(milpac.uniformUrl)?.[1];
	return id && `https://7cav.us/rosters/profile/${id}`;
}

// An LOA thread's forum address, or undefined when its thread ID doesn't read.
export const threadUrl = (threadId: string) =>
	/^\d+$/.test(threadId) ? `https://7cav.us/threads/${threadId}/` : undefined;

// Runs `fn` on every item, at most 10 at a time to spare the API, keeping
// the items' order.
export async function fetchEach<T, R>(
	items: readonly T[],
	fn: (item: T) => Promise<R>,
) {
	const out: R[] = [];
	// The workers share one iterator, so each item goes to exactly one of them.
	const queue = items.entries();
	const worker = async () => {
		for (const [i, item] of queue) out[i] = await fn(item);
	};
	await Promise.all(Array.from({ length: 10 }, worker));
	return out;
}

const parseJson = type("string.json.parse");

async function get<T>(
	path: string,
	schema: (data: unknown) => T | ArkErrors,
	failure: "warn" | "error" = "error",
): Promise<T | LookupMiss> {
	const started = performance.now();
	const latency = () => Math.trunc(performance.now() - started);
	let response: Response;
	let body: string;
	try {
		response = await fetch(`${env.cavApiOrigin}/api/v1/${path}`, {
			headers: { Authorization: `Bearer ${env.cavApiToken}` },
			signal: AbortSignal.timeout(5000),
		});
		body = await response.text();
	} catch (err) {
		log[failure]("cav_api_failed", { path, latency_ms: latency(), err });
		return "failed";
	}

	const call = { path, status: response.status, latency_ms: latency() };
	if (response.status === 404) {
		log.info("cav_api_call", call);
		return "not_found";
	}
	if (!response.ok) {
		log[failure]("cav_api_failed", call);
		return "failed";
	}
	const json = parseJson(body);
	const out = json instanceof type.errors ? json : schema(json);
	if (out instanceof type.errors) {
		log[failure]("cav_api_unreadable", { ...call, problems: out.summary });
		return "unreadable";
	}
	log.info("cav_api_call", call);
	return out;
}
