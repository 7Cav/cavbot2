# Smoke test

A smoke test runs a change on the test guild, where the bot is on the live
gateway and the panel is in a real browser. CI reaches neither. Every change a
member or panel user can see gets one before the release that ships it: a
slash command, a panel page, or what the bot does to channels, roles and
messages.

A smoke test has two halves. The PR that makes the change writes its check
list (step 1) and carries the `needs-smoke` label. A smoke pass (steps 2 to 6)
runs the check lists of one or more PRs on one build: an open PR's branch, or
`develop` for every merged PR still labelled `needs-smoke`. Before a release,
run passes on `develop` until no merged PR carries the label.

You run every step of a pass and write the report. The person you work for
comes in at three points only, and the step that needs them says so: consent on
the real forum, slash commands that post as them, and their alt account's
sign-in.

## 1. Write the check list

List each behavior the change alters that a member or panel user would notice.
A check is an action and the result you expect, such as "Foxhole manager
presses Purge External, and the preview lists every External holder." Note how
you will drive each check: the panel, `smoke api`, or a slash command. When a
live run cannot reach a check, such as a state only a unit test can force,
write the reason next to it. A milpac in a given state is not such a reason.
`smoke milpac` sets the milpac the bot reads for any test account, as step
3's **Milpac states** says, so discharge, retirement and re-enlistment
checks run live.

Put the list in the PR body under a **Smoke checks** heading and add the
`needs-smoke` label. Whoever runs the pass may come to it days later with only
that section, so each check names its persona or account and the result to
expect.

Done when every changed behavior in the diff has a check or a reason, and the
PR carries `needs-smoke`.

## 2. Start a pass

Pick the build. For one open PR, check out its branch with every change
committed. For merged PRs, bring a clean checkout of `develop` up to
`origin/develop` and list the PRs still waiting. One pass covers them all, so
collect each one's **Smoke checks** section.

```bash
gh pr list --state merged --label needs-smoke --json number,title --jq '.[] | "#\(.number) \(.title)"'
```

Then start the bot. In a new worktree, run `pnpm install` first.

```bash
pnpm smoke up
```

`up` builds the panel's client and starts this worktree's bot on the test
guild, with the panel at <http://localhost:8080> and its Postgres in Docker.
It reads the credentials from the main checkout's `.env` and prints variable
names only. One run at a time exists across all worktrees, since one bot token
is one gateway connection. When another worktree holds the run, `up` names it,
and `pnpm smoke down` stops it from anywhere. Start every bot through the
tool, so the lock covers it. `pnpm smoke help` lists the commands and flags.

A recording check needs one recorder for each channel it records at the same
time. The bot logs `recorder_ready` for each one that logged in, which
`pnpm smoke logs` shows. If a
recorder is missing, set up what the first-run note under "When `up` fails"
lists, then `down` and `up` again. If you can't, write the check down as
unreachable, with the reason.

Done when `up` prints `ready` and the build, such as `smoke-09dccef`, and
every recording check on your list can run or has its reason.

## 3. Run each check

Drive each check the way your list says, and write down what you saw.

**Panel.** Open <http://localhost:8080> in a browser, sign in through the
fake forum, and pick the persona the check needs:

| Persona | Lands on |
|---------|----------|
| Panel admin | The Hubs page, and opens the Foxhole and Settings pages too |
| Foxhole manager | The Foxhole page |
| Outsider | The Recordings page |

`up` saves the Foxhole group as 323, the Foxhole manager's group, and no
Joiners groups, so a Forum groups save from an earlier run doesn't change
where the personas land.

Sign out from the rail to switch persona. `pnpm smoke forum expired`,
`refused` or `down` makes the forum answer the next group check with
a 401, a 403 or nothing, which brings up the session-ended, refused and
forum-unavailable pages. `forum ok` restores it.

**Milpac states.** Every run puts a stand-in for the 7Cav API between the
bot and the real one. It passes each lookup through unchanged, except a
milpac lookup by Discord ID for an account you set. Set one with
`pnpm smoke milpac <discord-id> <state>`:

| State | The bot reads |
|-------|---------------|
| `active` | A milpac at position 2/B/1-7, so no discharge |
| `discharged` | A milpac at position Discharged |
| `dishonorably-discharged` | A milpac at position Dishonorably Discharged |
| `retired` | A milpac at position Retired, which is no discharge |
| `none` | No milpac, as for an account with none |
| `unreadable` | A failed read, as when the API is down |
| `real` | The real API's answer again |

A set milpac has a placeholder name and rank, and the bot reads it even when
the account has a real milpac. Username, gamertag, roster, LOA and rank
lookups always get the real API's answer.

Setting a state doesn't make the bot read the milpac. In production the
forum's role sync changes a member's roles after a milpac edit, and the bot
reads the milpac then. So after you set a state, change one of the account's
roles with `smoke api`, such as giving it a fixture role. A discharge check
then runs as: set `discharged`, give the fixture role, and read the
account's roles with `smoke api`. For a re-enlistment, set `active` and
remove the fixture role.

`status` lists the states in force. They last until `down`, and the next
`up` starts with none. A run started with `--env CAV_API_BASE_URL=<origin>`
sends lookups to that origin with no stand-in, and `smoke milpac` fails on
it.

**Sign-in itself.** When the change touches the forum client in
`src/panel/auth.ts`, the `/auth` routes in `src/panel/server.ts` or the OAuth
settings, start the run with
`up --forum real`, which signs in through 7cav.us. Ask the person once per run
to approve your Authorize clicks, restarts included. If the browser shows the
forum's login page, ask them to sign in there.

