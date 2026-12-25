# 0042: Make the plugin folder pass the plugin directory's checks

- Date: 2026-12-24
- Status: accepted

## Context

Anthropic's plugin directory checks only the plugin folder ([checklist](https://claude.com/docs/plugins/pre-submission-checklist), read 2026-12-24; `claude plugin validate` from Claude Code 2.1.358). For `packages/plugin` that meant:

- No README in the folder: blocks a submission.
- No icon: a warning, but the icon is taken only the first time the plugin is saved or submitted.
- Three files over 256 KiB, and minified code: held for a reviewer, because the scan cannot read them.
- Hooks that run a `.mjs` file: always held for a reviewer. Reflex cannot avoid this one.
- A top-level `bin/`: claude.ai and Cowork refuse to install the plugin. Claude Code installs it.

## Options considered

For the large files:

1. Keep one minified file per bundle and explain it to the reviewer. The scan still cannot read what a recorder plugin does.
2. Minify harder. `runtime.mjs` stays close to the limit, and nobody can read it.
3. Stop minifying, and let esbuild split each bundle over a few files.

## Decision

Option 3. `scripts/build.mjs` splits the CLI and the runtime at named modules, gives the shared files fixed names so a rebuild changes them in place, and fails if a file passes the limit. zod's error messages come in English only; the other languages were half of its size. The dashboard page keeps React in a file of its own and stays minified, because React alone is over the limit when readable.

The folder gets its own README, which says what the plugin runs, stores and sends, and a 1024 px icon. `scripts/validate-plugin.mjs` checks all of this in CI.

`bin/` is gone (Aadharsh's decision, 2026-12-24; the alternatives were keeping it, or shipping a second copy without it for the directory). In its place:

- Skills run `node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs"`.
- The nudge names the launcher in `~/.reflex/bin` (ADR 0034), whose path survives updates, or plain `rfx` when that folder is on PATH.
- Any `rfx` command run from an installed plugin writes the launcher if it is missing, or updates it when the plugin's folder has changed. A plugin synced from claude.ai has no entry in `installed_plugins.json`, so this is how its launcher follows updates.

## Consequences

- `z.locales` in scripts has only `en`. No built-in or compiled script uses the others.
- Start-up and hook times did not change measurably.
- Claude's shell no longer finds plain `rfx` until `rfx doctor --terminal` has been set up. Prompts that start with `rfx` and the slash commands work as before.
- The PowerShell permission rules in the skills name the plugin's path too, but the docs only promise that substitution for Bash rules. If it does not happen, Claude Code asks before running the command.
- A first submission still waits for a reviewer, because of the hooks.
