// Runs a worktree's bot on the test guild for a smoke test: the bot, the
// panel on http://localhost:8080, the bot's Postgres, a fake forum that signs
// the panel in as a chosen persona, and a stand-in for the 7Cav API that
// answers the milpac states a pass sets. docs/smoke-test.md says when to run
// one and what to report. It reads the test guild's credentials from the .env
// at the main checkout's root and never prints them.
import { milpacStates } from "./cavapi.ts";
import { api } from "./discord.ts";
import { forumModes } from "./forum.ts";
import { down, forum, logs, milpac, status, supervise, up } from "./run.ts";
import { speak } from "./speak.ts";

const commands: Record<string, (args: string[]) => unknown> = {
	up,
	down,
	status,
	logs,
	forum,
	milpac,
	api,
	speak,
	supervise,
};

const usage = `Runs this worktree's bot on the test guild for a smoke test.
docs/smoke-test.md says when to run one and what to report.

usage: pnpm smoke <command>

  up [--forum real] [--fresh-db] [--env KEY=VALUE ...]
          build the panel's client and run this worktree's bot with the panel
          on http://localhost:8080, and return once it is ready. --forum real
          signs in through 7cav.us, --fresh-db starts from an empty database,
          and --env sets a variable for the bot over every other (it shows in
          ps, so not for secrets)
  down    stop the run, from any worktree
  status  say whether a run is up, from which worktree, and where its logs are
  logs [--supervisor] [-n LINES]
          print the end of the bot's log, or the supervisor's
  forum ${forumModes.join("|")}
          set what the fake forum answers
  milpac <discord-id> <state>
          set the milpac the bot reads for a Discord ID: ${milpacStates.join(", ")}
          (real reads the 7Cav API's again)
  api METHOD PATH [JSON]
          call the Discord API as the bot, with {guild} in PATH for the guild ID
  speak CHANNEL_ID [--seconds N]
          play a tone into a voice channel as the last recorder, so a recording
          check needs nobody to talk
`;

const [name, ...args] = process.argv.slice(2);
if (name === "help" || name === "-h" || name === "--help") {
	process.stdout.write(usage);
	process.exit(0);
}
const command = name ? commands[name] : undefined;
if (!command) {
	process.stderr.write(usage);
	process.exit(2);
}
try {
	await command(args);
} catch (err) {
	console.error(`smoke: ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = 1;
}
process.exit();
