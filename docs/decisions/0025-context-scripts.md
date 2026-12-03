# 0025: Context scripts, and a project snapshot at session start

- Date: 2026-12-03
- Status: accepted. Tested on fixture repositories and on this repo (Linux); CI runs the same tests on macOS and Windows. Not yet tried live in Claude Code.

## Context

A large share of a fresh Claude Code session goes to finding things out again: which language and package manager, how to run the tests, where the code lives, what changed since last time, which tests matter for an edit. Every answer comes from reading files and running commands, so it is deterministic and can be a script. Aadharsh chose this over storing personal data ("first one").

## Options considered

1. A long `CLAUDE.md` written once. Goes stale, costs tokens on every turn, and the user has to keep it current.
2. Scripts that compute the facts on demand, and a short snapshot handed to Claude at session start. Chosen.
3. A full code index (embeddings, LSP). Heavier, needs native parts or a model, and is not what saves the most tokens at session start.

## Decisions

1. **Four built-ins** (20 in total now):
   - `context`: tools and versions, ecosystems, package manager, entry points, workspaces, the exact test/lint/type/format/build/install commands, languages by lines, layout, CI workflows, env var names from the example file (never values), agent instruction files, git remotes and latest tag. Writes `.reflex/out/context.md` and a short summary (under 1,500 characters) in `context.json` with the HEAD commit.
   - `repo-map`: an Aider-style map. Definitions and references by per-language patterns (JS/TS, Python, Go, Rust, Java/Kotlin/C#/Scala, Ruby, PHP); a file graph where an edge means "uses a name defined there"; weighted PageRank, restarted toward recently changed files and an optional `--focus` folder; rendered to a character budget (default 8,000, about 2,000 tokens).
   - `catch-up`: commits on the default branch since the last catch-up (or a tag, commit or time), grouped by area and by person; merged pull requests (GitHub merge and squash commits, GitLab merge requests); breaking changes, features and fixes from Conventional Commits; new tags; dependency changes between the two commits for package.json, requirements, pyproject, Cargo and go.mod; files added and deleted; how far the local branch is behind. Remembers where it stopped.
   - `affected-tests`: changed files (uncommitted, this branch's commits, or against `--base`), a reverse import closure (relative imports, tsconfig paths, workspace packages, Python packages, Go packages), tests that name a changed fixture, every test below a changed config or lockfile; runs them with vitest, jest, mocha, `node --test`, pytest (uv or poetry when used) or `go test`, or lists them with `--mode list`. Also lists changed source files no test reaches.
2. **Snapshot at session start.** A second, synchronous SessionStart hook (`session-context`, 5 s timeout) returns `additionalContext` only when `context.json` exists, so nothing is injected until the user has run `context` once in that repo. It skips resumed sessions (they already have it) and honors `REFLEX_CONTEXT=off`. It reads HEAD from `.git` files (loose refs, packed-refs, detached HEAD, linked worktrees), never spawning git, so it costs about 3 ms. The text is facts, not instructions, plus the live branch, clipped at 3,000 characters (the hook limit is 10,000). Branch and dirty state are left out of the saved summary because they go stale within minutes.
3. **Background refresh.** When HEAD moved or the snapshot is a day old, the hook starts `rfx run context` (and `repo-map` when a map exists) detached, at most once per 5 minutes per repo, and tells Claude a fresh one is being written.
4. **Ranking choices that mattered on real code.** Only exported names link files (other files cannot use the rest), except Go's unexported names within one package folder. Method names count only when at least 5 characters long and defined once (otherwise `add` linked to every `Set.add`). Test files count a quarter as users and are not shown as "used in N files". On this repo the top files went from noise (`csv.ts`, through generic names) to the runtime, store, effects and journal modules.
5. **Effect classification.** `node --test` is now `local-write` like every other test runner (vitest, pytest, go test); `node <script>` stays unknown.
6. **Kit 1.1.0.** The algorithms are pure functions in the kit (`lang`, `repomap`, `imports`, `deps`), with 30+ tests including a PageRank property test.

## Consequences

- A new session in a repo with a snapshot starts with the stack, commands and layout in about 300 tokens instead of a round of exploration. To be measured by the eval harness before any number is published.
- `catch-up` and `affected-tests` read git and files only; `catch-up` fetches. Neither calls a model.
- Routing: 70 labeled requests for the built-ins, 80% run and 9 offered for a yes, 0 wrong; held-out 31, 8 run and 12 offered, 0 wrong. One held-out question ("what context does this hook run in") is offered `context` for a yes rather than nothing.
- Later ideas, not built: `api-routes` (route table from Express/FastAPI/Next/Go handlers), `db-schema` (tables from migrations and ORM models), `find-symbol`, `hotspots` (churn times complexity), `todo-report`, `deps-audit`.

## Field test (2026-12-03)

Ran the four scripts on express (CommonJS), flask (Python, uv), cobra (Go), ripgrep (Rust workspace) and vite (pnpm monorepo, 3,000 files). Found and fixed, each with a test:

- `repo-map` listed nothing for express: CommonJS exports (`exports.x =`, `module.exports`, `res.send = function`) are now definitions. Examples, demos, playgrounds, fixtures and benchmarks count like tests (vite's playground had filled the top of its map).
- `affected-tests` missed most express tests: `require('..')` (the repository root) now resolves to `index.js`. Helpers, `conftest.py` and test apps are no longer counted as tests; pytest `testpaths` is honored; a runner that excludes a file by its own config is reported as skipped, not failed.
- `catch-up` took 19 s on vite: manifests are now read through one `git cat-file --batch` (0.5 s). Squash-merged pull requests are no longer listed twice, plain-message repos list their commits, and one dependency bump across 16 manifests is one line.
- `context`: version probes run in parallel (vite 3.2 s to 0.75 s); root-level code is named in the layout (cobra keeps its code at the root); headings like "Overview" are not used as the project name; Go projects are named from go.mod; languages under 1% are left out of the summary; long package lists are grouped (`playground/* (79)`).
- Session hook on flask after a new commit: 76 ms wall time including Node start; the background refresh rewrote the snapshot for the new commit within 4 s.

Not run: the repositories' own test suites through `affected-tests` (running third-party code was not allowed in this environment). Running is covered by fixture tests with `node --test`.
