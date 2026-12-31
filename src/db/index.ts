import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { env } from "../env.ts";
import { log } from "../log.ts";

export const migrationsFolder = join(import.meta.dirname, "migrations");

// Postgres notices (such as "schema already exists") go to console by default.
const onnotice = () => {};

// Lazy: it connects on the first query. A query not done in 5 s, its wait for a
// connection included, is canceled (QUERY_TIMEOUT), and a transaction that
// waits 5 s for a connection fails (QUEUE_TIMEOUT). A server that does not
// answer the cancel within cancel_timeout (default 5 s) loses its connection.
export const db = drizzle({
	client: postgres(env.botDbDsn, {
		onnotice,
		query_timeout: 5,
		queue_timeout: 5,
	}),
});

// What feature code takes, so a test can pass testDatabase() in place of db.
export type Database = PgAsyncDatabase<PgQueryResultHKT>;

// Two containers can start at once in a deploy. The transaction pins one
// connection, and its lock lets one container migrate at a time. No time
// limit, since the lock waits for the other container's migration.
export async function migrateDatabase() {
	const client = postgres(env.botDbDsn, { onnotice, max: 1 });
	try {
		await drizzle({ client }).transaction(async (tx) => {
			await tx.execute(sql`select pg_advisory_xact_lock(7070)`);
			await migrate(tx, { migrationsFolder });
		});
	} finally {
		await client.end();
	}
	log.info("database_migrated");
}
