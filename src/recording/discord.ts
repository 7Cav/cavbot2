import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	type AudioPacket,
	createAudioPlayer,
	createAudioResource,
	entersState,
	joinVoiceChannel,
	StreamType,
	VoiceConnectionDisconnectReason,
	type VoiceConnectionState,
	VoiceConnectionStatus,
	type VoiceUDPSocket,
} from "@discordjs/voice";
import {
	Client,
	Events,
	GatewayIntentBits,
	GatewayOpcodes,
	type Guild,
	Routes,
	Status,
	type VoiceState,
} from "discord.js";
import { client as bot } from "../client.ts";
import { env } from "../env.ts";
import { watchGateway } from "../gatewayWatch.ts";
import { log } from "../log.ts";
import {
	connectLimit,
	type Recording,
	type RecordingEvent,
	startRecording,
	type Voice,
} from "./recorder.ts";

// The recorder accounts, and the one place that knows @discordjs/voice.

const chimeFile = fileURLToPath(new URL("chime.ogg", import.meta.url));

// A token starts with its account's ID, so Temp VC knows a recorder that
// never logged in.
const accountId = (token: string) =>
	Buffer.from(token.split(".")[0] ?? "", "base64").toString();

const networkingOf = (state: VoiceConnectionState) =>
	"networking" in state ? state.networking : undefined;

const rtcpReceiverReport = 201;
const opus = 120;

// Reads the RTP or RTCP header, which is not encrypted. The library drops a
// frame while the call's encryption setup is not ready, and waits for it.
function kindOf(datagram: Buffer, state: VoiceConnectionState) {
	const type = datagram[1] ?? 0;
	if (type === rtcpReceiverReport) return "report";
	if ((type & 0x7f) !== opus) return "other";
	const networking = networkingOf(state)?.state;
	const dave = networking && "dave" in networking ? networking.dave : undefined;
	const held =
		dave?.session &&
		dave.protocolVersion !== 0 &&
		(dave.reinitializing || !dave.session.ready);
	return held ? "held" : "audio";
}

