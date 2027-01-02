# 0047: Values in small programs

- Date: 2026-12-31
- Status: accepted, replaces the part of ADR 0044 on how values go into code

## Context

ADR 0044 said that a value cannot become code, because `inCode()` escapes its quotes. That only holds between quotes. A live run saved `j.<key> = "<text>"`, where the key stands in the code itself: a key with a `;` in it ended the statement, and what followed ran. The same was true between backquotes (`${...}`) and in Python f-strings (`{...}`). The effect check still stopped plain network calls and other programs, but local files could be changed. 1.2.1 and 1.2.2 have this. An ordinary key such as `cart.free-shipping` failed as a syntax error.

While testing this, the `sed` rule turned out to miss GNU sed's `e` command (`1e id`), which runs a program. Values in `sed` and `awk` commands had the same problem in every version: a text with a `/` broke the command, and a crafted one could write a file or run a program (tried on 1.2.2).

## Options considered

- Refuse every value that is not a letter, a digit or a dot. Texts such as `Don't` would stop working.
- Hand values over beside the program (`node -e '...' "$key"`). The program would have to be rewritten.
- Find out what each value is in the recorded code, and write the new one the same way.

## Decision

- `codePlaces` (`core/src/inline-code.ts`) says what a recorded value is in the code, with the reader that already decides the effect class: text in one of the kinds of quotes, a comment, a key after a dot, a key in an object, a name, a number.
- The script has one small function for each place it uses (`IN_CODE` in `compiler/src/synth.ts`). Between quotes, the signs that mean something there are escaped. A key is written as `.promo` or `["free-shipping"]`, so any text can be a key.
- Where only a name or a number fits, anything else stops the run with a message, and no repair is tried.
- Where a value could not be written safely, it stays as recorded and is no parameter.
- PowerShell commands with `node -e` go through the same functions. Before, their values were not escaped for the program.
- `sed` scripts are read in full (`core/src/sed.ts`). One that runs a program, comes from a file or cannot be read is `unknown`, so it asks first.
- The same reading says where a value stands in a `sed` script: in a pattern, in new text, in added lines, in a file name or as a line number. It is escaped for that place, with the sign that ends it. After a backslash, in `y` and in labels it stays as recorded.
- When a `sed` command changes JSON files, a value the user typed that stands between double quotes is escaped for JSON first, then for `sed` (added in 1.2.4). `\1` counts as the text its group matches, so `s/("title": ")[^"]*/\1New/` is seen as quoted.
- `awk` programs are not read in detail. A value there may only have letters, digits and signs that cannot end a text or write a file; anything else stops the run.
- When a difference between runs has no safe place, the runs are also tried one by one, as they already were when Claude had to judge a value.
- A folder parameter (`src/locales`) no longer takes a dotted key (`cart.shipping`) from the request.

## Consequences

- Scripts keep the functions they were saved with. One with a small program from 1.2.1 or 1.2.2, or with `sed` or `awk` from any earlier version, must be saved again.
- A key in a section that no file has yet still fails when the recorded program did not make sections.
- `perl -e`, `ruby -e`, `sh -c` and the like are not covered. They ask before every run, as before. In a `jq` filter a value can change what the filter gives, but `jq` cannot write files or run programs.
- A value in a `sed` pattern keeps `.`, `^` and `$` as they are, so `cart.promo` also matches `cart-promo`, as in the recorded command.
- Quotes are only counted inside the `sed` command. When it replaces a mark that stands between quotes in the file itself (`s/PLACEHOLDER/New/`), a text with double quotes still breaks the JSON file.
- On Windows, Git Bash undid some of these escapes until 1.2.5 (ADR 0048).
