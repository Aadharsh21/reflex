# 0047: Values in small programs

- Date: 2026-12-31
- Status: accepted, replaces the part of ADR 0044 on how values go into code

## Context

ADR 0044 said that a value cannot become code, because `inCode()` escapes its quotes. That only holds between quotes. A live run saved `j.<key> = "<text>"`, where the key stands in the code itself: a key with a `;` in it ended the statement, and what followed ran. The same was true between backquotes (`${...}`) and in Python f-strings (`{...}`). The effect check still stopped plain network calls and other programs, but local files could be changed. 1.2.1 and 1.2.2 have this. An ordinary key such as `cart.free-shipping` failed as a syntax error.

While testing this, the `sed` rule turned out to miss GNU sed's `e` command (`1e id`), which runs a program.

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
- A folder parameter (`src/locales`) no longer takes a dotted key (`cart.shipping`) from the request.

## Consequences

- Scripts keep the functions they were saved with. A script saved with 1.2.1 or 1.2.2 that has a small program must be saved again.
- A key in a section that no file has yet still fails when the recorded program did not make sections.
- A value in a `sed` script is not escaped. It can end the command it stands in and write a file (`w`), but not run a program without a question.
