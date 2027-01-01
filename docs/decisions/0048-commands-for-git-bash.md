# 0048: Handing a command to Git Bash

- Date: 2027-01-01
- Status: accepted

## Context

Windows gives a new program one line of text, not a list of arguments. Node writes that line for programs that only treat a backslash in a special way before a double quote. Git Bash (the MSYS2 runtime) also reads `\\` inside quotes as one `\`. A live run of 1.2.4 on Windows wrote `C:\new` into a JSON file as `"C:\new"`, which reads back with a line break.

It is also a safety problem. ADR 0047 escapes a value for its place in a small program. A text with a backslash and a quote becomes `\\\'`, and Git Bash made `\\'` of it, which ends the text. What followed ran as code, and the effect check had seen the command before that. All versions up to 1.2.4 start Git Bash this way. macOS and Linux are not affected.

## Options considered

- Send the command through standard input. Steps can read standard input themselves.
- Put it in an environment variable and `eval` it. The variable reaches every program the step starts, and error messages change.
- Write a file for each step. More to clean up, and the same change in error messages.
- Write the line in the form Git Bash reads.

## Decision

`bashArgs` in `runtime/src/shell.ts` writes the command between double quotes with a backslash before every backslash and double quote, and tells Node to pass the line on as it is. Both ways Reflex starts Bash use it. Other systems are unchanged.

## Consequences

- A command arrives as it was written, also one that ends in a backslash.
- Saved scripts get this with the update. They do not have to be saved again.
- `CLAUDE_CODE_GIT_BASH_PATH` has to name Git Bash or another Bash built on MSYS2 or Cygwin.
- With `noglob` set in the `MSYS` variable, Git Bash reads the line in another way, and commands with double quotes fail. That was so before.
