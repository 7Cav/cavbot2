import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import {
	AudioPlayerStatus,
	createAudioPlayer,
	createAudioResource,
	entersState,
	joinVoiceChannel,
	StreamType,
	VoiceConnectionStatus,
} from "@discordjs/voice";
import { ChannelType, Client, Events, GatewayIntentBits } from "discord.js";
import { checkTestGuild } from "./discord.ts";
import { gitPaths, readEnvFile } from "./env.ts";

const usage = `usage: pnpm smoke speak <voice-channel-id> [--seconds N]
Plays a tone into the channel as the last recorder in RECORDER_TOKENS, for 60 s
unless --seconds says otherwise. That recorder can't record meanwhile.`;

// Makes a sound for a recording check, so no person has to talk.
export async function speak(args: string[]) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: { seconds: { type: "string", default: "60" } },
	});
	const [channelId] = positionals;
	const seconds = Number(values.seconds);
	if (!channelId || positionals.length > 1 || !(seconds > 0)) {
		console.error(usage);
		process.exitCode = 2;
		return;
	}
	const { envFile } = gitPaths();
	const { GUILD_ID: guildId, RECORDER_TOKENS } = readEnvFile(envFile);
	const tokens = (RECORDER_TOKENS ?? "")
		.split(",")
		.map((token) => token.trim())
		.filter(Boolean);
	// The bot records with its first free recorder, so the last one speaks.
	const token = tokens.at(-1);
	if (!guildId || !token || tokens.length < 2)
		throw new Error(
			`${envFile} needs GUILD_ID and two tokens in RECORDER_TOKENS: one to record and one to speak`,
		);
	await checkTestGuild(token, guildId);

	const client = new Client({
		intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
	});
	try {
		const ready = new Promise((resolve) =>
			client.once(Events.ClientReady, resolve),
		);
		await client.login(token);
		await ready;
		const guild = await client.guilds.fetch(guildId);
		const channel = await guild.channels.fetch(channelId);
		// A stage would take the tone in silence, since a bot joins its audience.
		if (channel?.type !== ChannelType.GuildVoice)
			throw new Error(`${channelId} is not a voice channel in the test guild`);

		const connection = joinVoiceChannel({
			channelId,
			guildId,
			adapterCreator: guild.voiceAdapterCreator,
			selfDeaf: false,
		});
		// The library reconnects by itself. Unheard, an error ends the process.
		connection.on("error", (err) =>
			console.error(`voice connection: ${err.message}`),
		);
		const interrupted = new Promise<void>((resolve) => {
			process.once("SIGINT", resolve).once("SIGTERM", resolve);
		});
		try {
			await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
			const tone = spawn(
				"ffmpeg",
				[
					"-loglevel",
					"fatal",
					"-f",
					"lavfi",
					"-i",
					`sine=frequency=440:sample_rate=48000:duration=${seconds}`,
					"-ac",
					"2",
					"-c:a",
					"libopus",
					"-f",
					"ogg",
					"pipe:1",
				],
				{ stdio: ["ignore", "pipe", "inherit"] },
			);
			const failed = new Promise<never>((_, reject) =>
				tone.once("error", reject).once("exit", (code) => {
					if (code !== 0) reject(new Error("ffmpeg stopped early"));
				}),
			);
			const player = createAudioPlayer();
			connection.subscribe(player);
			player.play(
				createAudioResource(tone.stdout, { inputType: StreamType.OggOpus }),
			);
			await Promise.race([
				entersState(player, AudioPlayerStatus.Playing, 10_000),
				failed,
			]);
			console.log(
				`${client.user?.username} speaks in ${channel.name} for ${seconds} s`,
			);
			await Promise.race([
				entersState(player, AudioPlayerStatus.Idle, (seconds + 30) * 1000),
				failed,
				interrupted,
			]);
			tone.kill();
			console.log("done speaking");
		} finally {
			connection.destroy();
		}
	} finally {
		await client.destroy();
	}
}
