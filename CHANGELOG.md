# Changelog

## 0.1.0 (unreleased)

- Claude Code plugin that records sessions locally with secrets redacted (`.reflexignore` and `rfx pause` to opt out).
- `rfx sessions`, `rfx show`, `rfx forget`, `rfx doctor`.
- Sessions split into episodes of normalized actions, each with an effect class; exploration steps marked.
- Runtime SDK for scripts (`defineReflex`, `sh`, `fs`, `http`, `step`) with dry runs, an effect policy that asks before anything external, and resumable runs.
- `rfx new`, `rfx run`, `rfx list`, `rfx edit`, `rfx rm`, `rfx runs`, `rfx resume <run-id>`.
