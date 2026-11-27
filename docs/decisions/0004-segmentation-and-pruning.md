# 0004: Lexical segmentation and data-flow pruning for M2

- Date: 2026-11-27
- Status: accepted

## Context

ARCHITECTURE.md section 7.1 splits sessions into episodes using prompts, Stop events and embedding distance. Embeddings arrive with the router (M6, ADR pending), and loading a model at ingest time would be slow.

## Decision

- A new prompt continues the current episode when it opens with a refinement cue ("also", "that still fails", "try again"), has a pronoun object ("change it", "group them"), says "again" or "the same", starts with "now/then/next" and shares a word with the task, or restates or extends the first prompt (Jaccard overlap 0.85 or more, or a superset of its words). A restatement with a different object ("scaffold a Card ..." after "scaffold a Button ...") deliberately starts a new episode, because that is the repeat M5 must detect.
- Pruning: an action is kept if it changes state, or if a distinctive token from its output (path, version, id, identifier) or its path flows into a later kept action or into Claude's final message. Failed calls followed by a successful call with the same target are `retried`; other failures are `failed`. Both are hints for healing, never replayed.

## Results (from the test suites, not tuned after the fact)

- Segmentation: 39 of 41 labeled prompt boundaries correct (95.1%) across 20 sessions. Misses: a one-word answer ("patch") after a turn that had tool calls, and "make the toggle animate". One label was changed while writing the rules: "change it to 30 minutes" after "find where the session timeout is configured" was first labeled a new task; on reflection it continues the same task.
- Pruning: 11 of 11 removed actions were exploration (100% precision), 0 useful steps removed, across 10 labeled episodes. One exploration step was kept (an `ls` whose output mentioned `package.json`); keeping extra steps costs recall, not correctness.

## Consequences

Swap in embedding distance for the overlap score once M6 has vectors, and re-run the same labeled set.
