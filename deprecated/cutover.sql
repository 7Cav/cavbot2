-- Copies the Go bot's data into the TypeScript bot's tables, which must be
-- empty. It only reads the Go tables, and any failure, such as a second run,
-- changes nothing. Both bots must use one database.
--
-- Run every command in the existing stack's compose project, since the project
-- decides which volumes they use. They use docker-compose.yml's service names.
--
-- Go on to the next step only once a step has worked. If one fails, stop.
--
-- 1. Tell the starters of old recordings to download what they want to keep,
--    from the Go bot's Recordings page. The copy leaves recordings out, and
--    step 6 deletes them.
-- 2. Wait until no recording is running, since step 3 would end it. Then this
--    prints {"recording":false}:
--    curl https://cavbot2.7cav.us/recording-status
--    Then wait until the starter of the last recording has downloaded it.
--    Right before step 3, run the check again, and look at "Every recording"
--    on the Go panel's Recordings page (/recordings?view=all, panel admins).
--    If one is running or is new since your last look, do this step again.
-- 3. Stop the Go bot, which ends its open voice sessions:
--    docker compose stop cavbot2
-- 4. Point the stack at the TypeScript release's tag, as a deploy's forced
--    command does, and pull it with docker compose pull cavbot2. A prerelease
--    pushes the image but deploys nothing. Then make the new tables with that
--    image, without starting it:
--    docker compose run --rm cavbot2 node -e 'import("/app/src/db/index.ts").then((m) => m.migrateDatabase())'
-- 5. docker compose exec -T postgres psql -U cavbot -d cavbot -v ON_ERROR_STOP=1 < deprecated/cutover.sql
-- 6. Only once step 5 has printed COMMIT, empty the recordings volume. This
--    deletes every file of every recording the Go bot made, and nothing brings
--    them back. You can still go back to the Go bot after this, but without its
--    old recordings. It worked if it prints "emptied":
--    docker compose run --rm --no-deps cavbot2 sh -c 'find /recordings -mindepth 1 -delete; touch /recordings/.keep && [ "$(ls -A /recordings)" = .keep ] && echo emptied'
--    Both bots name a recording's folder by its ID from 1, so a new recording
--    would land among an old one's files. The command runs as the stack's own
--    user, 65534 in production, which owns the volume there. Don't add
--    --user root: production drops every capability, so root can't delete there.
--    Leave .keep in place. Docker gives an empty volume to the image's user,
--    node, when a container starts, and the bot then can't write to it.
-- 7. Start the TypeScript bot:
--    docker compose up -d cavbot2
--
-- Rows keep their Go IDs, except the change log's. A warning notice's Remove
-- button names its warning by ID, and hub change logs name their hub.

begin;

-- Warnings

insert into bot.warnings (id, member_id, moderator_id, channel_id, message_id, reason, created_at)
overriding system value
select id, member_id, moderator_id, channel_id, nullif(message_id, ''), reason, created_at
from public.warnings;

-- Settings

insert into bot.immune_roles (role_ids, version)
select role_ids, version from public.warning_immune_roles;

insert into bot.moderator_roles (role_ids, version)
select moderator_role_ids, version from public.guild_settings;

-- Go stores '' for a rank with no role, and NULL for a Discharged role never
-- saved, which means the role ID in code.
insert into bot.rank_roles (ranks, discharged_role_id, version)
select
  (select coalesce(jsonb_object_agg(key, value), '{}') from jsonb_each_text(roles) where value <> ''),
  nullif(coalesce(discharged_role_id, '437749895785480193'), ''),
  version
from public.rank_roles;

insert into bot.ao_roles (role_ids, version)
select role_ids, version from public.ao_roles;

insert into bot.recording_roles (role_ids, version)
select role_ids, version from public.recording_roles;

insert into bot.foxhole_group (group_id, version)
select foxhole_group_id, version from public.forum_groups;

insert into bot.joiners_groups (group_ids, version)
select array(select jsonb_array_elements_text(joiners_group_ids)::integer order by 1), version
from public.forum_groups;

