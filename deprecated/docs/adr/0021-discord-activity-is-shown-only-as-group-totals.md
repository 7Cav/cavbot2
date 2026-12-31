# ADR 0021: Discord activity is shown only as group totals

The bot records who sent a message, who was in voice, and who joined or left, in
its own Postgres. A row holds user, message, channel category and role IDs with
times, never message text, so the bot needs no Message Content intent.

Pages show activity only as totals: per section, per join cohort, and for the
whole server. They never show activity per member, because activity must not
feed requirements or promotions. Panel admins see the Metrics page. Panel admins
and the Joiners group see the Joiners page.

The Joiners page names each week's joiners by AO role, with join times, so AO
leaders can welcome them. A name and a join time are already on a member's
Discord profile. Its pipeline shows activity as cohort totals only.

These counts don't go to Grafana (ADR 0011). Distinct people per category, role
and cohort need member identities, which Loki labels can't carry.

- Raw rows last 180 days, enough for 12 weeks of trends, 30-day retention and
  the 60-day lookback for "returned". Weekly totals per section last forever.
- A per-member activity column or view needs a new decision.
