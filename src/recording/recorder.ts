import { log } from "../log.ts";
import { type Packet, type Speaker, startCapture } from "./capture.ts";
import { silence } from "./ogg.ts";

// Records one voice channel into a capture until it is stopped, or a fault
// ends it. The fault rules are Craig's.

export type EndReason =
	// By a moderator. A deleted channel disconnects the recorder too.
	| "moved"
	| "disconnected"
	| "connection_lost"
	| "server_not_found"
	| "encryption_failed"
	| "no_audio"
	| "write_failed";

// The ends that go to Sentry, each as its own issue. A silent first minute is
// most often an empty or muted channel, and a failed write is already sent.
const faults = new Set<EndReason>([
	"connection_lost",
	"server_not_found",
	"encryption_failed",
]);

export type RecordingEvent =
	// A dropped socket that the library resumes loses no audio, and is neither.
	| { type: "reconnecting" | "reconnected" }
	// By a moderator. A deafen the recorder joins with is lifted, and told
	// only if it stays.
	| { type: "deafened" | "undeafened" }
	// Nobody for five minutes. Comes once.
	| { type: "nothing_heard" }
	// The capture is on disk. A stop() is not a fault, and sends none.
	| { type: "ended"; reason: EndReason };

export type VoiceEvents = {
	// The connection is down. The library tries to get it back, but only waits
	// after close 4014, 4021 or 4022, while the gateway is offline, and while
	// the call has no voice server.
	dropped(cause: string, resuming: boolean): void;
	ready(): void;
	// The library has given the connection up for good.
	closed(): void;
	serverNotFound(): void;
	// The library restarted the call's encryption.
	repaired(): void;
	// The recorder's own voice state.
	self(state: { channelId: string | null; deaf: boolean }): void;
	// Anything from the voice server: an RTCP receiver report, which it sends
	// each second, audio, audio the call's encryption setup is not ready to
	// let through, or something else.
	datagram(kind: "report" | "audio" | "held" | "other"): void;
	packet(speaker: Speaker, packet: Packet): void;
};

export type Voice = {
	// Reports what is already so, then what changes.
	listen(events: VoiceEvents): void;
	// Lifts the recorder's server deafen, unless `signal` calls it off first.
	undeafen(signal: AbortSignal): Promise<unknown>;
	chime(): void;
	rejoin(): void;
	// Opens a fresh connection to the voice server, which sets the call's
	// encryption up again.
	renew(): void;
	leave(): void;
};

const minute = 60_000;
// How long one try to connect may take, the library's own included.
export const connectLimit = 30_000;
const retries = 3;
const retryPause = 500;
const quietLimit = 5;
const repairLimit = 5;
// Under a minute, so the first minute's silence can't end a recording while
// its lift is under way.
const liftLimit = 30_000;
// The library notices neither a voice server that sends nothing nor an
// encryption setup that does not get ready. 7 beats are 3.5 s.
const beat = 500;
const silentBeats = 7;
const heldBeats = 7;

// Not audio. While a dropped socket resumes, the library hands over a packet
// or two still encrypted, marked by their last two bytes. Some voice servers
// send packets that are all zeros but for one byte.
const unplayable = (payload: Buffer) =>
	(payload.length > 2 && payload.readUInt16BE(payload.length - 2) === 0xfafa) ||
	(payload[0] === 0 && payload.filter((byte) => byte).length <= 1);

