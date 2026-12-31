import { spawn } from "node:child_process";
import { once } from "node:events";

// As Craig limits its own. Builds run one at a time, so an ffmpeg that hangs
// would stop every later one.
const limit = 4 * 60 * 60_000;

// Mixes tracks into one Ogg Opus file with ffmpeg. As in Craig it runs at a
// low priority, so it takes no time from a recorder.
export async function mix(tracks: readonly string[], path: string) {
	const ffmpeg = spawn(
		"nice",
		[
			...["-n", "10", "ffmpeg"],
			...["-nostdin", "-loglevel", "error", "-y"],
			...tracks.flatMap((track) => ["-i", track]),
			"-filter_complex",
			`amix=inputs=${tracks.length}:duration=longest:normalize=0`,
			...["-c:a", "libopus", "-b:a", "64k", "-f", "ogg", path],
		],
		{
			stdio: ["ignore", "ignore", "pipe"],
			timeout: limit,
			killSignal: "SIGKILL",
		},
	);
	let said = "";
	ffmpeg.stderr.setEncoding("utf8").on("data", (text: string) => {
		said = (said + text).slice(-1000);
	});
	const [code, signal] = await once(ffmpeg, "close");
	if (code !== 0)
		throw new Error(`ffmpeg ended with ${code ?? signal}: ${said}`);
}
