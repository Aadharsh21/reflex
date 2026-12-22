# 0039: Compare line endings the way git stores them

Date: 2026-12-22. Status: accepted.

## Context

Git for Windows sets `core.autocrlf=true`: files have CRLF on disk and LF in commits. Git Bash's `sed -i` writes LF back, while an edit keeps CRLF. When one recorded run used `sed` and the other used edits, the script made the right change, the commits were identical, and verification still said "file package.json differs", because it hashed the bytes on disk. The version bump test pairs failed this way on the Windows CI runner.

## Options

1. Change the tests so they avoid `sed`. Users would still hit it.
2. Ignore line endings everywhere. This hides real changes in repositories where git keeps every byte.
3. Compare what git would store, only where git is set to convert.

## Decision

Option 3. In a git sandbox with `core.autocrlf` set to `true` or `input`, the file comparison reads CRLF as LF for text files. Binary files (a NUL byte, or a CR that does not end a line, which is also git's rule) and all other repositories are compared byte for byte. Commits, branches and tags are compared as before.

## Consequences

- A script that changes only line endings in such a repository is not caught by the file comparison. Git would not record that change either.
- Conversion set through `.gitattributes` (`eol=crlf`) is still compared by bytes, so such a pair is refused rather than saved.
