# 0041: Support Node.js 22.18 and newer 22.x

- Date: 2026-12-22
- Status: accepted

## Context

Reflex asked for Node.js 24, and `rfx doctor` failed anyone on 22. Node 22 is still a supported LTS line, so this turned people away at install. Reflex relies on three newer Node features: `node:sqlite`, `module.registerHooks`, and running TypeScript files directly (ADR 0002).

## Options considered

1. Keep 24 only: simplest, but a hurdle for new users.
2. Support 22 from the first version where all three features work without a flag. Type stripping is the last of them, [on by default since 22.18.0](https://nodejs.org/en/blog/release/v22.18.0).
3. Support older 22.x by passing flags to every Node process: hooks are started by Claude Code with plain `node`, and flags are easy to miss.

## Decision

Option 2: `^22.18.0 || >=24`. Node 23 is left out because it no longer gets updates. Bundles are built for `node22.18`, and CI runs the whole suite on 24 and on exactly 22.18.0. 24 LTS stays the recommended version.

## Consequences

- Code may only use APIs that exist in 22.18. The type definitions are for 24, so CI on 22.18.0 is what catches a mistake.
- `rmSync` retries less on 22: it does not retry a busy folder, or see files written after it listed one. On Windows that made cleanup fail while a process was still ending, so sandboxes and test folders are removed with `removeDir`, which starts over on each try.
- CI runs twice as many jobs.
- Support for 22 can end when the line does.
