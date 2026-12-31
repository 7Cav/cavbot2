# CavBot2

The language of cavbot2, the 7th Cavalry Gaming Regiment's Discord bot and
web panel. Define a new term here rather than in a code comment.

## Organization

**7Cav**:
The 7th Cavalry Gaming Regiment, the gaming community this bot serves. Its
wiki at https://wiki.7cav.us/ is the member-facing reference for the
regiment's structure and terms.

**Cav member**:
A Discord member who holds a rank role and whose milpac shows no discharge.
A retiree is one. Member-facing copy says "Cav member".
_Avoid_: rank holder (in copy), trooper (in copy), verified member, Cav.

**Rank ladder**:
The regiment's 29 ranks in seniority order, most senior first. The handover
rule ranks occupants by the rank role each one holds.
_Avoid_: rank list, rank table, seniority list, role ladder.

**Rank role**:
The Discord role that counts as one rank on the rank ladder, set by a panel
admin. A rank has one or none, and a role counts for one rank at most. A
discharged trooper keeps theirs.
_Avoid_: Cav role, member role, rank (for the role).

**Discharged role**:
The Discord role the forum gives a trooper while their milpac's position is
Discharged, set by a panel admin. A dishonorable discharge brings none.
_Avoid_: discharge role, past member role.

**Department**:
One of the twelve parts of the regiment /afsm checks: S1 (Personnel), S2
(Intelligence), S3 (Operations), S5 (Public Affairs), S6 (Information
Systems), S7 (Training), WAG (Wiki Admin Group), RTC (Recruit Training
Command), RRD (Regimental Recruiting Department), MP (Military Police), ODS
(Officer Development School) and NCOA (Non-Commissioned Officer Academy).

**Position**:
A trooper's assignment as their milpac records it, in free text such as
2/B/1-7, Reservist or a department code like S1.

**Position group**:
A unit as the milpacs name it, grouping its positions, such as ACD at
battalion level or D/ACD, a company within it.

**Zulu**:
UTC, the regiment's standard time, written with a z suffix as in 2300z.
Wherever the bot decides which day something falls on, as in counting
accountable days, a day is a UTC calendar date.
_Avoid_: GMT.

## Member records

**Milpac**:
One trooper's record in MILPACS, the regiment's personnel record system.

**Forum username**:
A member's handle on the forum, also stored on their milpac. The bot finds a
member's milpac by it.

**Connected Discord account**:
The Discord account a forum user has connected to their forum account on the
forum's connected accounts page. The Discord ID a milpac names is this
account's, so a milpac whose forum user connected none names no Discord
account.
_Avoid_: linked Discord, Discord link, discordId.

**Roster**:
The troopers the milpacs list under a department or position group, such as
everyone in S1 or in D/ACD.

**Discharge**:
A trooper's state while their milpac's position is Discharged or
Dishonorably Discharged. A retirement is not one, and a re-enlistment ends one.
_Avoid_: past member, separation. Retirees are past members too.

## Forum + LOA

**Forum**:
The regiment's Xenforo web forum. Members file PAFs there, and a post there
is what keeps a trooper from going AWOL.

**LOA**:
Leave of absence: a trooper's notice, filed as a PAF or posted by hand in
its own thread in an LOA node, that they will be away for a date range. It
belongs to its Subject, and a second LOA is always a new thread.

**Needs-review LOA**:
An LOA that can't be taken as written: its dates can't be read, it ends
before it starts, it runs more than 14 days, or it names no member. It
covers none of its days.
_Avoid_: malformed LOA, invalid LOA.

**PAF**:
Personnel Action Form: the forum form a personnel action is filed on, such
as an LOA request, which names a Submitter and a Subject.

**Subject**:
The trooper an LOA is for, the one going on leave. The bot attributes the
LOA to its Subject and nobody else.
_Avoid_: username (bare), because PAFs have carried the Submitter and the
Subject under the same Username label.

**Submitter**:
The account that files a PAF. For an LOA, the Subject themselves or someone
filing for them, such as their squad lead.
_Avoid_: author, poster.

**LOA node**:
A forum section that holds LOA threads.

## Eligibility / tracker concepts

**AFSM**:
The Armed Forces Service Medal, given for service in a department. /afsm
lists the members of one department who have served in it for a year and
have no AFSM for it from the past year.

