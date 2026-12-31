import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { validator } from "hono/validator";
import type { getMilpacOwner } from "../cavApi.ts";
import type { Database } from "../db/index.ts";
import { recordings } from "../db/schema.ts";
import { log } from "../log.ts";
import { downloadName, downloadsOf } from "../recording/downloads.ts";
import { keptUntil, type RecordingFiles } from "../recording/files.ts";
import { speakersSoFar } from "../recording/tracks.ts";
import type { ForumUser, Session } from "./auth.ts";
import type { PanelEnv } from "./server.ts";

// The Recordings page's API (GLOSSARY.md, Recordings page), mounted at
// /api/recordings, and what a share link opens without a sign-in, at
// /api/shared.

export type RecordingsDeps = {
	// Holds a folder for each recording.
	dir: string;
	remove: RecordingFiles["remove"];
	milpacOwner: typeof getMilpacOwner;
};

type Row = typeof recordings.$inferSelect;

const lookAgainAfter = 30_000;

// Who a forum user is on Discord, by their milpac. "unchecked" is a milpac
// that could not be read.
export type DiscordAccount =
	| { account: "found"; id: string }
	| { account: "no_milpac" | "no_discord" | "unchecked" };

export async function discordAccount(
	{ milpacOwner }: RecordingsDeps,
	{ user_id, username }: ForumUser,
): Promise<DiscordAccount> {
	const milpac = await milpacOwner(username);
	if (milpac === "failed" || milpac === "unreadable")
		return { account: "unchecked" };
	// A username can change hands, and the API may know it by its last owner.
	if (milpac === "not_found" || milpac.user.userId !== String(user_id))
		return { account: "no_milpac" };
	return milpac.discordId
		? { account: "found", id: milpac.discordId }
		: { account: "no_discord" };
}

const who = ({ user }: Session) => ({
	username: user.username,
	forum_user_id: user.user_id,
});

const timesOf = ({ startedAt, stoppedAt }: Row) => ({
	startedAt: startedAt.toISOString(),
	stoppedAt: stoppedAt?.toISOString() ?? null,
	// So far, while it runs.
	lengthMs: +(stoppedAt ?? new Date()) - +startedAt,
	keptUntil: stoppedAt && keptUntil(stoppedAt).toISOString(),
});

