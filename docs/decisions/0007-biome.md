# 0007: Biome for lint and format

- Date: 2026-11-27
- Status: accepted

## Context

ARCHITECTURE.md leaves Biome versus ESLint plus Prettier open.

## Decision

Biome 2: one fast tool, one config, no plugin tree, same results on every OS. Markdown is excluded so the plan documents stay exactly as written.

## Consequences

Fewer niche rules than typescript-eslint's type-aware set; `tsc` strict mode covers most of that gap.