**S6 IT full status**:
Full membership of the S6 IT team, which a probationary member is promoted
to. /s6-it-check lists the members who have held an S6 IT position for six
months.

**AWOL**:
A trooper with more than 7 accountable days. The regiment expects a forum
post at least once a week, and any post counts. AWOL comes from forum posts
alone, never from the milpac.

**Accountable day**:
A UTC calendar date after a trooper's last forum post, up to and including
today, that none of their LOAs covers.

**LOA tag**:
The "LOA" or "LOA needs review" mark at the end of a trooper's /awol row,
linked to the LOA's thread when the bot knows it. "LOA" marks an LOA that
includes today, and puts the row under "On LOA". "LOA needs review" marks a
needs-review LOA that a leader reads before acting on the row.
_Avoid_: tag on its own, which is a picker's selected item; flag, a holder
list row's mark; badge.

**Accuracy disclaimer**:
The warning at the top of every /afsm reply, with or without names, that the
list may be wrong because milpac records are typed by hand.

## Member welfare

**Helpline card**:
The crisis and mental-health services /helpline posts, optionally addressed
to a member. Every service on it is an outside organisation. The regiment
names no internal crisis contact, since no volunteer roster is staffed,
trained and always available the way those services are. A changed phone
number or dial sequence on it is a correctness fix, not a copy edit.

## Foxhole roles

The Discord roles the regiment gives members for the game Foxhole, and the
panel page and `/foxhole` commands that manage who holds them. What a Foxhole
role unlocks is set in Discord, outside the bot.

**Foxhole role**:
A Discord role the `/foxhole` commands and the Foxhole page give and take by
its exact name, Internal or External. The bot answers for who holds it,
never for what it unlocks.
_Avoid_: Warden role (a faction the regiment no longer plays).

**Internal / External**:
The two Foxhole roles, Internal for Cav members and External for outside
collaborators from allied groups. The bot enforces neither meaning and checks
no rank role before an Internal grant.
_Avoid_: access tier.

**War**:
One Foxhole war, the game's campaign from its start to a victory. Foxhole
role membership lasts one war.
_Avoid_: season, round.

**Purge**:
Taking a Foxhole role off every holder in one Foxhole action when a war ends.
Re-adding the approved Foxholers afterwards is a separate Foxhole action.
_Avoid_: reset, wipe, clear.