// The browser saves it under this name. One that reads no UTF-8 in a header
// gets the plain one.
function attachment(name: string) {
	const plain = name.replace(/[^ -~]|["%\\]/gu, "_");
	const encoded = encodeURIComponent(name).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

async function sendMix(
	c: Context,
	row: Row,
	{ mix }: Awaited<ReturnType<typeof downloadsOf>>,
) {
	// It answers a Range, so a browser can play the mix and resume it.
	const sent =
		mix && (await serveStatic({ path: mix.path })(c, async () => {}));
	if (!sent) return c.json({ refused: "no_mix" as const }, 404);
	// Hono's own table has no .ogg.
	sent.headers.set("Content-Type", "audio/ogg");
	sent.headers.set("Accept-Ranges", "bytes");
	sent.headers.set(
		"Content-Disposition",
		attachment(`${downloadName(row)}.ogg`),
	);
	return sent;
}

// Cuts the download when a file goes away under it. The HTTP library would too,
// but it prints the error's stack outside the log.
function cutOnError(
	zip: ReadableStream<Uint8Array>,
	row: Row,
	{ outgoing }: HttpBindings,
) {
	const chunks = zip.getReader();
	return new ReadableStream<Uint8Array>({
		async pull(out) {
			try {
				const { done, value } = await chunks.read();
				if (done) out.close();
				else out.enqueue(value);
			} catch (err) {
				// The browser left during the read.
				if (outgoing.destroyed) return;
				log.warn("recording_download_failed", { recording_id: row.id, err });
				// The library cancels the body once the connection is gone.
				outgoing.destroy();
			}
		},
		cancel: (reason) => chunks.cancel(reason),
	});
}

function sendTracks<E extends RecordingEnv>(
	c: Context<E>,
	row: Row,
	{ tracks }: Awaited<ReturnType<typeof downloadsOf>>,
) {
	if (!tracks) return c.json({ refused: "no_tracks" as const }, 404);
	const headers = {
		"Content-Type": "application/zip",
		"Content-Length": String(tracks.bytes),
		"Content-Disposition": attachment(`${downloadName(row)} tracks.zip`),
	};
	// A HEAD drops the body without closing it.
	return c.req.method === "HEAD"
		? c.body(null, 200, headers)
		: c.body(cutOnError(tracks.zip(), row, c.env), 200, headers);
}

// An answer here can hold a share key, or come from an address that does.
const unkept = createMiddleware(async (c, next) => {
	c.header("Cache-Control", "no-store");
	c.header("Referrer-Policy", "no-referrer");
	await next();
});

type RecordingEnv = {
	Bindings: HttpBindings;
	Variables: { recording: Row };
};

export function recordingsApi(
	db: Database,
	deps: RecordingsDeps,
	withSession: MiddlewareHandler<PanelEnv>,
	now: () => number,
) {
	// The sign-in's answer, or a new look when that one could have changed. A
	// look can wait 5 s for the 7Cav API, so the calls within 30 s share one.
	async function accountOf(session: Session) {
		const { account } = await session.discord;
		const changes = account === "no_discord" || account === "unchecked";
		if (changes && now() >= session.discordLookedAt + lookAgainAfter) {
			session.discordLookedAt = now();
			session.discord = discordAccount(deps, session.user);
		}
		return session.discord;
	}

	// The recording the address names, for its starter and panel admins. To
	// anyone else it is one that does not exist.
	const withRecording = createMiddleware<PanelEnv & RecordingEnv>(
		async (c, next) => {
			const id = c.req.param("id") ?? "";
			const [row] = /^\d{1,9}$/.test(id)
				? await db
						.select()
						.from(recordings)
						.where(eq(recordings.id, Number(id)))
				: [];
			if (!c.var.session.admin) {
				const found = await accountOf(c.var.session);
				const { account } = found;
				if (account === "unchecked") return c.json({ account }, 503);
				if (account !== "found" || row?.starterId !== found.id)
					return c.json({ account }, 404);
			}
			if (!row) return c.json({}, 404);
			c.set("recording", row);
			await next();
		},
	);

	const downloads = (row: Row) =>
		downloadsOf(deps.dir, row, { infoFile: true });

	async function view(row: Row) {
		const { mix, tracks } = await downloads(row);
		const speakers =
			row.files === "ready" || row.files === "mix_failed"
				? row.speakers
				: await speakersSoFar(join(deps.dir, String(row.id)));
		return {
			id: row.id,
			channelName: row.channelName,
			starterName: row.starterName,
			...timesOf(row),
			// Null while it runs.
			ended: row.ended,
			stoppedByName: row.stoppedByName,
			speakers: speakers.map(({ name }) => name),
			// "building" while it runs too.
			files: row.files,
			// Null when there is none to download.
			mixBytes: mix?.bytes ?? null,
			tracksBytes: tracks?.bytes ?? null,
			shareKey: row.shareKey,
		};
	}

	return (
		new Hono<PanelEnv>()
			.use(unkept, withSession)
			// Every recording for a panel admin, else the user's own. Newest first.
			.get("/", async (c) => {
				const { session } = c.var;
				const found = await accountOf(session);
				const own = found.account === "found" ? [found.id] : [];
				const rows = await db
					.select()
					.from(recordings)
					.where(session.admin ? undefined : inArray(recordings.starterId, own))
					.orderBy(desc(recordings.startedAt));
				return c.json({
					// Why the user's own can't be told, unless "found".
					account: found.account,
					recordings: await Promise.all(
						rows.map(async (row) => ({
							...(await view(row)),
							mine: own.includes(row.starterId),
						})),
					),
				});
			})
			.get("/:id", withRecording, async (c) =>
				c.json(await view(c.var.recording), 200),
			)
			.get("/:id/mix", withRecording, async (c) =>
				sendMix(c, c.var.recording, await downloads(c.var.recording)),
			)
			.get("/:id/tracks", withRecording, async (c) =>
				sendTracks(c, c.var.recording, await downloads(c.var.recording)),
			)
			.delete("/:id", withRecording, async (c) => {
				const { id } = c.var.recording;
				const by = who(c.var.session);
				const result = await deps.remove(id, by);
				if (!result) return c.json({ deleted: id }, 200);
				log.info("panel_save_refused", {
					form: "delete-recording",
					refusal: result.refused,
					recording_id: id,
					...by,
				});
				return c.json(result, 409);
			})
			// The link it has, or a new one.
			.post("/:id/share", withRecording, async (c) => {
				const { id, files, shareKey } = c.var.recording;
				if (shareKey) return c.json({ shareKey }, 200);
				if (files !== "ready" && files !== "mix_failed")
					return c.json({ refused: files }, 409);
				const [made] = await db
					.update(recordings)
					.set({ shareKey: randomBytes(16).toString("base64url") })
					.where(and(eq(recordings.id, id), isNull(recordings.shareKey)))
					.returning({ shareKey: recordings.shareKey });
				if (made) {
					log.info("recording_shared", {
						recording_id: id,
						...who(c.var.session),
					});
					return c.json(made, 200);
				}
				// Another call made one since, or deleted the recording.
				const [now] = await db
					.select({ shareKey: recordings.shareKey })
					.from(recordings)
					.where(eq(recordings.id, id));
				return now ? c.json(now, 200) : c.json({}, 404);
			})
			.delete("/:id/share", withRecording, async (c) => {
				const { id } = c.var.recording;
				const [ended] = await db
					.update(recordings)
					.set({ shareKey: null })
					.where(and(eq(recordings.id, id), isNotNull(recordings.shareKey)))
					.returning({ id: recordings.id });
				if (ended)
					log.info("recording_share_ended", {
						recording_id: id,
						...who(c.var.session),
					});
				return c.json({ shareKey: null }, 200);
			})
	);
}

// The key comes in the query, as the panel logs the path of a failed request.
export function sharedApi(db: Database, deps: RecordingsDeps) {
	const key = validator("query", (query) => ({
		key: typeof query.key === "string" ? query.key : "",
	}));

	// Compares hashes, so the time it takes tells nothing of a key.
	const withShared = createMiddleware<RecordingEnv>(async (c, next) => {
		const hash = createHash("sha256")
			.update(c.req.query("key") ?? "")
			.digest("hex");
		const [row] = await db
			.select()
			.from(recordings)
			.where(
				sql`encode(sha256(convert_to(${recordings.shareKey}, 'UTF8')), 'hex') = ${hash}`,
			);
		if (!row) return c.json({}, 404);
		// A speaker whose name the bot never learned is stored under their
		// Discord ID.
		const speakers = row.speakers.map(({ id, name }) => ({
			id,
			name: name === id ? "Unknown speaker" : name,
		}));
		c.set("recording", { ...row, speakers });
		await next();
	});

	const downloads = (row: Row) =>
		downloadsOf(deps.dir, row, { infoFile: false });

	return (
		new Hono()
			.use(unkept)
			// Anyone with the link reads this. It holds no Discord ID.
			.get("/", key, withShared, async (c) => {
				const row = c.var.recording;
				const { mix, tracks } = await downloads(row);
				return c.json(
					{
						channelName: row.channelName,
						starterName: row.starterName,
						...timesOf(row),
						ended: row.ended,
						speakers: row.speakers.map(({ name }) => name),
						mixBytes: mix?.bytes ?? null,
						tracksBytes: tracks?.bytes ?? null,
					},
					200,
				);
			})
			.get("/mix", key, withShared, async (c) =>
				sendMix(c, c.var.recording, await downloads(c.var.recording)),
			)
			.get("/tracks", key, withShared, async (c) =>
				sendTracks(c, c.var.recording, await downloads(c.var.recording)),
			)
	);
}
