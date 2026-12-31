import { Hono } from "hono";

// A stand-in for the 7Cav API that forwards every request to the real one,
// except a milpac lookup by Discord ID for an account a pass has set a state
// for. real clears an account's state.
export const milpacStates = [
	"active",
	"discharged",
	"dishonorably-discharged",
	"retired",
	"none",
	"unreadable",
	"real",
] as const;
export type MilpacState = (typeof milpacStates)[number];
type SetState = Exclude<MilpacState, "real">;

// A discharge's positions are the milpacs' own, verbatim (GLOSSARY.md).
const positions = {
	active: "2/B/1-7",
	discharged: "Discharged",
	"dishonorably-discharged": "Dishonorably Discharged",
	retired: "Retired",
} satisfies Record<Exclude<SetState, "none" | "unreadable">, string>;

// The Milpac shape src/cavApi.ts reads, with a placeholder name and rank.
const smokeMilpac = (position: string) => ({
	user: { username: "Smoke.Milpac" },
	consoleGamertag: "",
	rank: { rankShort: "PVT", rankFull: "Private", rankImageUrl: "" },
	realName: "Smoke Milpac",
	uniformUrl: "",
	roster: "ROSTER_TYPE_COMBAT",
	primary: { positionTitle: position },
	secondaries: [],
	records: [],
	joinDate: "2020-01-01",
	promotionDate: "",
});

// fetch sets these itself, and the upstream's Host is its own.
const unsentRequestHeaders = [
	"host",
	"connection",
	"keep-alive",
	"transfer-encoding",
	"te",
	"upgrade",
];
// fetch hands back the body decoded, so the encoding and length go too.
const unsentResponseHeaders = [
	"connection",
	"keep-alive",
	"transfer-encoding",
	"content-encoding",
	"content-length",
];

export function cavApiStandIn(opts: {
	upstream: string;
	log: (line: string) => void;
	fetcher?: typeof fetch;
}) {
	const fetcher = opts.fetcher ?? fetch;
	const upstream = new URL(opts.upstream).origin;
	const states = new Map<string, SetState>();
	const app = new Hono();

	app.get("/api/v1/milpac/discord/:id", async (c, next) => {
		const id = c.req.param("id");
		const state = states.get(id);
		if (!state) return next();
		opts.log(`7Cav API stand-in: answered the milpac for ${id} as ${state}`);
		if (state === "none") return c.text("smoke: no milpac", 404);
		if (state === "unreadable") return c.text("smoke: milpac unreadable", 500);
		return c.json(smokeMilpac(positions[state]));
	});

	app.all("*", async (c) => {
		const req = c.req.raw;
		const { pathname, search } = new URL(req.url);
		const headers = new Headers(req.headers);
		for (const name of unsentRequestHeaders) headers.delete(name);
		let res: Response;
		try {
			res = await fetcher(`${upstream}${pathname}${search}`, {
				method: req.method,
				headers,
				body:
					req.method === "GET" || req.method === "HEAD"
						? undefined
						: await req.arrayBuffer(),
				redirect: "manual",
			});
		} catch (err) {
			opts.log(
				`7Cav API stand-in: ${req.method} ${pathname} failed upstream: ${err}`,
			);
			return c.text("smoke: the 7Cav API is unreachable", 502);
		}
		const back = new Headers(res.headers);
		for (const name of unsentResponseHeaders) back.delete(name);
		return new Response(res.body, {
			status: res.status,
			statusText: res.statusText,
			headers: back,
		});
	});

	return {
		app,
		states: (): Record<string, SetState> => Object.fromEntries(states),
		setState(discordId: string, state: MilpacState) {
			if (state === "real") states.delete(discordId);
			else states.set(discordId, state);
			opts.log(`7Cav API stand-in: milpac for ${discordId} set to ${state}`);
		},
	};
}
