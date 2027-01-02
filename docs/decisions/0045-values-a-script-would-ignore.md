# 0045: Values a script would ignore, and programs that fail quietly

- Date: 2026-12-31
- Status: accepted

## Context

"Add the translation key cart.promo with the text Add promo code to every language file" was tried in live Claude Code with 1.2.1 on Windows. The replay tests of ADR 0044 had passed, but five things went wrong:

1. Claude used the Edit tool. The text it replaces includes the lines around the new key, so the key was saved as fixed text. Asking for `cart.shipping` added `promo` a second time and reported success. Quotes in the text made the file invalid JSON.
2. `rfx accept` of two such runs stopped with a syntax error: the generated code read a nested JSON value as `?.nav?..settings`.
3. `node -e '...'; git diff --stat` reported success when the program had crashed, because a shell reports only its last command.
4. "Not sure which script you mean" for `cart.shipping`: a dotted name counted as a value only when its last part was as short as a file extension.
5. Claude looked at the files with `cd /c/<the repo>/src/locales && head ...`. Only a `cd` to the repo itself was removed, so the script named the recorded folder and the sandbox refused it.

## Options considered

For the key: find the key inside the replaced lines and make a template of them, or recognize what the edit does. A template still depends on the lines around it, which differ for each section and change with every run.

For values the script has no parameter for: warn after the run, or do not run.

For programs that fail: `set -e` for the whole step, or a check after each program. `set -e` also stops at a `grep` that finds nothing.

## Decision

- **JSON entries** (`core/src/json-entry.ts`): an edit that adds one text under one key is saved as `fs.addJsonEntry(path, key, value)`. It is used only when adding the entry to the recorded file gives exactly the file Claude left. It keeps the file's formatting, makes missing sections, and fails when the key is already there. When the key was not in the request, the edit is saved as before.
- When Claude made up the text itself (a translation for each language), the task is refused with that reason.
- **Values with no parameter** (`unusedValues` in `router/src/match.ts`): the script is not run, and the message names the values. This holds for scripts saved with older versions too. An exact script name still runs it.
- **Programs that fail**: in Bash steps that only change local files, a `node`, `python`, `perl` or `sed` command followed by `;` gets `|| exit 1`. PowerShell steps are not changed.
- Dotted names are values. Wording that every recorded request shares is not (`README.md` in "... to .env.example and to the table in README.md").
- A `cd` at the start of a command to a folder inside the repo is spelled from the repo.

## Consequences

- Both runs of the live test save, alone and together, and add a key to a section they had not seen.
- A script from an older version may now decline a request it used to run with the recorded value.
- `addJsonEntry` adds at the end of a section. When Claude put a key in the middle, the edit is saved as before.
- A value that ends in a backslash loses it on the way through Git Bash to `node -e`. Fixed in 1.2.5 (ADR 0048).
