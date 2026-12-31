import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// The panel's client. `pnpm build` writes web/dist, which the bot serves.
// `pnpm dev:web` serves it with reload on save, and passes the API and the
// sign-in to the bot that `pnpm dev` runs (README, Panel).
export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, process.cwd(), "");
	const port = (env.PANEL_ADDR || ":8080").split(":").pop();
	const bot = `http://localhost:${port}`;
	return {
		root: "web",
		plugins: [react()],
		// One bundle for a few admins, which a browser keeps until a release.
		build: { chunkSizeWarningLimit: 1000 },
		server: { proxy: { "/api": bot, "/auth": bot } },
	};
});