**Discord state.** `pnpm smoke api METHOD PATH [JSON]` calls Discord
as the bot, with `{guild}` standing for the test guild's ID. Use it to set up
fixtures, such as roles and nicknames, and to read results from roles, the
audit log and the registered commands. Write down each fixture as you make it,
for step 5.

**A second member.** No check needs a second person. Sign the person's alt
account in at <https://ptb.discord.com>, beside their own account at
<https://discord.com>, since each address keeps its own login. The alt is no
admin, so it also stands in for the member a command refuses. To make it leave,
kick it with `smoke api`. It rejoins through an invite, and Discord may show a
CAPTCHA, which the person solves.

**Sound in a recording.** `pnpm smoke speak <voice-channel-id> --seconds 90`
plays a tone as the last recorder, so nobody has to talk. Run it after `up`,
whose bot takes an idle recorder out of its channel when it starts. That
recorder can't record at the same time.

**Recording faults.** Discord itself makes the faults a pass can reach. To
move the call to another voice server, set the channel's region with
`pnpm smoke api PATCH /channels/<id> '{"rtc_region":"rotterdam"}'`.
The notice then says the recorder reconnected. Set the region back to `null`
for step 5. To deafen, move or disconnect the recorder, use its right-click
menu. No hook breaks a recorder's connection or its encryption, so write such
a check down as unreachable. `src/recording/recorder.test.ts` covers those
faults.

**Cav members.** The test guild has none of the rank roles the code holds for
production, so no test account counts as a Cav member until a panel admin sets
a rank role. A check that needs a Cav member, such as owning a spawned channel,
starts on the Settings page. Sign in as the panel admin and give one rank, such
as SGT, a test guild role. Clear the ranks whose roles show as not in the
server, then save. Give the test account that role with `smoke api`, and write
the grant down as a fixture. The smoke database keeps the rank roles between
runs, so look at the Settings page before you set them again. Until you clear
those ranks, every start logs a `rank_roles_missing` ERROR line. Expect it on
the test guild. A smoke run sends nothing to Sentry. The Discharged role on the
same page starts as the forum's, which the test guild lacks too, so every start
also logs `discharged_role_missing` until you clear it or choose a test guild
role. A check on a discharged member needs that role chosen and given to a test
account that is a Cav member.

**Slash commands.** A slash command runs from a person's Discord account. Ask
the person once per run to let you post as them, then use Claude in Chrome,
where their Discord stays signed in. Confirm the channel is in the test guild
before typing. Read the reply on the page, the one place an ephemeral reply
shows. Keep the window at its size, since resizing threw off clicks in earlier
runs.

Done when every check has a result: what you did, as which persona or account,
and what you saw.

## 4. Handle a failed check

On an open PR's branch, fix the code, commit, then `down` and `up`. A restart
ends every panel session, as in production, so sign in again. Run the failed
checks and every check the fix could affect.

On `develop` the change has already merged. Put each failed check in the
report of step 6: the check, what you saw, and the build. The person decides whether the next release waits for a
fix or they revert the PR. Either way the PR keeps `needs-smoke`, so the
release waits too, until a later pass shows the fix working or the revert
merges.

On an open PR's branch, done when every check passes on one build without a
`-dirty` suffix, so the build names a commit the PR holds. On `develop`, done
when you have written down every failed check for the report.

## 5. Clean up

Run `pnpm smoke down`. Undo every fixture on your list. Leave channels, and
anything else only a delete removes, for the person to delete. Close the
browser tab you opened.

Done when `pnpm smoke status` prints `no smoke run is up` and every
fixture is undone.

## 6. Report

Comment on each PR the pass covered: the build, each check with its persona or
account and result, each unreachable check with its reason, and each failed
check with what you saw. A comment works on open and merged PRs alike, and a merged PR's
body already became its squash commit. This repository is public, so name
people by persona or role. Forum usernames, user IDs, IP addresses and channel
contents stay out of the PR. Then remove `needs-smoke` from each PR whose
checks all passed.

Done when every PR the pass covered has its comment, and `needs-smoke` stays
only on PRs with a failed check or checks the pass could not run. For the
second kind, tell the person why so they can run them or waive them. A waiver
removes the label too.

## When `up` fails

`up` prints why. These fixes are not in its messages:

| `up` says | Fix |
|-----------|-----|
| Port 8080 or 8091 is in use | Stop the process it names, usually a bot started outside the tool |
| The bot exited during startup with a migration error, or `up` could not seed the personas' forum groups | Another branch migrated the smoke database. Run `up --fresh-db` |
| `docker is not on PATH`, or `docker run failed` | Install Docker, or start its daemon. Or pass `--env BOT_DB_DSN=<a Postgres of your own>` |
| The forum says the redirect URI is not valid, with `--forum real` | Ask the person to register `http://localhost:8080/auth/callback` on the forum client |
| Any other exit during startup | Read the end of the bot's log that `up` prints, or `pnpm smoke logs` |

A first run needs the README's **Run it locally** steps 1 and 2: a test guild
with the bot invited, and a filled-in `.env` at the main checkout's root. It
also needs Docker for the smoke Postgres. Recording checks also need:

- A recorder application invited to the test guild, with its token in
  `RECORDER_TOKENS`. The README's
  [Set up voice recording](../README.md#set-up-voice-recording) section sets
  one up.
- A second recorder, for `smoke speak` and for checks that record two channels
  at once.
- A recording role, set on the Settings page and given to the account that runs
  `/record`.
- ffmpeg with the libopus encoder on the `PATH` the bot starts with.
  `ffmpeg -hide_banner -encoders | grep libopus` shows whether a build has it.
  `up --env PATH=<dir>:$PATH` points the bot at one in `<dir>`. `smoke speak`
  uses the one on your own `PATH`.