async function joinVoice(
	guild: Guild,
	channelId: string,
	recorder: number,
	loggedOut: AbortSignal,
): Promise<Voice> {
	const { client } = guild;
	const me = client.user.id;
	const line = { recorder, channel_id: channelId };
	const self = { channelId, selfDeaf: false, selfMute: false };
	const connection = joinVoiceChannel({
		...self,
		guildId: guild.id,
		group: me,
		adapterCreator: guild.voiceAdapterCreator,
		// Tells of an encryption restart, which has no event.
		debug: true,
	});
	const leave = () => {
		if (connection.state.status !== VoiceConnectionStatus.Destroyed)
			connection.destroy();
	};
	connection.on("error", (err) =>
		log.warn("voice_connection_error", { ...line, err }),
	);
	try {
		await entersState(
			connection,
			VoiceConnectionStatus.Ready,
			AbortSignal.any([loggedOut, AbortSignal.timeout(connectLimit)]),
		);
	} catch (err) {
		leave();
		throw err;
	}

	const joined = connection.state;
	const player = createAudioPlayer();
	player.on("error", (err) => log.warn("chime_failed", { ...line, err }));
	let stopListening = () => {};
	let unreadable = false;
	return {
		listen(events) {
			let closeCode: number | undefined;
			// Ahead of the library's own listener, which starts a rejoin.
			const readCloseCode = (state: VoiceConnectionState) =>
				networkingOf(state)?.prependOnceListener("close", (code: number) => {
					closeCode = code;
				});

			let udp: VoiceUDPSocket | undefined;
			const heard = (datagram: Buffer) =>
				events.datagram(kindOf(datagram, connection.state));
			// A new socket comes only with a status change, at the latest Ready.
			function watchUdp(state: VoiceConnectionState) {
				const networking = networkingOf(state)?.state;
				const next =
					networking && "udp" in networking ? networking.udp : undefined;
				if (next === udp) return;
				udp?.off("message", heard);
				udp = next;
				udp?.on("message", heard);
			}

			function changed(
				before: VoiceConnectionState,
				after: VoiceConnectionState,
			) {
				const sameServer = networkingOf(before) === networkingOf(after);
				if (!sameServer) readCloseCode(after);
				watchUdp(after);
				if (before.status === after.status) return;
				switch (after.status) {
					case VoiceConnectionStatus.Ready:
						closeCode = undefined;
						return events.ready();
					case VoiceConnectionStatus.Destroyed:
						return events.closed();
					case VoiceConnectionStatus.Connecting:
						return events.dropped(
							sameServer ? "socket_closed" : "new_server",
							sameServer,
						);
					case VoiceConnectionStatus.Signalling:
						return events.dropped(
							closeCode ? `closed_${closeCode}` : "rejoin",
							false,
						);
					case VoiceConnectionStatus.Disconnected:
						return events.dropped(
							after.reason === VoiceConnectionDisconnectReason.WebSocketClose
								? `closed_${after.closeCode}`
								: after.reason ===
										VoiceConnectionDisconnectReason.EndpointRemoved
									? "server_removed"
									: "gateway_offline",
							false,
						);
				}
			}

			const { receiver } = connection;
			function follow(userId: string) {
				if (receiver.subscriptions.has(userId)) return;
				receiver
					.subscribe(userId)
					.on("data", (packet: AudioPacket) =>
						events.packet(
							{
								id: userId,
								name: guild.members.cache.get(userId)?.displayName ?? userId,
							},
							packet,
						),
					)
					// It ends this subscription. Only a recording's first is logged.
					// The library throws for a packet the call's key can't open, or
					// after 36 DAVE failures with no transition to repair. One costs
					// a packet, a run of them the speaker.
					.on("error", (err) => {
						if (unreadable) return;
						unreadable = true;
						log.error("voice_packet_unreadable", { ...line, err });
					})
					// "start" comes only after a pause, so it misses a speaker who goes on.
					.on("close", () => {
						if (
							receiver.speaking.users.has(userId) &&
							connection.state.status !== VoiceConnectionStatus.Destroyed
						)
							follow(userId);
					});
			}

			const tellSelf = ({ channelId, serverDeaf }: VoiceState) =>
				events.self({ channelId, deaf: serverDeaf ?? false });
			// The gateway session that this one replaced.
			let replaced: string | null | undefined;
			const stateChanged = (_: VoiceState, state: VoiceState) => {
				if (state.id !== me || state.guild.id !== guild.id) return;
				// Discord's doing, not a moderator's.
				if (!state.channelId && state.sessionId === replaced) return;
				tellSelf(state);
			};
			// Discord takes the recorder out of the channel some 95 s after its
			// session is replaced, unless the new one joins. A resume keeps the
			// session, and is no ShardReady.
			const sessionReplaced = () => {
				const state = guild.voiceStates.cache.get(me);
				if (state) tellSelf(state);
				replaced = state?.sessionId;
				events.dropped("new_session", false);
				connection.rejoin(self);
			};

			stopListening = () => {
				udp?.off("message", heard);
				client.off(Events.ShardReady, sessionReplaced);
				client.off(Events.VoiceStateUpdate, stateChanged);
				connection.off("stateChange", changed);
			};
			client.on(Events.ShardReady, sessionReplaced);
			client.on(Events.VoiceStateUpdate, stateChanged);
			connection.on("stateChange", changed);
			connection.on("error", (err) => {
				if ("code" in err && err.code === "ENOTFOUND") events.serverNotFound();
			});
			connection.on("debug", (message) => {
				if (message.includes("Invalidating transition")) events.repaired();
			});
			receiver.speaking.on("start", follow);

			readCloseCode(joined);
			for (const userId of receiver.speaking.users.keys()) follow(userId);
			const state = guild.voiceStates.cache.get(me);
			if (state) tellSelf(state);
			changed(joined, connection.state);
		},
		// A recorder can't undeafen itself, so the bot does.
		undeafen: (signal) =>
			bot.rest.patch(Routes.guildMember(guild.id, me), {
				body: { deaf: false },
				reason: "A server deafen left from an earlier recording",
				signal,
			}),
		chime() {
			connection.subscribe(player);
			player.play(
				createAudioResource(createReadStream(chimeFile), {
					inputType: StreamType.OggOpus,
				}),
			);
		},
		rejoin: () => void connection.rejoin(self),
		renew: () => connection.configureNetworking(),
		leave() {
			stopListening();
			// Left to itself, a chime cut off here never ends.
			player.stop(true);
			leave();
		},
	};
}

