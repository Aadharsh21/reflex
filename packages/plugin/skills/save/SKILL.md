---
name: save
description: Compile the task just finished in this session into a verified, replayable Reflex script. Only when the user runs /reflex:save.
argument-hint: "[script-name]"
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" save *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" save *)
---

Save the most recent task in this repository as a Reflex script.

1. Run exactly one command with your shell tool (Bash, or PowerShell on Windows):
   - If the user gave a name (`$ARGUMENTS` is not empty): `node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" save --name $ARGUMENTS`
   - Otherwise: `node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" save`
2. Report the result in two or three lines: whether it was saved and verified, the script name, its parameters, and the "Run it" line from the output.
3. If the output says "Not saved", show the reason, the "Blocked by" step and the "Try" line as printed. Do not write or edit the script by hand, and do not retry with different flags unless the user asks.
