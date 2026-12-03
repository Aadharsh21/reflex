# 0022: A built-in script library for everyday chores

- Date: 2026-12-02
- Status: accepted. Tested on fixture repositories on Linux; CI runs the same tests on macOS and Windows. Not yet tried live.

## Context

Reflex only saves tokens after a user has done a task twice (or saved it). A new user starts with nothing, and some chores that burn the most tokens (reading diffs for commit messages, test output, CI logs, large logs and CSVs) are the same in every repository. Aadharsh asked for the best scripts for common work across kinds of work, without cutting corners.

## Which chores

Ranked by three things: how often people hand them to an agent, how many tokens the agent spends on them (diffs, test output, logs, data), and how much of the work is deterministic. Sources: the Anthropic Economic Index (Claude Code use is mostly automation, and usage is concentrated in a small set of tasks), the JetBrains Developer Ecosystem survey (delegation of test writing and routine chores rising), "How Anthropic teams use Claude Code" (debugging and repetitive automation), and the slash commands people publish for Claude Code (commit, create-pr, release, changelog, deps and CI checks).

Picked 16: `check`, `format`, `commit`, `pr`, `sync`, `clean-branches`, `standup`, `changelog`, `release`, `ci-failure`, `rename-symbol`, `env-check`, `log-summary`, `csv-profile`, `dedupe-files`, `organize`. Left for later: dependency upgrades with breakage bisection (slow, network-heavy, needs its own design), image batch work (needs external binaries).

## Decisions

1. **Shipping.** Built-ins live in the plugin (`packages/plugin/library/<name>/script.ts`) with router cards written at build time (committed; CI checks they are current). They are a read-only third scope after project and global: any user script with the same name hides one. `rfx eject <name>` copies one into the user's library; `rfx tweak` ejects first; healing never edits a built-in. `rfx builtins [on|off] [name]` switches them; `REFLEX_NO_BUILTINS=1` turns them off.
2. **Pure kit, effects in scripts.** Algorithms live in `@aadharsh21/reflex/kit` (bundled as `kit.mjs`, aliased like the runtime): no commands, no writes. Scripts do every effect through their run context, so dry runs, journals, resume and the effect policy apply unchanged. The kit has its own version (1.0.0) separate from the runtime API.
3. **Runtime API 1.1.0 (additive).** `fs.stat`, `fs.list`, `fs.move` (refuses to overwrite, crosses drives, counts as unknown outside the workspace), `env.invokedFrom` (paths users type are relative to where they are), and two definition fields: `examples` (prompts for the router) and `requires` (`git`, `file:<path or *.ext>`, `bin:<name>`, `a|b`). A script whose requirements are not met is not offered, and `rfx run` says what is missing.
4. **Models only where judgment is needed.** 14 of 16 never call a model. `commit` and `pr` make one haiku call on a compressed diff, and skip it when the answer is deterministic (whitespace-only changes, dependency bumps, a single-commit branch with a body, a message given).
5. **Routing.** Built-ins get their own index and a stricter match (phrase-only fit against their own names, aliases and examples, run at 0.8 instead of 0.64, never for definition questions, and never over a user script that fits reasonably well). User-script routing is unchanged; an earlier version that pooled the word statistics let a larger library shift user decisions ("deploy the app to production" started running a staging deploy), which is why the indexes are separate. A built-in name typed as a plain word counts as the name only when the rest is parameter values ("release minor", not "format this json").
6. **One-word confirmation.** When routing is unsure but one script leads clearly (fit 0.5 or more, 0.25 ahead, every parameter found, not a question), the prompt hook offers it and `rfx yes` runs it.
7. **Effect policy.** One confirmation covers the rest of a step (a step that moves 100 files outside the workspace asks once, and the question says so). Held previews are unchanged. Effect classification got more precise: `ruff format` writes; Maven, Gradle, dotnet and `bundle exec` follow their lifecycle (publish goals external, the rest local) instead of all being unknown; `git symbolic-ref` with one name and `git cherry` are reads. `make` and `just` stay unknown.

