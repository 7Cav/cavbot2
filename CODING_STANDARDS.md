# Coding standards

Judgement rules for the Standards review. Each heading names the code its
rules govern. You are done with this file when you have checked every hunk
against the rules under each heading it touches. Look up a term in
`GLOSSARY.md` when its meaning decides a finding.

## Previews, Confirms and saves

**A no-op says so and stops.** A preview that would change nobody says why
where its Confirm would be. A save that would change nothing ends with the
store and the change log as they were. The server refuses it too, since a
form kept from an earlier load still posts. Reference: the
`nobody-to-change` hint in `web/src/foxholeActions.tsx`, and the
`nobody-to-change` refusal that `start` in `src/foxhole/runtime.ts` returns
before it writes a report.

**A Confirm acts on what its preview showed.** The gap between a preview
and its Confirm is a TOCTOU window. The member list can move in it, as when
a username changes hands. A Confirm acts only on members its preview
listed, or refuses and shows the preview again. A Confirm's other effects,
such as clearing an approval, reach only what its preview named. So a
Confirm posts the member IDs its preview listed, never the text the preview
matched, and a purge never reaches a member who took the role after its
preview. Reference: `plan` in `src/foxhole/core.ts` keeps only the IDs the
Confirm posted, or for a purge and a re-add the member and role pairs, and a
removal clears only the approvals it posted.

## What a save answers

**A save's JSON answer carries its result.** The client shows what the save
did from that answer, not from the next load of the page, and a reload drops
it. Reference: `skipped` in the approvals answer and `offPage` in the note
answer, both in `src/panel/foxhole.ts`.

## ADRs

**The ADR wins.** Each file name in `docs/adr/` states its decision. Open
the ADRs whose decision a hunk touches. A conflict's finding asks for the
change to fit the ADR. Report an edit to a file in `docs/adr/` as needing
the maintainer's sign-off.

## SQL queries

**Every value is a parameter.** Drizzle's `sql` template makes each value in
`${}` one. Review checks for what skips that: a value built into a string given
to `execute`, `sql.raw` or the driver's `unsafe`.
