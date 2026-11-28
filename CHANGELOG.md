# Changelog

## 0.1.0 (unreleased)

- Claude Code plugin that records sessions locally with secrets redacted (`.reflexignore` and `rfx pause` to opt out).
- `rfx sessions`, `rfx show`, `rfx forget`, `rfx doctor`.
- Sessions split into episodes of normalized actions, each with an effect class; exploration steps marked.
- Runtime SDK for scripts (`defineReflex`, `sh`, `fs`, `http`, `step`) with dry runs, an effect policy that asks before anything external, and resumable runs.
- `rfx save` and `/reflex:save`: compile the task you just did into a script, verified in a sandbox before it is saved. Parameters come from what you typed; prose written from earlier output becomes an AI hole.
- Windows: tasks Claude ran through its PowerShell tool can be saved and replayed (scripts use `ps` steps).
- `rfx new`, `rfx run`, `rfx list`, `rfx edit`, `rfx rm`, `rfx runs`, `rfx resume <run-id>`.