## Algorithms

- Diff summaries for commit and PR messages: every file with counts; lockfiles, generated files and binaries get one line; declarations added, removed or changed across common languages; changed lines shared between files by weighted water-filling with square-root-damped demand, so one huge file cannot crowd out small ones (property-tested: never over budget or over a demand).
- Commit type from paths alone when unambiguous (docs, test, ci, build, style for whitespace-only); scope learned from the repository's own history (each scoped commit votes for its scope on the folders it touched; most paths must agree; sibling packages do not share container votes), then the package folder.
- Conventional Commits parsing with footers and breaking changes; reverted pairs cancelled newest first (a reverted revert brings the change back). Changelogs are merged in the file's own dialect (Keep a Changelog, conventional-changelog or flat bullets) and heading style, skipping entries already written anywhere in the file; `changelog` starts after the later of the last release tag and the last edit of the file.
- Semver per the spec, with the pre-1.0 convention (breaking bumps minor) and prerelease labels that never go backwards (property-tested).
- Version edits change only the characters of the version, through a JSON parser that keeps offsets and table-aware TOML/INI reading: package.json and package-lock.json (both places), pyproject (PEP 621, Poetry, dynamic versions through hatch or setuptools), Cargo.toml and Cargo.lock, uv.lock, csproj, pom.xml (not the parent), Gradle, setup.cfg, VERSION.
- Squash-merge detection for branch cleanup: a commit with the branch's final tree on its fork point, checked with `git cherry` against the base. Unmerged work is never deleted; every deletion prints a restore command.
- Failure extraction for tsc, ESLint, Biome, Ruff, mypy, pyright, pytest, Vitest, Jest, go test, cargo, Maven, Gradle, dotnet and GitHub Actions annotations, with a generic fallback; grouped, capped and written to `.reflex/out/<name>.md` so a follow-up question to Claude reads 2 KB instead of re-running everything.
- Renames by subword with case preservation (`fooBar`, `FooBar`, `foo_bar`, `FOO_BAR`, `foo-bar`), plurals, the file language's style for lone names, and file names changed the same way as the imports that point at them; refuses to merge into an existing name (property-tested round trips).
- Log summaries with Drain (fixed-depth parse tree, masked variables, one pass, memory bounded by templates), JSON log lines, stack traces attached to their entry, gzip input.
- CSV profiles in one streaming pass: RFC 4180 parser (chunk-boundary safe, property-tested), delimiter and header detection, type inference at 95% coverage, Welford statistics, seeded reservoir quantiles, HyperLogLog distinct counts and Space-Saving top values once columns grow past exact limits (property-tested error bounds), duplicate rows.
- Duplicate files: size, then a partial hash, then a full hash; hard links are not duplicates; the copy kept is the one not named like a copy; extras are moved aside with a manifest, never deleted.

## Measurements

- Router, built-ins alone, 58 labeled requests and 25 everyday prompts that must not run: 46 run (79%), 8 more offered for a one-word yes, 0 wrong runs.
- Held-out set written after tuning (25 requests, 10 negatives): 5 run, 12 offered for a yes, 0 wrong runs, 0 wrong offers. The strict match trades reach for precision on phrasing it has not seen; the one-word offer recovers most of it.
- Next to the earlier 15-script user library, every earlier labeled prompt routes as before (0 wrong), apart from two that had no script then and now correctly run `check` and `rename-symbol`.
- Hook latency with 100 user scripts plus the 16 built-ins: in-process p95 about 32 ms (budget 150).

## Consequences

- New users get useful `rfx` commands on day one, and the nudge can point Claude at them.
- Token savings per chore still need measuring against fresh Claude runs (M10 eval); the plan now does M10 before the dashboard (M9) so the dashboard shows measured numbers.
- Built-ins are code Reflex owns: bugs are fixed in releases, not by healing. Users who want changes eject.