-- Hubs and their open channels

insert into bot.hubs (id, version, channel_id, base_string, permission_source, moderator_role_ids,
  user_limit, bitrate, delete_delay_minutes, enabled, renaming_allowed, locking_allowed)
overriding system value
select id, version, hub_channel_id, base_string, permission_source,
  array(select jsonb_array_elements_text(moderator_role_ids)),
  user_limit, bitrate, delete_delay_minutes, enabled, renaming_allowed, locking_allowed
from public.hubs;

insert into bot.spawned_channels (channel_id, hub_id, number, owner_id, locked_by, lock_notice_id)
select channel_id, hub_id, number, nullif(owner_user_id, ''), locker_user_id, lock_notice_message_id
from public.spawned_channels;

-- The change log of the settings and hubs above. The diffs of the immune roles
-- and the rank roles have other keys in Go. One Go save of the forum groups can
-- change both the Foxhole group and the Joiners groups, each an entry here, so
-- the entries get new IDs in the old order.

insert into bot.change_log (hub_id, forum_user_id, forum_username, at, action, diff)
select hub_id, forum_user_id, forum_username, at,
  case action
    when 'moderators' then 'moderator_roles'
    when 'warning_immune_roles' then 'immune_roles'
    when 'rank_roles' then 'rank_roles'
    when 'ao_roles' then 'ao_roles'
    when 'recording_roles' then 'recording_roles'
    when 'forum_groups' then forum_groups_field
    else action || '_hub'
  end,
  case action
    when 'warning_immune_roles' then jsonb_build_object('immune_roles', diff -> 'warning_immune_roles')
    when 'rank_roles' then (
      select jsonb_object_agg(
        case key when 'discharged_role' then 'discharged' else replace(key, 'rank_role_', '') end, value)
      from jsonb_each(diff)
    )
    when 'forum_groups' then jsonb_build_object(forum_groups_field, diff -> forum_groups_field)
    else diff
  end
from public.change_log
left join lateral jsonb_object_keys(diff) as forum_groups_field on action = 'forum_groups'
where action in ('create', 'register', 'update', 'remove', 'moderators', 'warning_immune_roles', 'rank_roles',
  'ao_roles', 'recording_roles', 'forum_groups')
order by id, forum_groups_field;

-- Foxhole. The Go column approved holds the External approval.

insert into bot.foxhole_records (member_id, note, approved_internal, approved_external,
  display_name, username, updated_at)
select member_id, note, approved_internal, approved, last_display_name, last_username, updated_at
from public.foxhole_records
where note <> '' or approved_internal or approved;

-- An approval logged before approvals named a role was External.
insert into bot.foxhole_log (id, forum_user_id, forum_username, at, action, members, note)
overriding system value
select id, forum_user_id, forum_username, at, action,
  (
    select jsonb_agg(
      jsonb_build_object('id', m -> 'id', 'displayName', m -> 'display_name', 'username', m -> 'username')
      || case action
        when 'note' then '{}'
        else jsonb_build_object('roles', coalesce(nullif(m -> 'roles', 'null'), '["external"]'))
      end
      order by place)
    from jsonb_array_elements(coalesce(diff -> 'members', jsonb_build_array(diff -> 'member')))
      with ordinality as t (m, place)
  ),
  diff -> 'note'
from public.foxhole_change_log
where report is null;

-- An action that a restart or a partial member list cut off has no outcome
-- here. Troopers with no Discord account, and an add's pasted lines that added
-- nobody, go to unmatched.
insert into bot.foxhole_reports (id, kind, roles, unit, forum_user_id, forum_username,
  started_at, ended_at, outcome, stopped_by, members, unmatched)
