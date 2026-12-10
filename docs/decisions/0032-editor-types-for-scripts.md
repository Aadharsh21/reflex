# 0032: Editor types for scripts

- Date: 2026-12-10
- Status: accepted

## Context

Scripts import `@aadharsh21/reflex/runtime` (and sometimes `@aadharsh21/reflex/kit`). At run time a resolve hook points those imports at the bundles shipped in the plugin (ADR 0002), so nothing is installed in the user's repository. Editors do not see that hook: every script showed "Cannot find module" and no types, which made the readable-script promise weaker than it should be for v1.0.0. The runtime also re-exports `z` from zod, so the types need zod's declarations too.

## Options considered

1. Publish `@aadharsh21/reflex` to npm and have users install it. Rejected: publishing needs Aadharsh's go-ahead (AGENT.md), and an install step per repository is friction the plugin was built to avoid.
2. One bundled `.d.ts` per entry with a bundler (dts-bundle-generator, API Extractor). Tried dts-bundle-generator: it cannot compile the workspace's `.ts`-extension imports through the workspace symlinks without workarounds, and inlining zod's namespace export is fragile. Rejected.
3. Ambient `declare module` blocks in one file. Still needs zod's types and clashes with a zod the repository may already have. Rejected.
4. Ship the declarations `tsc` emits, plus zod's own declarations, and map the imports with `paths` in a tsconfig next to the scripts. Chosen.

## Decision

- `scripts/build-types.mjs` (part of `pnpm build`) emits declarations for runtime and kit, rewrites `./x.ts` imports to `./x.js`, replaces the one type taken from `@reflex/core` (`EffectClass`) with a local file, copies zod's root and v4 declarations with its MIT licence, and writes a content `STAMP`. The output is committed in `packages/plugin/types` (about 300 KB) and checked by `check:bundle` like the bundles.
- When `rfx` writes a script (`new`, `save`, `accept`, `eject`, `chain`), it copies the types to `<library>/types` (refreshed when the stamp changes, with a `.gitignore` so they stay out of git) and writes `<library>/tsconfig.json` if there is none. For a repository the library folder is `.reflex/`; for the global library it is `~/.reflex/library/`.
- The tsconfig leaves `types` unset, so a repository's own `@types/node` is used for `node:` imports, and sets `skipLibCheck`.
- A user's edited tsconfig is never overwritten. Copying never throws: a script runs without its editor types.

## Consequences

- Compiled, scaffolded, chained and built-in scripts type-check with `tsc` against the shipped types (`packages/cli/test/editor-types.test.ts`), and a wrong property is reported.
- Scripts that import `node:` modules need `@types/node` in the repository (or globally) for full editor types. Compiled scripts do not import them.
- Libraries made before 1.0.0 get types the next time `rfx` writes a script there.
- Not yet checked in VS Code on Windows (path mapping with backslash paths should be fine, since the tsconfig uses relative POSIX paths).
