import { log } from "../log.ts";

const minute = 60_000;

// Discord keeps the commands it last held, so a late sync is safe. Only the
// first failure pages through Sentry.
export async function retrySync(sync: () => Promise<void>) {
	let wait = minute;
	for (let tries = 1; ; tries++) {
		try {
			return await sync();
		} catch (err) {
			const level = tries === 1 ? "error" : "warn";
			log[level]("commands_sync_failed", { err, tries, retry_in_ms: wait });
		}
		await new Promise((resolve) => setTimeout(resolve, wait));
		wait = Math.min(2 * wait, 30 * minute);
	}
}
