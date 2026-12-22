# 0034: A launcher that follows plugin updates

- Date: 2026-12-22
- Status: accepted

## Context

Claude Code installs each plugin version in its own folder (`~/.claude/plugins/cache/reflex/reflex/1.0.0/`). The README told people to put that folder's `bin` on PATH, and git hooks written by `rfx on git:...` named it too. After an update both keep running the old version, and break when the folder is removed. On the owner's machine a terminal `rfx` was still 0.1.0 while the plugin was 1.0.0, and nothing said so.

## Options considered

1. Tell people to edit PATH after each update. Nobody will.
2. Copy the bundle to a fixed folder. It goes stale the same way, only more quietly.
3. A small launcher in a fixed folder that looks up the installed version each time it starts. Chosen.

## Decision

- `rfx doctor --terminal` writes `~/.reflex/bin` (`rfx`, `rfx.cmd`, `rfx.ps1`, `rfx.mjs`, `launcher.json`) and prints the command that adds it to PATH. Reflex does not edit PATH itself.
- The launcher reads `installed_plugins.json` and starts the newest installed version. With `--plugin-dir` it starts that checkout.
- Git hooks call the launcher.
- `rfx doctor` warns when the `rfx` found on PATH is a different version from the plugin.

## Consequences

- Relies on the layout of `installed_plugins.json` (`plugins["reflex@..."][].installPath` and `version`). If it can't be read, the launcher uses the version that wrote it.
- Git hooks made before 1.0.1 still name the old folder. `rfx off` and `rfx on` again rewrites them.