**Approval**:
A Foxhole manager's mark that a Discord member gets one Foxhole role back
after every purge, and a member can carry one for each role. It outlives a
purge and the member leaving the server, and only a person clears it, by hand
or by removing that role from the member on the panel.
_Avoid_: locked (a spawned channel's term), whitelisted, pinned, preset.

**Approved Foxholer**:
A Discord member with an approval for at least one Foxhole role, a Cav member
and an outside collaborator alike.
_Avoid_: approved collaborator (an outside one only), approved member (reads
as a Cav member), approved player.

**Note**:
A Foxhole manager's free text about one Discord member, one per member,
started only on a Foxhole role holder or an approved Foxholer. It
outlives a purge, the member losing the role and the member leaving the
server, and only a person changes or clears it.
_Avoid_: comment, remark, reason (Discord's audit log word for why a change
was made).

**Validated internal unit**:
A position group whose current roster the regiment treats as belonging in
Internal, such as D/ACD. Not every unit is one.

**Foxhole group**:
The one forum group whose members are Foxhole managers. Who is in it is
decided on the forum. A panel admin sets which group it is on the Settings
page. Until one does, it is 323.
_Avoid_: warden group, warden allowlist.

**Foxhole manager**:
A signed-in forum user in the Foxhole group, such as a Foxhole leader, who
opens the Foxhole page. A panel admin can do everything a Foxhole manager
can.
_Avoid_: warden manager, warden admin, Foxhole leader (as the panel's name
for the role).

**Foxhole page**:
The panel page that lists every Foxhole role holder and approved Foxholer
with their notes, and starts Foxhole actions. Its tabs hold the holder
list, the no-role view, the action blocks and its change log.
_Avoid_: warden page, warden dashboard.

**Holder list**:
The Foxhole page's list of every Foxhole role holder and every approved
Foxholer, read from the member list as it stands when the page loads.
_Avoid_: roster (a unit's roster), member list (the bot's copy of the whole
guild).

**Selection**:
The members a Foxhole manager has ticked in the holder list. It lasts
through searches, filters and tab switches but not a reload, and ends
when an Approve, a Clear approval or a removal made from it goes ahead.
_Avoid_: ticked members, selected set. A picker's selected set is its
stored items.

**Selection bar**:
The holder list's buttons that act on the selection: Approve, Clear
approval, Remove Internal and Remove External.
_Avoid_: toolbar (the list's search and filters), bulk actions.

**Action block**:
One of the three Foxhole page blocks that start Foxhole actions: Add
members, Add a unit's roster and After a war.
_Avoid_: action panel, action form.

**No-role view**:
The Foxhole page's No role tab, which lists the members with a note who hold
no Foxhole role and have no approval.
_Avoid_: holder list (nobody in it holds a Foxhole role).

**Flag**:
A display-only mark on a holder list row that points a Foxhole manager at a
member worth a second look. The marks are "no rank role" and "discharged"
on an Internal holder or a member with an Internal approval who holds no
rank role or holds the Discharged role, "not in the server", and
"approved, doesn't hold Internal" or "approved, doesn't hold External".
_Avoid_: warning, alert, issue.

**Member list**:
The bot's copy of every member of the guild, which the holder list and the
Joiners page are read from, partial after each connect until Discord's last
part arrives. A resumed session keeps it.
_Avoid_: member cache, roster (a unit's roster is a different list).

**Foxhole action**:
One change to who holds the Foxhole roles, made on the Foxhole page or by a
`/foxhole` command: an add, a removal, a roster add, a purge or a re-add of
the approved Foxholers. No two run at once, whichever path started them.
_Avoid_: bulk action, job, task, operation, lock (a spawned channel's
state, not the rule that keeps two actions apart), starter for who started
one (a recording's).

**Report**:
The record of one Foxhole action started on the Foxhole page, and that
action's change log entry. It names who started the action and how it
ended, and lists the members it changed, skipped, failed on and never
attempted, a roster add's by forum username. It also keeps what its
preview showed that names no member: an add's pasted lines that added
nobody, and a roster add's troopers with no Discord account.
_Avoid_: summary, results, receipt.

**Latest report**:
The report of the most recent Foxhole action started on the Foxhole page,
which the page shows above the action blocks.
_Avoid_: current report, last report. "Last" can read as the final one.

**Retry**:
Starting a finished Foxhole action again on only the members its report
missed: those it failed on, then those it never attempted. It opens a
preview holding only them, even for a re-add, which has no preview of its
own.
_Avoid_: re-run, resume, re-add (giving approved Foxholers their roles back
after a war).

**Result line**:
A line on the Foxhole page telling a Foxhole manager what their last save
did that the list alone doesn't show: the members an Approve skipped for
holding no Foxhole role, or a cleared note that took its member off the page.
_Avoid_: result note (a note is a Foxhole manager's text about a member),
message.

## Winged aviators

The Discord roles that mark the regiment's winged aviators, one for Arma and
one for DCS, and the `/winged-aviator` command aviation staff use to give and
take them. Discord's own settings decide what each role unlocks.

**Winged Aviator role**:
Winged Aviator - Arma or Winged Aviator - DCS, the Discord role a winged
aviator of that game holds while they are in the server and their milpac
shows no discharge.
_Avoid_: wings, aviator role.

**Winged aviator**:
A member someone gave a Winged Aviator role, with `/winged-aviator` or by
hand. The status belongs to that role, so a member can have it for both
games. A discharge or leaving the server takes only the role off, and the
status ends when a person removes the role.
_Avoid_: pilot, approved aviator.

**Aviation staff**:
A/1-7 Staff, A/ACD Staff and Foxhole Staff, who lead the winged aviators.
Any of them can make or end any member's status as a winged aviator.
_Avoid_: aviation leadership, aviation managers.

## Warnings

The bot replaces MEE6's `/warn` and `/infractions` (#971).

**Warning**:
A record that a member broke a rule, with its reason, given with `/warn`.
The bot keeps it and posts a public notice in the channel it was given in.
A warning does nothing else to the member. Removing it deletes the record
and marks the notice removed. `/warn` refuses bots, the server owner and
members with Administrator too.
_Avoid_: infraction (MEE6's word, kept only in command and button names),
strike.

**Immune role**:
A role whose holders `/warn` refuses. A panel admin sets the immune roles on
the Settings page.
_Avoid_: protected role, exempt role.

## Temporary voice channels

The bot replaces MEE6's "Temporary Channels" plugin. A member joins a hub, the
bot creates a spawned channel for them, and the spawned channel is deleted when
it empties: at once, or after its hub's delete delay. Hub settings are edited
in the panel, never in code.

**Hub**:
A voice channel that, when a member joins it, causes the bot to create a
spawned channel and move the member into it. Each hub carries its own
settings. MEE6 calls this "join to create".
_Avoid_: join-to-create channel, creation trigger, hub voice channel.

**Spawned channel**:
The voice channel a hub creates for the member who joined it. Named from the
hub's base string plus a per-hub number.
_Avoid_: temp channel, temp VC, temporary channel, personal channel.

**Owner**:
The occupant a spawned channel belongs to, or nobody. Owning is what lets a
member rename or lock it, as far as its hub allows each; a moderator role
does both without owning. The owner was a Cav member when they took the
channel, and ceasing to be one in Discord later does not end the ownership.
The creator at first, if they are one; after a handover, whoever the
handover named. A bot-internal marker that grants no Discord permission.
_Avoid_: interim controller, controller, creator (for the current owner).

**Handover**:
The bot giving ownership of a spawned channel to an occupant. When the owner
leaves, the highest-ranked occupant who is a Cav member takes over, ties
broken by lowest user ID; with no such occupant the channel has no owner.
When a Cav member joins a channel with no owner, they take over. A save of
the rank roles applies the rule to every spawned channel at once. At that
save, an owner who is no longer a Cav member hands over, and a channel with
no owner goes to its highest-ranked occupant who is one. A handover is final: a
returning creator is an ordinary occupant.
_Avoid_: hand off, hand back, succession, transfer, loan.

**Restart sweep**:
The bot's check, when it connects, of every spawned channel it holds a
stored record of against the guild. A recorded channel that is gone loses
its record. An empty one is deleted with its record once its hub's delete
delay passes with nobody joining, counted from when it emptied if the bot
saw that happen, and otherwise from the sweep. An occupied one is tracked
again, its owner restored or elected by the handover rule. A channel with no
record is never touched.
_Avoid_: adoption, orphan sweep, recovery, reap, resync.

**Spawn in flight**:
A spawned channel from the moment Discord confirms its create until the bot
sees the creator inside, or finishes its compensating delete. A restart sweep
that overlaps this interval leaves the channel alone.
_Avoid_: pending spawn, unsettled channel, protected channel, marked
channel.

**Ownership notice**:
The bot message in a spawned channel's text chat that names the current
owner, or says there is none. Posted when the channel is created and at
every handover. It pings nobody. On a hub with renaming on, it offers the
owner channel names built from their billets as buttons.
_Avoid_: announcement, banner, status line, welcome message.

**Moderator role**:
A Discord role that may rename, lock and unlock any spawned channel it
covers without owning it, as far as the hub allows each, and that no lock
keeps out. Set per hub, or once for every hub; a hub's moderator roles are
the union of the two. Grants no Discord permission beyond getting past a
lock.
_Avoid_: staff role, admin role, global moderator, default moderator.

**Lock**:
A spawned channel's state in which only its guests and its hub's moderator
roles may join. Everyone else still sees the channel, with Discord's
padlock, and cannot read its text chat. The owner or a moderator locks it,
on a hub that allows locking. It belongs to the channel, not to whoever set
it, and lasts until someone unlocks it or the channel is deleted.
_Avoid_: private channel, closed channel, hide (a hidden channel is out of
sight; a locked one is not).

**Guest list**:
The members a locked channel admits: everyone who has been inside it since
it locked, however they got in, and everyone let in. Each lock starts a new
one; unlock clears it. A guest is one member on it.
_Avoid_: allowlist, whitelist, permit list, invite list.

**Let in**:
To put a member who is outside a locked channel on its guest list. Done by a
moderator or by whoever locked the channel. It never shows a member a
channel they could not already see.
_Avoid_: admit, invite, permit, allow.

**Lock notice**:
The bot message in a locked channel's text chat that names who locked it and
carries the controls to unlock it and to let someone in. Posted at each
lock. At unlock it is edited to name who unlocked the channel, and loses its
controls.
_Avoid_: lock panel (the panel is the web UI), control panel, tool, widget.

**Knock channel**:
A spawned channel whose name starts with 🚦, asking members outside to knock
before they join. A courtesy the bot does not enforce: a knock channel keeps
nobody out, where a lock does. The name is its only record.
_Avoid_: soft lock, do not disturb, knocked channel, knock (for the channel
or its 🚦).

**Knock**:
A member outside a knock channel asking the people inside whether they may
join. Members do it among themselves; the bot plays no part.
_Avoid_: request to join, let in (a lock's term, and done by the bot).

**Eligible role**:
A live Discord role that is not managed and is not `@everyone`. The only
kind a role picker offers, and the only kind a save may add.
_Avoid_: offered role, valid role, pickable role, selectable role.

**Unavailable role**:
A stored role that is no longer eligible, kept with whatever it grants until
a person removes it in the panel. Two reasons: deleted, when the role is
gone from Discord, and managed.
_Avoid_: legacy role, stale role, orphaned role, ghost role.

**Permission source**:
The per-hub setting that chooses what a spawned channel inherits its
permissions from, the hub's category or the hub channel itself.
_Avoid_: sync, category sync, synchronize permissions.

**Delete delay**:
How long a spawned channel must stay empty before the bot deletes it. Set
per hub, and read as it stands now, so a change reaches the channels already
waiting; none means the moment the channel empties. A join cancels the wait,
and the next empty starts it again.
_Avoid_: keep alive (MEE6's term), grace period, linger, timeout, cooldown.

**Register**:
To make an existing voice channel a hub through the panel. The other way a
hub comes to exist is the panel creating the channel itself.
_Avoid_: adopt (for a hub), import, link, attach.

**Disabled hub**:
A hub that keeps its channel and its settings but spawns nothing. A join to
it does nothing. Its spawned channels live on until empty.
_Avoid_: paused hub, inactive hub, archived hub, hub off.

**Broken hub**:
A hub whose channel is gone from Discord or has no category. Discord's state
makes it so, never a panel setting, and the panel works it out each time it
shows the hub and never stores it. A join can reach only the no-category
kind, and it spawns nothing.
_Avoid_: orphaned hub, stale hub, dead hub, unhealthy hub.

**Removed hub**:
A hub that a removal deleted. The panel keeps its change log, and its voice
channel may still be in Discord.
_Avoid_: deleted hub, former hub, archived hub, old hub.

**Spawn failure**:
A join to an enabled hub that ends with no spawned channel for the member.
Two kinds: a failure Discord returned on the create or the move-into, and a
refusal the bot decided itself, which only a broken hub causes. A join that
ends because the member left the hub is not one, however the bot learns of
the leave.
_Avoid_: create failure, failed create, failed join, refused join.

**Preview**:
What the panel shows of a change before making it, with the Confirm that
makes it. Removing a hub, deleting a recording and every Foxhole action but a
re-add have one, and so does a Retry of a re-add. So does a rank roles save
that stops anyone counting as a Cav member.
_Avoid_: dry run, summary.

**Save**:
One submitted panel form that changes what the panel stores. It begins once
the group check allows it, runs to its end whether or not the browser waits,
and takes effect when the store holds the change. A refused save changes nothing. A
save that fails leaves the store as it was, though a Discord change it
already made may stay.
_Avoid_: submit, submission, write, commit.

**Refusal**:
The answer that turns a request down before anything changes: a command's
reply to a run, the note a panel form shows on a refused save, or the
no-access page for a request the visitor may not make. Only the person who
asked sees it.
_Avoid_: rejection, error reply (which also covers a run that failed after
it started).

**Unsaved edit**:
What a panel user typed into a form and has not saved. It stays in the form
when a save fails or the session has ended, and a reload drops it.
_Avoid_: draft, kept values, kept note.

**Change log**:
The panel's record of each change made through it: who made it, when, and
what changed. Every save that takes effect has one entry, holding the old
and new values, except a recording's deletion and what is done to its share
link. Every Foxhole action started
on the Foxhole page has one too, its report. Each hub's form shows the hub's
own entries, and each removed hub's entry on the Hubs page opens that hub's,
its removal included. The guild-wide moderator section and each section of
the Settings page show the entries of their own saves, which reference no
hub, and the Foxhole page shows its own. A change made by a command or by
hand in Discord has none.
_Avoid_: audit trail, audit log (that is Discord's), history.

**Stale form**:
A form loaded before another save of what it shows took effect, whose own
save would undo that save unseen. A save from it is refused. A rename made
in Discord does not make a form stale.
_Avoid_: conflict, collision, race, outdated form, edit conflict.

**Panel**:
cavbot2's web UI at `cavbot2.7cav.us`. Any forum user can sign in through
the forum, and the group check decides which pages each one sees.
_Avoid_: dashboard, admin UI, settings screen, config.

**Panel session**:
The panel's record that a browser is signed in as one forum user. Created at
the OAuth callback, for any forum user, and holds the Discord ID their milpac
names, if any, which finds the recordings they started. When sign-in can't
find it for a user with a milpac, a recording page looks again. Ended by sign-out,
two hours after sign-in, or by the forum refusing the token or refusing to
say who the user is. A group
check that grants nothing leaves it running.
_Avoid_: login, token session, forum session, auth cookie.

**Pending sign-in**:
The panel's record of one sign-in between the redirect to the forum and the
callback, with the panel page the sign-in comes back to. Consumed by the
callback, whatever its outcome, or dropped after five minutes.
_Avoid_: auth request, login attempt, OAuth state, flow.

**Group check**:
The panel's test of the signed-in forum user's forum groups, primary or
secondary, on every request. The groups decide what the panel session can
see. They never end it. One of the panel's admin groups makes them a panel
admin. The Foxhole group makes them a Foxhole manager. A Joiners group lets
them open the Joiners page. An outsider opens the Recordings page alone. The
admin groups come from the bot's configuration, and the Foxhole group and the
Joiners groups from the Settings page.
_Avoid_: allowlist check, permission check, authorisation, role check.

**Panel admin**:
A signed-in forum user the group check finds in one of the panel's admin
groups. Opens every page and takes every action on the panel.
_Avoid_: admin (bare), staff, allowlisted user, moderator (a spawned
channel's), Foxhole manager (a narrower role).

**Outsider**:
A signed-in forum user the group check finds in none of the panel's groups,
neither a panel admin, a Foxhole manager nor in a Joiners group. Opens the
Recordings page, which lists the recordings they started, or says they have
none yet.
_Avoid_: user outside the admin groups (a Foxhole manager is one too), user
in neither group, user in no group, guest, unprivileged user.

**No-access page**:
The panel page for a request the visitor's forum groups don't allow. A
recording they didn't start is not one: it reads as one that doesn't exist.
_Avoid_: forbidden page, access denied page, 403 page.

**Settings page**:
The panel page where a panel admin sets the guild-wide settings that belong
to no hub: the rank roles, the recording roles, the immune roles, the AO
roles, the Foxhole group and the Joiners groups.
_Avoid_: admin page, config page, preferences.

**Rail**:
The side column on every signed-in page: the identity block, Sign out, the
version line and a link to each page the visitor may open. Every signed-in
visitor may open the Recordings page.
_Avoid_: sidebar, nav, menu.

**Block**:
One bordered unit of a panel page, with a gold header rule. The unit a
page's layout rules bound.
_Avoid_: card and section (for a page unit; the helpline card is a Discord
message), widget.

**Tag**:
One selected item as a picker shows it, with its remove control. A role
picker's tag shows an unavailable role with its reason.
_Avoid_: chip, pill, badge.

**Search list**:
The list of candidates a picker's add control opens, filtered as the person
types. A role picker's search offers the eligible roles not yet selected. The register picker's channel
search offers the voice channels that are not hubs.
_Avoid_: dropdown, popover, menu, combobox.

## Voice recording

Designed in #10. The bot replaces Craig. A member starts a
recording of the voice channel they are in, a recorder joins it, and the bot
keeps what each speaker said as a separate track.

**Recording**:
The audio of one voice channel captured by a recorder from the moment its
starter starts it until it stops, kept as one track per speaker and a mix.
It stops by itself at 6 hours, or at once when nobody is left to record.
A channel has one recording at a time, so a start in a channel already
being recorded is refused. Deleted 30 days after it stops, or sooner, whole,
by its starter or a panel admin.
_Avoid_: session, capture, craig (as a verb).

**Starter**:
The member who started a recording, which takes a recording role. They can
always stop it. Apart from panel admins, the only person who can pull it from
the panel, unless one of them makes a share link.
_Avoid_: owner (a spawned channel's), host, requester, recorder.

**Recorder**:
A Discord account, separate from the bot's own, that joins a channel to
record it and is in voice only while it records. Each records one channel at
a time, so a recording starts only when a recorder is free. Temp VC takes no
notice of one: it spawns no channel, and is never an occupant, a guest or an
owner. With none configured, nobody can record.
_Avoid_: recording bot, Craig, the bot (for this account).

**Offline recorder**:
A recorder with no gateway session, so it is not free. One in a gateway
outage comes back by itself. One whose login at startup failed, as on a bad
token, stays offline until the bot restarts.
_Avoid_: reconnecting recorder, restarting recorder.

**Recording role**:
A Discord role, set once for the guild in the panel, whose holders may start a
recording and stop any recording, from anywhere. With none set, nobody can
record.
_Avoid_: recorder role, record permission, recording permission.

**Capture**:
The raw file of a recording, holding every packet its recorder heard and when
each arrived. The bot builds the tracks from it once the recording ends, and
can build them again.
_Avoid_: raw recording, dump, log.

**Track**:
One speaker's audio for the whole of a recording, silent wherever they were
not talking, so every track in a recording lines up from its start. A
speaker who leaves and rejoins keeps one track.
_Avoid_: stream, channel (that is Discord's), file.

**Speaker**:
Anyone the recorder heard during a recording. Not necessarily a Cav member:
an applicant in an S2 interview is a speaker. A recruit holds the `RCT` rank
role, so is a Cav member; an applicant holds none.
_Avoid_: participant, attendee, member (for this role).

**Gap**:
A stretch of a recording when the recorder could not hear the channel,
because its connection to the voice server dropped, the call moved to a
voice server it had not reached yet, its encryption setup stalled, nothing
came from the voice server, nothing it received could be decrypted, or
someone server-deafened it. Every track is silent there, whether or not
anyone spoke.
_Avoid_: dropout, outage, stall (one cause of a gap).

**Mix**:
One file of every track in a recording played together, built when the
recording stops. A recording with no speakers has no mix.
_Avoid_: mixdown, combined track, merged audio.

**Info file**:
The text file kept with a recording that names its channel, starter, start
and stop times in Zulu, how it ended, and each speaker's display name and
Discord ID.
_Avoid_: metadata, manifest, readme.

**Cut-short recording**:
A recording that ended because the bot shut down or crashed, or by a fault:
the recorder could not get its connection or its encryption back, heard
nobody in the first minute, or could not write the capture. What it captured
up to then is kept.
_Avoid_: failed recording, aborted recording, broken recording.

**Recordings page**:
The panel page every signed-in forum user opens, listing the recordings they
started, with each one's downloads, its deletion date and a Delete that
removes it sooner. One who started none reads that there are none yet.
One the panel can't yet find in Discord reads why, and what to do.
A panel admin can switch it to every recording. The link the starter gets at the start opens the recording here.
_Avoid_: recordings dashboard, recordings list.

**Share link**:
A link that opens one recording's channel, times and downloads with no
sign-in, for anyone who has it. Its starter or a panel admin makes it, and
either can turn it off. It ends with the recording, and a new one never has an
old one's address. Nobody can delete with it. Its page names the starter and
the speakers and shows no Discord ID, so its zip leaves out the info file.
_Avoid_: public link, guest link, token.

**Recording notice**:
The bot message in the recorded channel's text chat that says a recording is
running, names its starter and who can download it, and carries the Stop
button. Posted once the recorder is in the channel. It lists what happened
with the time into the recording, such as a reconnect, and at the stop it
says why. A recording goes on when its notice is gone. The starter gets the
link to the recording in the panel by DM, and in the reply to their command.
_Avoid_: recording panel (the panel is the web UI), banner, announcement.

## Discord metrics

How the Discord server is used, counted in group totals and never per member
(ADR 0021, in `deprecated/`).

**Metrics page**:
The panel page that shows panel admins the server's Discord activity in
group totals.
_Avoid_: dashboard, analytics, stats.

**Section**:
A Discord channel category holding at least one channel, as the Metrics page
counts it. A company or department section counts voice by its role. Not a
page unit, which is a block.
_Avoid_: category (for the row), unit.

**Active**:
Sent a message, or was in voice outside the AFK channel and not
self-deafened, in the window. "Talked" means the same for a new member.
_Avoid_: engaged, online.

**Report week**:
The latest complete Monday to Sunday week in Zulu, the week the Metrics page
reports on.
_Avoid_: current week (the one still running).

## Joiners

New members of the Discord server, named to the people who welcome them
(ADR 0021, in `deprecated/`).

**AO**:
One of the regiment's games. The Joiners page names it by its AO role's
Discord name.

**AO role**:
The Discord role that marks a member as playing an AO, set by a panel admin
on the Settings page. A member can hold several.
_Avoid_: game role.

**Joiner**:
A member of the Discord server who joined in the week being read. A member
who takes up a new AO is not a joiner.
_Avoid_: recruit (a joiner may never enlist).

**Joiners page**:
The panel page that shows, for one week, how many joiners each AO got, each
AO's joiners by name with their join times, and the pipeline in group
totals. It shows no activity per member.
_Avoid_: join report, recruitment dashboard.

**Joiners group**:
A forum group whose members open the Joiners page, such as an AO's leaders.
Who is in it is decided on the forum. A panel admin sets the Joiners groups
on the Settings page, and opens the page too.
_Avoid_: recruiter group, AO leader group.

## External systems

**7Cav API**:
The regiment's web API at api.7cav.us, where the bot reads milpacs, rosters
and LOAs.

**Bot Postgres**:
The bot's own database, and the only one it writes to.

## Observability

Usage goes to the regiment's Grafana stack at metrics.7cav.us, and failures
go to Sentry. Neither one carries the other's signal (ADR 0011).

**Command telemetry**:
The usage record of one slash command run: which command, how long it took
and who ran it. It never records a failure.

**Missed acknowledgement**:
An interaction Discord dropped because the bot's acknowledgement did not
reach Discord within 3 seconds of the interaction's creation. The member
sees "The application did not respond".
_Avoid_: expired interaction (the 15-minute limit on editing a reply is a
different limit), timeout.

**Abandoned page load**:
A panel page load whose connection closed before the panel answered and
before the page's time budget ran out. Usually the browser left, by
navigating away, reloading or closing the tab. It is expected, not a
failure, so it leaves an INFO line and no Sentry event. A page still loading
when its budget runs out has failed, and is not an abandoned page load.
Neither is a load whose read failed for its own reason as the connection
closed.
_Avoid_: browser leaving, client disconnect, cancelled request, timeout.

**Time budget**:
The one deadline shared by every read a panel page load makes, and by any
wait for Discord to send the bot the guild's data or the member list,
starting when the page begins reading. A load still reading when it runs out
fails at once, whatever read it is waiting on, and the page says it took too
long. A load still waiting on Discord fails at once too, and the page says
Discord has not sent the data. The Foxhole and Joiners pages are the
exception. They show a notice in place of whatever needs the member list.
The Foxhole page shows the rest. Every block on the Joiners page needs the
list, so there the notice replaces the whole report. Downloading a
recording's mix or zip has no time budget.
_Avoid_: page timeout, deadline.

**Failed start**:
A start of the bot that ends before the bot is running, because a startup
step failed. A stop during startup is not a failed start, but a step that
fails for its own reason while a stop is waiting still is. A failure while
the bot shuts down is not one.
_Avoid_: crash, boot failure, startup panic.

**Gateway outage**:
The span from a gateway session, the bot's own or a recorder's, losing its
connection to Discord, other than by a close on purpose as at shutdown,
until Discord next answers the session with READY or RESUMED. One that lasts
a minute sends one Sentry event however long it goes on, and one that ends
sooner sends nothing.
_Avoid_: disconnect (the moment it starts), downtime.
