# 0029: CI within the free Actions allowance

- Date: 2026-12-06
- Status: accepted

## Context

The repo is private, so GitHub Actions runs on a monthly allowance (GitHub Free: $12 of included usage, reset each billing cycle). A macOS runner minute costs about 10 times a Linux minute, and a Windows minute about 1.7 times. CI took about 11 minutes on each of Linux, Windows and macOS, so roughly $0.86 a push, mostly macOS. On 2026-12-05 the allowance ran out and GitHub stopped starting jobs.

## Options considered

1. Make the repo public (standard runners are free there). Rejected: Reflex stays private and not open source (AGENT.md), and published code cannot really be taken back.
2. Pay for extra minutes. Possible later; Aadharsh's call, since it spends money.
3. Run less on the expensive runners. Chosen.

## Decision

- Linux and Windows (Aadharsh's platform, first-class) run on every push to `main` and on pull requests.
- macOS runs weekly (Mondays) and on demand: Actions, then CI, then Run workflow, with "Include macOS" ticked.
- Pushes and pull requests that only change Markdown or `docs/` do not start CI.
- A newer push to the same branch cancels the run still in progress.
- Each job times out after 30 minutes.

## Consequences

- About $0.18 a push (Linux plus Windows), or roughly 60 pushes a month, plus about $3 a month for the weekly macOS run, inside the allowance.
- A macOS-only break can go unseen for up to a week. Before a release, run CI by hand with macOS included.
