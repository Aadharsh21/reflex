# 0033: "The same with X" is a repeat, and running twice changes nothing

- Date: 2026-12-22
- Status: accepted

## Context

The Windows checks for 1.0.0 showed three gaps around doing a chore again:

1. After "bump the version to 1.4.0 and add a changelog entry", the natural second request is "the same with 1.5.0". Segmentation (ADR 0004) read it as a refinement, so both runs became one task and no repeat was ever offered.
2. A compiled bump script run twice with the same version added the changelog heading twice.
3. A prompt with two `rfx` lines ran as one odd request, without saying what was ignored.

## Decision

- A follow-up that says "the same" (or "same", "again") with a new value of the same kind as one in the first request starts a new task, once the first one has done something. Its request is recorded written out in full ("bump the version to 1.5.0 and ..."), so clustering and parameter filling see two runs of one request. Kinds are version, date, number, URL, path and name. If no value of that kind can be swapped with certainty, it stays a follow-up as before.
- Generated scripts that insert text start their changes with a step, `check that this is not done yet`. It aborts when every change it can check is already in the files. It is a step, not a precondition, so `rfx resume` skips it and an interrupted run can still finish.
- From the prompt, a script you made that already succeeded here with the same values in the last 10 minutes asks for `rfx yes` first. This covers scripts saved before 1.0.1. Built-ins, scripts without required parameters and read-only scripts run as before.
- Only the first of several `rfx` lines runs, and the reply lists the others as not run. Running them all would hide a failure in the middle and a held push.
- A parameter gets the plain name (`version`); a value read from a file that would share it gets the numbered one (`version2`).

## Consequences

- One label in the segmentation set changed with the rule: "same for format.js" is now a new task, not a continuation. The other labels, and the 95.1% in ADR 0004, were measured under the old rule.
- The guard only sees changes made through `fs` steps. A script whose recorded run did everything in one `sed ... && git commit` line has no guard; the prompt question still covers it.
- Scripts saved earlier keep their old text until they are compiled again.
