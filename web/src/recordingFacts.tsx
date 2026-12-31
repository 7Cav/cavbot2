import { Button } from "@mantine/core";
import type { Recording } from "./api.ts";
import { zulu, zuluDate } from "./console.tsx";

// What the Recordings page and a share link's page both show of a recording.

type Ended = NonNullable<Recording["ended"]>;

// A cut-short recording (GLOSSARY.md), and what cut it.
const cutShort: Partial<Record<Ended, string>> = {
	connection_lost: "connection lost",
	server_not_found: "voice server not found",
	encryption_failed: "encryption failed",
	no_audio: "nothing heard in the first minute",
	write_failed: "audio could not be saved",
	restart: "Cavbot2 restarted",
};

const stops: Partial<Record<Ended, string>> = {
	empty: "Everyone left",
	time_limit: "6 hour limit",
	disk_full: "Disk almost full",
	moved: "Recorder moved",
	// Discord tells the recorder the same of both.
	disconnected: "Recorder disconnected or channel deleted",
};

export function EndedWords({
	ended,
	stoppedByName,
}: {
	ended: Recording["ended"];
	stoppedByName?: string | null;
}) {
	if (!ended) return <span className="ap">Recording now</span>;
	const cut = cutShort[ended];
	if (cut) return <span className="fl">Cut short, {cut}</span>;
	return <>{stops[ended] ?? `Stopped by ${stoppedByName ?? "a member"}`}</>;
}

export function lengthText(ms: number) {
	const minutes = Math.floor(ms / 60_000);
	if (!minutes) return `${Math.floor(ms / 1000)} s`;
	const [h, min] = [Math.floor(minutes / 60), minutes % 60];
	return [h && `${h} h`, min && `${min} min`].filter(Boolean).join(" ");
}

const sizeText = (bytes: number) =>
	bytes >= 1e9
		? `${(bytes / 1e9).toFixed(1)} GB`
		: bytes >= 1e6
			? `${Math.round(bytes / 1e6)} MB`
			: `${Math.ceil(bytes / 1e3)} KB`;

// Tells two recordings of one channel apart.
export const recordingName = (
	r: Pick<Recording, "channelName" | "startedAt">,
) => `${r.channelName}, ${zulu(new Date(r.startedAt))}`;

const Time = ({ at }: { at: string }) => (
	<time dateTime={at}>{zulu(new Date(at))}</time>
);

type Facts = Pick<
	Recording,
	| "starterName"
	| "startedAt"
	| "stoppedAt"
	| "lengthMs"
	| "keptUntil"
	| "ended"
	| "speakers"
> & { stoppedByName?: string | null };

export function RecordingFacts({ of: r }: { of: Facts }) {
	return (
		<>
			<dl className="rec-facts">
				<dt>Started by</dt>
				<dd>{r.starterName}</dd>
				<dt>Started</dt>
				<dd>
					<Time at={r.startedAt} />
				</dd>
				<dt>Stopped</dt>
				<dd>
					{r.stoppedAt ? <Time at={r.stoppedAt} /> : <EndedWords {...r} />}
				</dd>
				<dt>Length</dt>
				<dd>
					{lengthText(r.lengthMs)}
					{!r.stoppedAt && " so far"}
				</dd>
				{r.ended && (
					<>
						<dt>Ended</dt>
						<dd>
							<EndedWords {...r} />
						</dd>
					</>
				)}
				{r.keptUntil && (
					<>
						<dt>Kept until</dt>
						<dd>
							<time dateTime={r.keptUntil}>
								{zuluDate(new Date(r.keptUntil))}
							</time>
						</dd>
					</>
				)}
			</dl>
			<div>
				<h3 className="rec-h">
					Speakers <span className="ct">{r.speakers.length}</span>
				</h3>
				<ul className="rec-names">
					{r.speakers.map((name, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: two speakers can share a name, and the list only grows.
						<li key={i}>{name}</li>
					))}
				</ul>
			</div>
		</>
	);
}

// Plain links, so the browser downloads. `download` keeps it on the page when
// the panel refuses one.
export function Downloads({
	of: r,
	href,
}: {
	of: Pick<Recording, "channelName" | "startedAt" | "mixBytes" | "tracksBytes">;
	href: (file: "mix" | "tracks") => string;
}) {
	const link = (
		file: "mix" | "tracks",
		text: string,
		variant: "filled" | "default",
	) => (
		<Button
			component="a"
			href={href(file)}
			download
			variant={variant}
			aria-label={`${text}, ${recordingName(r)}`}
		>
			{text}
		</Button>
	);
	return (
		<>
			{r.mixBytes !== null &&
				link("mix", `Download the mix, ${sizeText(r.mixBytes)}`, "filled")}
			{r.tracksBytes !== null &&
				link(
					"tracks",
					`Download the tracks, ${sizeText(r.tracksBytes)} zip`,
					r.mixBytes === null ? "filled" : "default",
				)}
		</>
	);
}
