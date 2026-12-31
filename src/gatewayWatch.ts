import { type Client, Events, GatewayDispatchEvents } from "discord.js";
import { log } from "./log.ts";

// Watches a gateway session, the bot's or a recorder's, for a gateway outage
// (GLOSSARY.md). discord.js retries a dropped connection by itself and tells
// only its debug log when a try fails, so no other line reaches Sentry.

// A Discord blip reconnects in seconds, so a session still off after a
// minute is an outage worth paging for.
const offlineAfter = 60_000;

// `who` goes on each line, to say whose session it is.
export function createGatewayWatch(who: { recorder?: number } = {}) {
	let timer: NodeJS.Timeout | undefined;
	let reported = false;

	return {
		// Starts an outage. One under way goes on, and its delay runs from its
		// start however many reconnects fail after it.
		offline() {
			if (timer || reported) return;
			timer = setTimeout(() => {
				timer = undefined;
				reported = true;
				log.error("gateway_offline", {
					...who,
					offline_after_ms: offlineAfter,
				});
			}, offlineAfter);
		},

		online() {
			clearTimeout(timer);
			timer = undefined;
			if (!reported) return;
			reported = false;
			log.info("gateway_back_online", who);
		},
	};
}

// Each client runs one shard, so a shard's events are the session's. READY and
// RESUMED come from client.ws: shardReady waits up to 15 s more for guilds,
// and a close in that wait leaves its timer to fire in the next outage.
export function watchGateway(client: Client, who?: { recorder: number }) {
	const watch = createGatewayWatch(who);
	client.on(Events.ShardReconnecting, watch.offline);
	// A close Discord says not to retry, such as 4004 for a refused token.
	// discord.js stops there, so the outage never ends.
	client.on(Events.ShardDisconnect, ({ code }) => {
		log.warn("gateway_closed", { ...who, close_code: code });
		watch.offline();
	});
	client.ws.on(GatewayDispatchEvents.Ready, watch.online);
	client.ws.on(GatewayDispatchEvents.Resumed, watch.online);
}
