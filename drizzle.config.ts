import { defineConfig } from "drizzle-kit";

// For `pnpm db:generate` only. The bot applies the migrations itself at startup.
export default defineConfig({
	dialect: "postgresql",
	schema: "./src/db/schema.ts",
	out: "./src/db/migrations",
});
