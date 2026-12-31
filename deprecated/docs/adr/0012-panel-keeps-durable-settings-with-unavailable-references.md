# ADR 0012: The panel keeps a stored setting whose Discord object is gone

A saved setting that refers to a Discord object stays stored when that object is
deleted or is no longer eligible. The panel shows it as unavailable, with the
reason, and a person removes it. The panel never removes it at a page load, a
save or startup. What the runtime manages itself, such as spawned channel rows,
is outside this rule.

A stored role is not inert. A stored managed role, such as the booster role,
keeps moderator authority while it is stored. Once an operator has seen an
unavailable role and kept it, the store can't tell that choice from an
oversight, so any automatic cleanup would revoke authority the panel promised
only a person removes.

- A save's validator accepts an ineligible ID only if the exact record being
  saved already stores it, read in the same request. An ID that only another
  record stores is refused.
- Never add a cleanup that removes such a reference without a person's save.
- Only a missing rank role or Discharged role reaches on-call. The bot tells a
  discharge by that role, so without it every discharged trooper counts as a
  member again. Any other unavailable reference shows on the panel only.
