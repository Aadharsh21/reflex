# Privacy

Reflex works on your machine. It has no server, no accounts and no analytics, and the author receives nothing from it.

## What it records

Once installed, Reflex records Claude Code sessions so that it can turn repeated tasks into scripts:

- your prompts and Claude's final messages
- the tool calls Claude makes, such as commands, file reads, edits, searches and web requests, with their output
- the folder, the git commit and the time

`rfx import`, which runs only when you type it, reads the past sessions Claude Code already keeps on your machine and records the same things from them. After a fresh install Reflex offers it a few times. The offer itself reads nothing, and `rfx import --never` ends it.

These recordings can contain personal data if your prompts, files or command output do. Known kinds of secrets, such as API keys, tokens and passwords, are removed before anything is written. That catches common formats, not every possible secret.

## Where it is kept

- Recordings, the index, run logs and your personal scripts: `.reflex` in your home folder, or the folder set in `REFLEX_HOME`.
- Scripts saved for one repository: `.reflex` in that repository. A saved script comes with its test cases and example prompts, which are taken from the recordings. Look through them before you commit that folder to a shared repository.

## What leaves your machine

- **Calls to Claude.** Steps that need judgment, naming a new script, repairs and `rfx tweak` send the parts of a recording or script they need to Claude, through `claude -p` on your own account. [Anthropic's privacy terms](https://www.anthropic.com/legal/privacy) apply to those calls. `REFLEX_NO_LLM=1` turns them off.
- **Lines added to your own session.** The hooks can give Claude Code a short snapshot of the project and a hint that a saved script fits. `REFLEX_CONTEXT=off` and `REFLEX_NUDGE=off` turn these off.
- **What your scripts do.** A script can reach the network the way any command can. Pushes, publishes and network writes wait until you confirm them.

Nothing else is sent anywhere.

## How long it is kept

Until you delete it. Reflex does not expire recordings on its own.

- `rfx pause` stops recording everywhere, and `rfx resume` starts it again.
- A `.reflexignore` file keeps paths, or a whole repository, out of the recordings.
- `rfx forget <id>` deletes the recording of one session. Scripts already made from it, with their test cases, and run logs stay.
- `rfx rm <name>` deletes a script.
- Deleting `.reflex` in your home folder and in your repositories removes everything.

## Questions

Open an issue at [github.com/Aadharsh21/reflex/issues](https://github.com/Aadharsh21/reflex/issues). Issues are public, so leave out anything private.

Changes to this page are listed in the repository's history.
