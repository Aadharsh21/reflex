# 0006: How the capture latency budget is measured

- Date: 2026-11-27
- Status: accepted

## Context

PLAN.md sets capture hook overhead under 50 ms p95, and AGENT.md asks CI to fail on a regression.

## Decision

`pnpm bench:hooks` spawns the real hook bundle 40 times per event and reads the hook's own timing (start of the script to exit). CI fails if that in-process p95 exceeds 50 ms. Wall time, which adds Node's own start-up, is reported alongside. Capture hooks run with `async: true`, so they add nothing to a turn; only `UserPromptSubmit` is synchronous.

## Measured

First CI run (GitHub Actions, Node 24, 40 runs per event, 2026-11-28):

| OS | post-tool-use in-process p95 | wall p95 | user-prompt-submit in-process p95 | wall p95 |
| --- | --- | --- | --- | --- |
| Windows | 5.6 ms | 64.1 ms | 4.5 ms | 58.7 ms |
| macOS | 4.8 ms | 47.2 ms | 4.3 ms | 46.7 ms |
| Linux | 7.1 ms | 46.0 ms | 3.8 ms | 38.5 ms |

## Consequences

Windows wall time is about 15 ms higher because process start-up is slower there. If the synchronous prompt hook ever needs to be faster, the M6 daemon can answer it over localhost.
