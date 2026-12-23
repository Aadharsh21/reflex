# Reflex

Reflex turns work Claude Code has already done into verified scripts that replay for (almost) zero tokens, and only calls the model at small, budgeted "AI holes" where real judgment is needed.

Owner and author: **Aadharsh Arunn** (GitHub: Aadharsh21). Public repository, licensed FSL-1.1-ALv2.

## Rules (always loaded)

@docs/plan/AGENT.md

## Plan files (read at the start, then open the sections you need per milestone)

Only AGENT.md is imported above, so the other plan files do not cost context on every turn. This is a token-saving project; practice it.

- `docs/plan/PLAN.md` : vision, goals, milestones, definition of done
- `docs/plan/ARCHITECTURE.md` : system design, data model, pipelines
- `docs/plan/FEATURES.md` : every feature with acceptance criteria
- `docs/plan/RESEARCH.md` : the methods this design is based on, with sources
- `docs/plan/STATUS.md` : current progress (you create and maintain it)

## Quick facts

- Brand: Reflex. CLI command: `rfx`. npm package: `@aadharsh21/reflex`. Claude Code plugin name: `reflex`.
- Language: TypeScript (strict), Node.js 22.18 or newer (24 LTS recommended, ADR 0041), pnpm workspaces.
- AI holes call Claude through `claude -p` on the owner's Claude subscription (no API key required).
- Must work on Windows (owner's main machine), macOS and Linux.
- Deliverables: CLI, Claude Code plugin, runtime SDK, local dashboard, public landing page.

## Working memory

- Log every non-trivial decision in `docs/decisions/` (one short ADR per decision).
- Keep `docs/plan/STATUS.md` current: milestone, what is done, what is next, open questions for Aadharsh.
