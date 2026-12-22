# 0037: File names every run used are constants

- Date: 2026-12-22
- Status: accepted

## Context

The sixth live eval (Windows, 1.0.1) compiled 10 of 11 mechanical tasks. `rename-function` was the one that failed. Claude searched for the function in both runs, then changed `api.js`, `cli.js` and `users.js` with `cd src && sed -i` in one run and a PowerShell `foreach` in the other.

The runs took different steps, so Reflex built a draft from each run alone. A path that exists in the repository is a constant, but `api.js` after `cd src` is not a path from the root, and in `'src\\api.js'` only the part after the backslash is looked up. Both drafts took such names for values and learned to read them from the search result, by the text around them. That text depends on the function searched for, so the verifier rejected both drafts.

## Options

1. Resolve names against `cd` folders and backslash paths before asking whether they exist. It needs the shell's folder at every step, and the files as they were when recorded.
2. Put the parameter in the search pattern. The search then finds the right function, but the place of each file name in the result still changes with it.
3. Keep a file name that every run wrote as text.
4. Read the whole list of files from the search result. This is the only option that also covers files added later, but it means rewriting argument lists and array literals in two shells.

## Decision

Option 3, in `ownWords()`. If every run wrote the same file name while the typed values changed, the name does not depend on them. Names with digits are left out, because the number may move on (`0002_add_email.sql`).

## Consequences

- A script like this changes the files the recorded runs named. A file added later that also uses the function is not renamed. This was already so for names that exist from the repository root.
- Option 4 is still open.
- The recordings are the fixture set `live-eval-6`, replayed offline with the others.
