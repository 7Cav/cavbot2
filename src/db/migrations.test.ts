import { it } from "node:test";
import { migrate } from "drizzle-orm/pglite/migrator";
import { migrationsFolder } from "./index.ts";
import { testDatabase } from "./testing.ts";

// The bot migrates on every start, so a second run must apply nothing.
it("applies every migration to an empty database once", async () => {
	const db = await testDatabase();
	await migrate(db, { migrationsFolder });
});
