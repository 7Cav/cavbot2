# ADR 0011: Command usage comes from log lines, not a /metrics endpoint

Usage goes to the Grafana stack. Failures go to Sentry. Neither carries the
other's signal.

The bot writes one logfmt line for each slash command it runs:
`msg="command_invoked"` with `command`, `latency_ms`, `discord_id` and
`username`. A wrapper at the command registry adds it, so every command gets it.
Alloy on the host already ships the container's stdout to Loki and derives
`cavbot2_command_invocations_total{command}` and
`cavbot2_command_latency_seconds{command}` from that line. The bot has no
Prometheus client and no inbound HTTP for metrics. Caller identity stays in the
log line, never in a Prometheus label.

- The line is a contract with the monitoring repo. A change to its marker or
  keys breaks the metrics with no error. A test pins it, and
  `docs/command-telemetry.md` holds the Alloy block, so both change together.
- Alloy adds `loki_process_custom_` to every derived metric name, and the prefix
  can't be turned off. Queries must use the prefixed name. A native `/metrics`
  endpoint later would expose different series names.
- Only slash commands count. A button press continues a command that already
  counted.
- The counter has no status label. Sentry owns failures.
