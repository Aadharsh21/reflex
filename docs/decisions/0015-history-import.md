# 0015: Import past Claude Code sessions to find repeats

- Date: 2026-11-28
- Status: accepted

## Context

Aadharsh asked that Reflex go through previous sessions to find recurring tasks and make scripts for them. Hooks only see sessions after the plugin is installed, so on day one there is nothing to cluster. Claude Code keeps session transcripts at `~/.claude/projects/<project>/<session>.jsonl` (30 days by default). Their format is internal and changes between versions (RESEARCH.md), which is why PLAN.md only allowed them as an optional, versioned adapter.

## Options considered

1. Mine transcripts directly into episodes, a second capture path: two code paths for redaction and ignore rules, and they would drift.
2. Convert each transcript into the payloads the hooks would have sent and push them through the same `capture()` function, then let the normal ingest, clustering and suggestion steps run.
3. Ask Claude to summarize past sessions into tasks: costs tokens for every session and sends history through a model for no gain over 2.

## Decision

Option 2, as `rfx import` (and `/reflex:import`).
- `capture/src/transcript.ts` reads only long-standing fields (`type`, `message.content` blocks `text`, `tool_use`, `tool_result`, plus `toolUseResult`, `cwd`, `sessionId`, `timestamp`, `isSidechain`, `isMeta`) and skips anything else. Duplicate streamed `tool_use` blocks, subagent (sidechain) lines, slash-command plumbing and compaction summaries are skipped. Tested against Claude Code 2.1.332 line shapes.
- Redaction, `.reflexignore`, pause and size limits apply exactly as for live capture, because it is the same function. Nothing leaves the machine and no model is called.
- The start commit of each past task is `git rev-list -1 --before=<prompt time> HEAD`, so the verifier rebuilds the repository as it was (approximately: uncommitted work at the time makes verification inconclusive, which ADR 0009 already reports honestly).
- Each session is read once: a session already in the journal (captured live or imported) is skipped. Sessions written to in the last 10 minutes are skipped as still open (`--active` to include them).
- Defaults: last 30 days, every project (`--here` for this repository only).

## Consequences

- Fresh installs get suggestions from the first command, without waiting for repeats.
- If a future Claude Code version renames these fields, import reads fewer events and says so through its counts; live capture through hooks is unaffected.
- A session imported while still growing would miss its later turns; the idle rule makes that unlikely, and live capture covers it once the plugin is installed.
