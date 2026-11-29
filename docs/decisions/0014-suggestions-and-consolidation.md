# 0014: Suggestions hand-off and consolidation

- Date: 2026-11-28
- Status: accepted

## Context

F5.5 asks that a repeat is offered once, accepted with one command and dismissible for good. F5.4 asks that a near-duplicate of an existing script becomes a merge proposal, not a second script. Clustering and verifying take seconds, far over the hook budget (ADR 0006), and the hook bundle must stay free of SQLite and the compiler.

## Options considered

1. Compute suggestions inside the Stop hook: breaks the latency budget.
2. A daemon: more moving parts on Windows than this needs today.
3. The Stop hook starts `rfx suggest --refresh --quiet` detached (at most once a minute) and a second, synchronous Stop hook reads a small `suggestions.json` file and prints one `systemMessage`.

## Decision

Option 3.
- Suggestions live in SQLite (`suggestions` table, migration 2) with status `new`, `shown`, `accepted` or `dismissed`, and are mirrored to `~/.reflex/suggestions.json` for the hook.
- The hook appends shown ids to `suggestions-shown.log` (append only, no lock), so a suggestion is shown once; the next refresh folds the log into SQLite.
- `rfx accept <id>` saves the verified script (`--name`, `--global`); `rfx dismiss <id>` marks it dismissed so the same cluster is never offered again. Episodes already covered by a script are skipped.
- Consolidation: before saving, Reflex checks whether an existing script already covers the new episodes' structure. If so, `rfx save` and `rfx accept` stop with "This task looks like the existing script <name>" and exit 3. `--merge <script>` recompiles the old script's recorded episodes together with the new ones, verifies all of them, and keeps the old version in `versions/vN.ts`. `--new` saves a separate script anyway.
- `REFLEX_NO_BACKGROUND=1` turns the background refresh off (used in tests).

## Consequences

- The suggestion shows at the end of the turn after the repeat, not the same one, because the refresh runs in the background.
- A merge never silently drops a case: the merged script must verify against every old and new episode, or nothing changes.
