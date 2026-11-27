# 0002: Run script.ts files with Node's type stripping and a resolve hook

- Date: 2026-11-27
- Status: accepted

## Context

Scripts live in the user's repo (`.reflex/scripts/<name>/script.ts`) or in `~/.reflex/library/global/`, and import `@aadharsh21/reflex/runtime`. That package is not installed there, and the plugin has no node_modules (ADR 0001).

## Options considered

1. Bundle each script with esbuild at run time: esbuild ships a native binary per platform, so it cannot live inside the plugin.
2. Compile scripts to `.mjs` when saved: two files to keep in sync, harder to read in a diff.
3. Let Node 24 strip the types itself and register a synchronous `module.registerHooks` resolve hook that maps `@aadharsh21/reflex/runtime` to the plugin's `runtime.mjs`.

## Decision

Option 3. `rfx new` also writes `.reflex/package.json` with `"type": "module"` so `.ts` files are ESM regardless of the repo's own package.json.

## Consequences

- Zero install, zero compile step, scripts stay plain readable TypeScript.
- Scripts must use erasable syntax only (no enums, namespaces or parameter properties). The template and, from M4, the generator follow that; the repo enables `erasableSyntaxOnly` so its own code does too.
- `defineReflex` marks definitions with `Symbol.for(...)`, so a definition created by the `runtime.mjs` copy is recognized by the CLI's copy.
- Editor type-checking of user scripts needs a declaration file for the runtime; planned with the generator in M4.
