# 0006: How the capture latency budget is measured

- Date: 2026-11-27
- Status: accepted

## Context

PLAN.md sets capture hook overhead under 50 ms p95, and AGENT.md asks CI to fail on a regression.

## Decision

`pnpm bench:hooks` spawns the real hook bundle 40 times per event and reads the hook's own timing (start of the script to exit). CI fails if that in-process p95 exceeds 50 ms. Wall time, which adds Node's own start-up, is reported alongside. Capture hooks run with `async: true`, so they add nothing to a turn; only `UserPromptSubmit` is synchronous.

## Measured (Linux, Node 24.22.3, this build machine)

| Event | in-process p95 | wall p95 |
| --- | --- | --- |
| post-tool-use | 8.1 ms | 43.5 ms |
| user-prompt-submit | 7.7 ms | 48.6 ms |

## Consequences

Windows wall time will be higher because process start-up is slower there; the CI log on `windows-latest` gives the real number. If the synchronous prompt hook ever needs to be faster, the M6 daemon can answer it over localhost.