overriding system value
select id, action,
  case
    when action = 're_add' then '{internal,external}'
    when action = 'roster_add' then '{internal}'
    when diff ->> 'scope' = 'both' then '{external,internal}'
    else array[coalesce(diff ->> 'scope', diff ->> 'role')]
  end,
  diff ->> 'unit', forum_user_id, forum_username, at, (diff ->> 'ended_at')::timestamptz,
  case when diff ->> 'outcome' in ('done', 'stopped') then diff ->> 'outcome' end,
  diff #>> '{stopped_by,username}',
  (
    select coalesce(
      jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object(
          'id', m -> 'id',
          'displayName', coalesce(nullif(m ->> 'display_name', ''), nullif(m ->> 'trooper', ''), m ->> 'id'),
          'username', m -> 'username',
          'role', m -> 'role',
          'trooper', nullif(m ->> 'trooper', ''),
          'result', result,
          'skip', case m ->> 'skip' when 'not-in-server' then 'left' else m ->> 'skip' end,
          'failure', m -> 'failure',
          'approvalCleared', m -> 'approval_cleared'
        ))
        order by list, place),
      '[]')
    from (values
      (1, 'changed', diff -> 'changed'),
      (2, 'skipped', diff -> 'skipped'),
      (3, 'failed', diff -> 'failed'),
      (4, 'pending', diff -> 'not_attempted')
    ) as results (list, result, members)
    cross join jsonb_array_elements(coalesce(nullif(members, 'null'), '[]'))
      with ordinality as t (m, place)
    where m ->> 'id' <> ''
  ),
  (
    select coalesce(jsonb_agg(u order by list, place), '[]')
    from (
      select 1, place, jsonb_build_object('trooper', m -> 'trooper', 'reason', 'no-discord')
      from jsonb_array_elements(coalesce(nullif(diff -> 'skipped', 'null'), '[]'))
        with ordinality as t (m, place)
      where m ->> 'id' = '' and m ->> 'skip' = 'no-discord'
      union all
      select 2, place, jsonb_strip_nulls(jsonb_build_object(
        'line', l -> 'line', 'text', l -> 'text', 'reason', l -> 'reason',
        'sameAs', l -> 'same_as', 'matches', l -> 'matches'))
      from jsonb_array_elements(coalesce(nullif(diff -> 'added_nobody', 'null'), '[]'))
        with ordinality as t (l, place)
    ) as unmatched (list, place, u)
  )
from public.foxhole_change_log
where report is not null;

-- Winged aviators. The TypeScript bot finds who holds a role by itself, but a
-- discharged winged aviator holds none, so only this row keeps their status.

insert into bot.winged_aviators (role_id, member_id)
select role_id, user_id from public.winged_aviators;

-- Metrics. backfilled_at stays null, so the TypeScript bot's backfill reads the
-- messages sent between the two bots. It skips the ones copied here.

insert into bot.metric_state (started_at)
select started_at from public.metric_state;

insert into bot.metric_messages (message_id, user_id, category_id, sent_at, addressed_ids)
select message_id, user_id, category_id, sent_at, addressed_ids
from public.metric_messages;

insert into bot.metric_voice_sessions (user_id, channel_id, category_id, role_ids, started_at, ended_at)
select user_id, channel_id, category_id, role_ids, started_at, ended_at
from public.metric_voice_sessions
where ended_at is not null;

insert into bot.metric_member_events (user_id, kind, at)
select user_id, kind, at from public.metric_member_events;

insert into bot.metric_weeks (week, category_id, messages, voice_seconds, voice_people, active)
select week, category_id, messages, voice_seconds, voice_people, active
from public.metric_weeks;

-- Each sequence goes on from the Go one, so no new row takes an ID that a
-- deleted row had. Last, since a rollback doesn't undo setval.

select setval(pg_get_serial_sequence('bot.warnings', 'id'), last_value, is_called)
from public.warnings_id_seq;
select setval(pg_get_serial_sequence('bot.hubs', 'id'), last_value, is_called)
from public.hubs_id_seq;
select setval(pg_get_serial_sequence('bot.foxhole_log', 'id'), last_value, is_called),
  setval(pg_get_serial_sequence('bot.foxhole_reports', 'id'), last_value, is_called)
from public.foxhole_change_log_id_seq;

commit;
