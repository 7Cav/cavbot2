import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { migrationsFolder } from "./index.ts";

// A new PGlite costs most of a second and hundreds of MB that V8 frees late,
// so a test process keeps one and empties it on each call.
let client: PGlite | undefined;

// rollback ends a transaction a failed test left open.
const empty = `
	rollback;
	do $$
	declare s name;
	begin
		for s in select nspname from pg_namespace
			where nspname !~ '^pg_' and nspname <> 'information_schema'
		loop
			execute format('drop schema %I cascade', s);
		end loop;
	end $$;
	create schema public;
`;

// An empty in-memory Postgres with every migration applied. Each call empties
// the database the last call gave, so use one at a time.
export async function testDatabase() {
	if (!client || client.closed) client = new PGlite();
	else await client.exec(empty);
	const db = drizzle({ client });
	await migrate(db, { migrationsFolder });
	return db;
}
