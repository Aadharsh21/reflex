---
name: import
description: Look through past Claude Code sessions on this machine for tasks done more than once and list them as Reflex script suggestions. Only when the user runs /reflex:import.
argument-hint: "[--here] [--days N]"
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" import *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" import *)
---

Find repeated tasks in this machine's Claude Code history.

1. Run exactly one command with your shell tool (Bash, or PowerShell on Windows): `node "${CLAUDE_PLUGIN_ROOT}/dist/rfx.mjs" import $ARGUMENTS`
2. Report the result in a few lines: how many past sessions were read, and each suggestion's id and task as printed. If nothing repeats, show the rest of the output as printed and stop.
3. End with the line from the output that says how to save one (`rfx accept <id>`). Do not accept suggestions or write scripts yourself unless the user asks.