// Rejects if the recorder does not get into the channel, or `dir` can't be
// made.
export async function startRecording(
	{
		channelId,
		dir,
		recorder,
	}: { channelId: string; dir: string; recorder: number },
	join: () => Promise<Voice>,
	hear: (event: RecordingEvent) => void,
) {
	const line = { recorder, channel_id: channelId };
	const voice = await join();
	const capture = await startCapture(dir, (err) => {
		log.error("capture_failed", { ...line, err });
		end("write_failed");
	}).catch((err) => {
		voice.leave();
		throw err;
	});

	let live = true;
	let ending: Promise<void> | undefined;
	let drop: { at: number; causes: Set<string>; told: boolean } | undefined;
	let retry: NodeJS.Timeout | undefined;
	let deaf = false;
	// Until listen() has reported the recorder's voice state at the join.
	let joining = true;
	let lifting:
		| { deadline: NodeJS.Timeout; request: AbortController }
		| undefined;
	let repairs = 0;
	let heard = false;
	// Undefined until a minute with audio in it.
	let quietMinutes: number | undefined;
	let quietTold = false;
	// Unarmed until a report on this socket, as a voice server might send none.
	let armed = false;
	let sent = false;
	let silent = 0;
	// Beats with held audio since audio last got through.
	let held = 0;
	let holding = false;
	function resetWatch() {
		sent = holding = false;
		silent = held = 0;
	}

	function tell(event: RecordingEvent) {
		const { type, ...fields } = event;
		if (type === "ended" && faults.has(event.reason))
			log.error(`recording_${event.reason}`, line);
		else
			log[type === "ended" ? "warn" : "info"](`recording_${type}`, {
				...line,
				...fields,
			});
		hear(event);
	}

	function endDrop(recovered: boolean) {
		if (!drop) return;
		clearTimeout(retry);
		log.info("voice_dropped", {
			...line,
			cause: [...drop.causes].join(","),
			lost_ms: Math.round(performance.now() - drop.at),
			recovered,
		});
		const { told } = drop;
		drop = undefined;
		resetWatch();
		// Only a resume keeps the socket.
		if (told) armed = false;
		if (recovered && told) tell({ type: "reconnected" });
	}

	// Discord keeps a server deafen after the recorder leaves, so one from an
	// earlier recording would have this one record silence. A deafen put on
	// later is a person's choice, and stays.
	function lift() {
		log.info("recorder_joined_deafened", line);
		const request = new AbortController();
		lifting = {
			deadline: setTimeout(() => notLifted("timed_out"), liftLimit),
			request,
		};
		voice
			.undeafen(request.signal)
			.catch((err) => notLifted("refused", { err }));
	}
	// A request still queued must not lift a deafen that a person puts on later.
	function liftEnded() {
		if (!lifting) return false;
		clearTimeout(lifting.deadline);
		lifting.request.abort();
		lifting = undefined;
		return true;
	}
	function notLifted(step: "refused" | "timed_out", fields?: { err: unknown }) {
		if (!live || !liftEnded()) return;
		log.error(`recorder_deafen_lift_${step}`, { ...line, ...fields });
		tell({ type: "deafened" });
	}

	async function finish(reason?: EndReason) {
		clearInterval(minutes);
		clearInterval(beats);
		liftEnded();
		voice.leave();
		endDrop(false);
		// A write that failed is already logged.
		await capture.end().catch(() => {});
		if (reason) tell({ type: "ended", reason });
		else log.info("recording_stopped", line);
	}
	function end(reason?: EndReason) {
		if (live) {
			live = false;
			ending = finish(reason);
		}
		return ending;
	}

	// Gives the try under way its time, then makes the ones left.
	function awaitReady(left: number) {
		retry = setTimeout(() => {
			if (!left) return end("connection_lost");
			retry = setTimeout(() => {
				voice.rejoin();
				awaitReady(left - 1);
			}, retryPause);
		}, connectLimit);
	}

	function dropped(cause: string, resuming: boolean) {
		if (!live) return;
		if (!drop) {
			drop = { at: performance.now(), causes: new Set(), told: false };
			awaitReady(retries);
		}
		drop.causes.add(cause);
		if (resuming || drop.told) return;
		drop.told = true;
		tell({ type: "reconnecting" });
	}

	// The library thinks it is connected, so this drops the connection.
	function lost(cause: string) {
		dropped(cause, false);
		voice.renew();
	}

	const beats = setInterval(() => {
		if (drop || deaf) return resetWatch();
		silent = sent ? 0 : silent + 1;
		if (holding) held++;
		sent = holding = false;
		if (armed && silent === silentBeats) lost("voice_server_silent");
		// The fresh connection is Ready before its encryption is.
		else if (held === heldBeats) {
			if (++repairs === repairLimit) end("encryption_failed");
			else lost("encryption_stalled");
		}
	}, beat);

	const minutes = setInterval(() => {
		if (drop) return;
		if (heard) {
			heard = false;
			quietMinutes = 0;
		} else if (quietMinutes === undefined) end("no_audio");
		else if (++quietMinutes === quietLimit && !quietTold) {
			quietTold = true;
			tell({ type: "nothing_heard" });
		}
	}, minute);

	voice.listen({
		dropped,
		ready: () => endDrop(true),
		closed: () => end("connection_lost"),
		serverNotFound: () => end("server_not_found"),
		repaired() {
			log.warn("voice_encryption_restarted", line);
			if (++repairs === repairLimit) end("encryption_failed");
		},
		self(state) {
			if (!live) return;
			if (state.channelId !== channelId)
				return end(state.channelId ? "moved" : "disconnected");
			if (state.deaf === deaf) return;
			deaf = state.deaf;
			if (joining) return lift();
			if (liftEnded()) return;
			tell({ type: deaf ? "deafened" : "undeafened" });
		},
		datagram(kind) {
			sent = true;
			if (kind === "report") armed = true;
			else if (kind === "held") holding = true;
			else if (kind === "audio") {
				holding = false;
				held = 0;
			}
		},
		packet(speaker, packet) {
			if (!live || unplayable(packet.payload)) return;
			heard = true;
			// The library lets silence through while its encryption is not ready.
			if (!packet.payload.equals(silence)) repairs = held = 0;
			capture.packet(speaker, packet);
		},
	});
	joining = false;
	if (live) voice.chime();

	return {
		// Resolves once the capture is on disk. A second stop waits for the first.
		stop: () => end(),
	};
}

export type Recording = Awaited<ReturnType<typeof startRecording>>;
