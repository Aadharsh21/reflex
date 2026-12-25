# Reflex

Reflex turns chores Claude Code has already done into verified scripts. It records what Claude does in your repositories, notices when you ask for the same kind of task again, and compiles the recorded runs into a readable TypeScript script. Before a script is saved, it is replayed against those runs in a sandbox and kept only if it changes the same files in the same way. After that, `rfx <the task in plain words>` runs it straight from the prompt, with no model call.

It is made for Claude Code, and needs Node.js 24 or newer (22.18 or newer in the 22 line also works). On Windows it also needs Git for Windows.

## Install

```text
/plugin install reflex --marketplace Aadharsh21/reflex
```

## Use it

Restart Claude Code after installing, then type these into the prompt:

1. `rfx doctor` checks the setup.
2. `rfx import` looks through your last 30 days of Claude Code sessions and lists the tasks you already repeat.
3. `rfx accept <id>` saves one of them as a script.
4. `rfx bump the version to 1.6.0`, or whatever your task is, runs it.

Twenty scripts are built in, such as `rfx standup`, `rfx commit` and `rfx affected-tests`. `/reflex:save` turns the task you just finished into a script.

## What it runs

- **Hooks.** At session start and end, on each prompt, after each tool call and at the end of a turn, a hook runs `node` on a file in this plugin. It records tool calls, answers prompts that start with `rfx`, and can add one line when a saved script matches your prompt or a task repeats. After a fresh install it also offers `rfx import`, which reads nothing until you type it.
- **Scripts you start.** They run on your machine, with your permissions. Pushes, publishes and network writes stop and wait for `rfx yes`.
- **Small Claude calls.** Steps that need judgment, naming a new script, repairs and `rfx tweak` call `claude -p` on your own Claude account, each with a spending cap. `REFLEX_NO_LLM=1` turns them all off.
- **A local dashboard,** only when you type `rfx ui`. It listens on your own machine and opens with a one-time key.

## Your data

Recordings hold prompts, commands, file edits and their output. They stay in `.reflex` in your home folder, with secrets redacted before anything is written. `rfx import` reads the session history Claude Code keeps on your machine. Reflex has no server and sends no usage data. The only things that leave your machine are the Claude calls above and whatever your own scripts do, such as a push you confirmed.

`rfx pause` stops recording, a `.reflexignore` file keeps paths or a whole repository out, and `rfx forget <id>` deletes a session. Nothing expires on its own. To remove everything, uninstall the plugin and delete `.reflex` in your home folder and in your repositories. The [privacy page](https://github.com/Aadharsh21/reflex/blob/main/PRIVACY.md) has the details, and [GitHub issues](https://github.com/Aadharsh21/reflex/issues) is the place for questions and problems.

## More

The full guide, measured results and source are at [github.com/Aadharsh21/reflex](https://github.com/Aadharsh21/reflex). The files in `dist` are bundled from that source and are not minified, except the dashboard page.

Made by Aadharsh Arunn. Licensed under FSL-1.1-ALv2: free to use, change and share, except in a competing commercial product.
