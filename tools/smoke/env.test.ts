import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	botEnv,
	parseEnvFlags,
	requiredRealKeys,
	smokeOverrides,
} from "./env.ts";

const run = {
	dsn: "postgres://smoke",
	cavApi: undefined,
	version: "smoke-abc1234",
	recordings: "/tmp/recordings",
};

describe("botEnv", () => {
	it("lets the env file beat the shell, the smoke overrides the file, and the flags all", () => {
		const env = botEnv(
			{
				KEPT: "shell",
				GUILD_ID: "shell",
				LOG_LEVEL: "shell",
				PANEL_ADDR: "shell",
			},
			{ GUILD_ID: "file", LOG_LEVEL: "file", PANEL_ADDR: ":80" },
			{ PANEL_ADDR: "127.0.0.1:8080", SENTRY_DSN: "" },
			{ LOG_LEVEL: "debug" },
		);
		assert.equal(env.KEPT, "shell");
		assert.equal(env.GUILD_ID, "file");
		assert.equal(env.PANEL_ADDR, "127.0.0.1:8080");
		assert.equal(env.SENTRY_DSN, "");
		assert.equal(env.LOG_LEVEL, "debug");
	});

	it("keeps the INFO line the run waits for", () => {
		for (const level of ["WARN", "error"])
			assert.equal(botEnv({}, { LOG_LEVEL: level }, {}, {}).LOG_LEVEL, "info");
	});
});

describe("parseEnvFlags", () => {
	it("splits at the first = and keeps the last of a repeated key", () => {
		assert.deepEqual(
			parseEnvFlags(["A=1", "DSN=postgres://u:p@h/db?x=y", "A=2", "EMPTY="]),
			{ A: "2", DSN: "postgres://u:p@h/db?x=y", EMPTY: "" },
		);
	});

	it("refuses a flag with no key", () => {
		for (const flag of ["NOVALUE", "=x"])
			assert.throws(() => parseEnvFlags([flag]));
	});
});

describe("smokeOverrides", () => {
	it("leaves the real forum's sign-in to the env file, and Sentry off either way", () => {
		const o = smokeOverrides({ ...run, forum: "real" });
		for (const forum of ["fake", "real"] as const)
			assert.equal(smokeOverrides({ ...run, forum }).SENTRY_DSN, "");
		for (const key of [...requiredRealKeys, "PANEL_GROUP_IDS"])
			assert.equal(key in o, false, key);
		for (const key of requiredRealKeys)
			assert.ok(smokeOverrides({ ...run, forum: "fake" })[key], key);
	});
});
