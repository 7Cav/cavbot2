# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Discord bot for the 7th Cavalry Gaming Regiment, in TypeScript on discord.js 14. `deprecated/` holds what is left of the Go bot it replaces: `cutover.sql`, which copies the Go bot's data, the Go migrations its test runs on, and design docs. The Go source is at tag `0.28.2` of 7Cav/cavbot2.

## Common commands

```bash
.github/scripts/gate.sh   # the CI gate (see "CI gate" below)
pnpm dev                  # run locally with .env, restarts on save
pnpm dev:web              # the panel's client with reload on save, beside pnpm dev
pnpm build                # build the panel's client into web/dist
pnpm check                # tsc and Biome
pnpm test                 # node --test, *.test.ts next to the code
pnpm fix                  # Biome format and safe fixes
```

Node 26 runs the bot's `.ts` files directly (type stripping), with no build step. Only the panel's client in `web/` builds, with Vite. Use only erasable syntax (no enums, namespaces or parameter properties), and write relative imports with the `.ts` extension.

## Required environment variables

`DISCORD_TOKEN`, `GUILD_ID`, `BEARER` (the 7Cav API token) and `BOT_DB_DSN` (the bot's Postgres), read in `src/env.ts`. See `.env.example`. Voice recording is off unless `RECORDER_TOKENS` is set, and its files go to `RECORDINGS_DIR`. `pnpm test` reads placeholders from `.env.test`.

## Architecture

- `src/commands/index.ts` is the command list and `src/events/index.ts` the event list. A new command or event is one file, then one line in its list. `ping.ts` and `ready.ts` are the examples. The README has the steps.
- `src/events/ready.ts` makes the guild's commands match the list on login, in one bulk overwrite.
- `src/db/` is the bot's Postgres, through Drizzle. The schema is TypeScript in `src/db/schema.ts`, and `pnpm db:generate` writes its migrations. The bot applies them before it logs in. The Go bot's tables are not ported: each feature port adds its own tables to the `bot` schema.
- The panel (ADR 0012) is a React client in `web/`, with Mantine themed to the forum's look, TanStack Router and React Query. `src/panel/server.ts` serves its build, the sign-in redirects under `/auth`, and a JSON API under `/api`. The client takes the API's types from the server's routes through `hono/client`, so a route change that breaks the client fails `pnpm check`.
- `src/commands/dispatch.ts` runs each slash command, called from `src/events/interactionCreate.ts`. It writes the log lines and the error reply for every command, so a command file holds only its own work.

## Conventions worth knowing

- Log with `log` from `src/log.ts`, not `console`. It writes logfmt to stdout. The `command_invoked` line is a contract with the metrics host (ADR 0011, `docs/command-telemetry.md`).
- An ERROR line also goes to Sentry (`src/sentry.ts`), so log an expected failure at WARN.
- A command reply that reports an error is fixed text plus any member input it names. It never carries an error's message.
- A migration only adds. A drop or a rename goes in a later release, since a rollback runs the previous release against the newer schema. Never edit a migration that is on `develop`.
- Prefer ephemeral replies (`MessageFlags.Ephemeral`) for admin and management commands.
- Commands set no default member permissions. On prod, Server Settings deny every command to everyone until a role is explicitly allowed, so Server Settings alone decide who may run a command.
- Command reply tests read three things from a reply: the verdict marker that opens a line (✅, ❌ or ⚠️), the names it carries, and production constants for the phrases that tell cases apart. The rest of a sentence stays free to change.

## Build/deploy quirks

### Docker compose `environment:` allowlist vs `.env`

The compose service lists each variable as `KEY: ${KEY}` in its `environment:` block. **Only those keys reach the container.** A variable added to `.env` alone feeds compose's interpolation but never reaches the bot.

## See also (durable docs)

For load-bearing decisions, see `docs/adr/`. For domain terminology, see `GLOSSARY.md`.

## Agent skills

### Issue tracker

Read `docs/agents/issue-tracker.md` before you fetch, file or change an issue.

### Triage labels

Canonical names used verbatim (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at repo root. See `docs/agents/domain.md`.

## Git

`develop` is the default branch. Use `origin/develop` as the base for every fetch, diff, merge-base, and rebase. The `default-branch` ruleset allows only squash merges, so merge with `gh pr merge --squash`.

## CI gate

Run `.github/scripts/gate.sh` before you push. CI's Gate job runs the same script. The summary it ends with (commit, tree state, Node version) is the test evidence for a review of that commit.

## Review and release gates

- **Smoke test on the test guild** for any change a member can see: a slash command or what the bot does in Discord. The PR lists its checks under **Smoke checks** and carries the `needs-smoke` label. A smoke pass runs them before the release that ships the change, so publish a release only when no merged PR carries `needs-smoke`. `docs/smoke-test.md` covers writing the checks and running a pass.
