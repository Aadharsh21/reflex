# 0009: Verification sandbox is a shared clone, not a worktree

- Date: 2026-11-28
- Status: accepted

## Context

ARCHITECTURE.md section 11 suggests a git worktree. A worktree shares refs with the real repository, so a script that runs `git tag v2.3.0` or `git checkout -b x` while being verified would create that tag or branch in the user's repository.

## Options considered

1. `git worktree add`: fast, but shared refs leak.
2. Full copy of the repository: isolated, but slow on large repos.
3. `git clone --shared --no-checkout` then `checkout --detach <start commit>`: borrows the object store (no copy), has its own refs and config.

## Decision

Option 3. In the sandbox, remotes keep their names but point at a non-existent URL, so even a mistaken push could not leave the machine (external effects are replayed, never run, in any case). The real repository's `user.name` and `user.email` are copied so commits work; signing is turned off. Because the sandbox is made after the task, it already contains refs the task created; tags and branches that the recorded commands create are removed first. Without a usable commit, the sandbox is a copy of the working tree that respects `.gitignore`, capped at 20,000 files and 200 MB. `node_modules` is linked (a junction on Windows, which needs no admin rights), not copied.

## Verification method

The recorded episode is replayed literally in one sandbox (the reference) and the candidate script runs with the recorded parameters in a second sandbox from the same commit. The script is promoted only if both succeed, their ordered effect traces match (commands compared by parsed argv, so quoting style does not matter), and every file in the two sandboxes is identical. Comparing against a replay rather than against the recorded files means the verifier never needs a snapshot of the original post-state, and a start state that cannot be rebuilt shows up as "inconclusive" instead of a false pass.

## Consequences

- If the task started from uncommitted changes, the reference replay can fail; the verdict is then inconclusive and the draft is kept for the user to look at.
- Network-bound commands (`curl`, `git fetch`, `npm view` ...) replay from the recording even when they only read, so verification is offline.
