---
name: run
description: Run a saved Reflex script for a task. Only when the user runs /reflex:run.
argument-hint: "<task or script name> [--param value]"
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" *)
---

Reflex normally runs this command itself before it reaches you. If you are reading this, run exactly one command with your shell tool (Bash, or PowerShell on Windows):

`node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" prompt -- $ARGUMENTS`

Then show its output as printed. Do not run other commands, and do not do the task by hand unless the user asks.
