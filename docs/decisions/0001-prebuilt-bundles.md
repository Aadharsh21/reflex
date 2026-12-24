# 0001: Ship prebuilt, self-contained bundles in the plugin

- Date: 2026-11-27
- Status: accepted
- Claude Code version tested: 2.1.332

## Context

Installing a plugin from a marketplace copies its folder. Nothing runs `npm install`, so the hook, the `rfx` CLI and the runtime that scripts import must run with no `node_modules` (PLAN.md section 3: no native compilation, Windows installs must not break).

## Options considered

1. Build every package with tsc/tsdown and publish to a registry: not allowed (private, no npm publish) and still needs an install step.
2. A postinstall or first-run download: fragile on Windows, needs network.
3. Bundle three files with esbuild and commit them under `packages/plugin/dist/`.

## Decision

Option 3. `scripts/build.mjs` writes `hook.mjs` (about 11 KB, imports only `node:` built-ins), `runtime.mjs` (the SDK plus zod) and `rfx.mjs` (the CLI, which takes zod from `runtime.mjs` so it is bundled once). Workspace packages export their TypeScript sources directly, so there is no per-package build; `pnpm build` is typecheck plus bundle. CI rebuilds on Linux and fails if the committed bundles differ.

## Consequences

- Install is a folder copy on every OS.
- Every source change needs `pnpm bundle` before committing; CI catches a forgotten one.
- Bundles grow git history a little (about 1.2 MB total, not minified since ADR 0042). If that becomes a problem, move them to release assets and point the marketplace at a release branch.