// `place` is its position in RECORDER_TOKENS, from 1.
function createRecorder(token: string, place: number) {
	const client = new Client({
		intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
	});
	watchGateway(client, { recorder: place });
	client.once(Events.ClientReady, ({ user }) =>
		log.info("recorder_ready", { recorder: place, user: user.tag }),
	);

	let busy = false;
	let recording: Promise<Recording> | undefined;
	const loggedOut = new AbortController();
	// Only while the gateway is up. client.isReady() stays true through an
	// outage.
	const guild = () => {
		const found = client.guilds.cache.get(env.guildId);
		return found?.available && found.shard.status === Status.Ready
			? found
			: undefined;
	};

	// A killed process, or a stop while the gateway was down, leaves the
	// recorder in its channel.
	function leaveUnlessBusy() {
		const here = guild();
		const channelId = here?.voiceStates.cache.get(accountId(token))?.channelId;
		if (busy || !here || !channelId) return;
		log.info("recorder_left_behind", {
			recorder: place,
			channel_id: channelId,
		});
		// Discord ignores a leave by another gateway session than the one that
		// joined, so this one joins first.
		for (const channel_id of [channelId, null])
			here.shard.send({
				op: GatewayOpcodes.VoiceStateUpdate,
				d: {
					guild_id: here.id,
					channel_id,
					self_deaf: false,
					self_mute: false,
				},
			});
	}
	client.on(Events.ShardReady, leaveUnlessBusy);
	client.on(Events.ShardResume, leaveUnlessBusy);
	// ShardReady can come while the guild is unavailable.
	client.on(Events.GuildAvailable, leaveUnlessBusy);

	return {
		id: accountId(token),
		free: () => !busy && guild() !== undefined,

		// Joins a channel, plays the chime and records into `dir`. Rejects if it
		// can't, and then the recorder is free again.
		async record(
			channelId: string,
			dir: string,
			hear: (event: RecordingEvent) => void,
		) {
			const from = guild();
			if (busy || !from) throw new Error(`recorder ${place} is not free`);
			busy = true;
			recording = startRecording(
				{ channelId, dir, recorder: place },
				async () => {
					const voice = await joinVoice(
						from,
						channelId,
						place,
						loggedOut.signal,
					);
					return {
						...voice,
						leave() {
							voice.leave();
							busy = false;
						},
					};
				},
				hear,
			);
			try {
				return await recording;
			} catch (err) {
				busy = false;
				throw err;
			}
		},

		// A bad token costs its own recorder alone.
		async logIn() {
			try {
				await client.login(token);
			} catch (err) {
				log.error("recorder_login_failed", { recorder: place, err });
			}
		},
		async logOut() {
			loggedOut.abort();
			// A join that failed, or was cut short here, has nothing to stop.
			const started = await recording?.catch(() => undefined);
			await started?.stop();
			await client.destroy();
		},
	};
}

const all = env.recorderTokens.map((token, i) => createRecorder(token, i + 1));

export const recorders = {
	has: (userId: string) => all.some(({ id }) => id === userId),
	// Logged in and not recording.
	free: () => all.filter((recorder) => recorder.free()),
	logIn: () => Promise.all(all.map((recorder) => recorder.logIn())),
	logOut: () => Promise.all(all.map((recorder) => recorder.logOut())),
};
