#!/usr/bin/env node
// An offline stand-in for `claude -p`, so the eval harness can be tested without spending any
// usage. Two modes, like the real CLI:
//  - agent mode (no --json-schema): carries out the steps in REFLEX_EVAL_PLAN (a JSON file with
//    {"actions": [...]}) in the current folder, sends the plugin's hooks the way Claude Code
//    does, and prints a `--output-format json` result with made-up, clearly fake usage numbers;
//  - schema mode (--json-schema, Reflex's own calls): answers from the schema, like the CLI
//    tests' fake-claude.
// REFLEX_EVAL_LIMIT_ONCE: if that file exists, delete it and answer with a usage-limit error.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

let stdin = '';
process.stdin.on('data', (d) => {
  stdin += d;
});
process.stdin.on('end', () => {
  const schema = flag('--json-schema');
  if (schema) answerSchema(JSON.parse(schema));
  else agent(stdin.trim());
});

function print(result) {
  process.stdout.write(JSON.stringify({ type: 'result', ...result }));
}

function answerSchema(schema) {
  const props = schema.properties ?? {};
  let out = {};
  if ('text' in props) out = { text: 'stand-in text' };
  else if ('choice' in props) out = { choice: props.choice.enum[0] };
  else if ('answer' in props) out = { answer: true, reason: 'stand-in' };
  else if ('value' in props) out = { value: {} };
  print({
    subtype: 'success',
    is_error: false,
    result: '',
    structured_output: out,
    total_cost_usd: 0.0013,
    usage: {
      input_tokens: 40,
      output_tokens: 20,
      cache_read_input_tokens: 1080,
      cache_creation_input_tokens: 0,
    },
  });
}

function agent(prompt) {
  const limit = process.env.REFLEX_EVAL_LIMIT_ONCE;
  const session = randomUUID();
  if (limit && existsSync(limit)) {
    rmSync(limit);
    print({
      subtype: 'success',
      is_error: true,
      result: 'Claude usage limit reached. Your limit will reset at 5am.',
      session_id: session,
      total_cost_usd: 0,
      usage: {},
    });
    process.exitCode = 1;
    return;
  }
  const cwd = process.cwd();
  const plugin = flag('--plugin-dir');
  const hook = (event, payload) => {
    if (!plugin) return;
    spawnSync(process.execPath, [join(plugin, 'dist', 'hook.mjs'), event], {
      input: JSON.stringify({ session_id: session, cwd, hook_event_name: event, ...payload }),
      env: process.env,
    });
  };
  const plan = JSON.parse(readFileSync(process.env.REFLEX_EVAL_PLAN, 'utf8'));
  const t0 = Date.now();
  hook('session-start', { source: 'startup' });
  hook('user-prompt-submit', { prompt });
  let n = 0;
  for (const a of plan.actions) {
    n++;
    const id = `toolu_${n}`;
    if ('bash' in a) {
      const r = spawnSync('bash', ['-c', a.bash], { cwd, encoding: 'utf8' });
      const input = { command: a.bash, description: `Step ${n}` };
      if (r.status === 0)
        hook('post-tool-use', {
          tool_name: 'Bash',
          tool_use_id: id,
          tool_input: input,
          tool_response: { stdout: r.stdout, stderr: r.stderr, interrupted: false },
        });
      else
        hook('post-tool-use-failure', {
          tool_name: 'Bash',
          tool_use_id: id,
          tool_input: input,
          error: `Exit code ${r.status}\n${r.stdout}${r.stderr}`,
        });
    } else if ('pwsh' in a) {
      const exe = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
      const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', a.pwsh], {
        cwd,
        encoding: 'utf8',
      });
      const input = { command: a.pwsh, description: `Step ${n}` };
      if (r.status === 0)
        hook('post-tool-use', {
          tool_name: 'PowerShell',
          tool_use_id: id,
          tool_input: input,
          tool_response: { stdout: r.stdout, stderr: r.stderr, interrupted: false },
        });
      else
        hook('post-tool-use-failure', {
          tool_name: 'PowerShell',
          tool_use_id: id,
          tool_input: input,
          error: `Exit code ${r.status}\n${r.stdout}${r.stderr}`,
        });
    } else if ('read' in a) {
      const path = resolve(cwd, a.read);
      const content = readFileSync(path, 'utf8');
      hook('post-tool-use', {
        tool_name: 'Read',
        tool_use_id: id,
        tool_input: { file_path: path },
        tool_response: { type: 'text', file: { filePath: path, content, startLine: 1 } },
      });
    } else if ('write' in a) {
      const path = resolve(cwd, a.write);
      const existed = existsSync(path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, a.content);
      hook('post-tool-use', {
        tool_name: 'Write',
        tool_use_id: id,
        tool_input: { file_path: path, content: a.content },
        tool_response: { type: existed ? 'update' : 'create', filePath: path, content: a.content },
      });
    } else if ('edit' in a) {
      const path = resolve(cwd, a.edit);
      const original = readFileSync(path, 'utf8');
      const at = original.indexOf(a.old);
      if (at < 0 || (!a.all && original.indexOf(a.old, at + 1) >= 0))
        throw new Error(`stand-in: "${a.old}" is not unique in ${a.edit}`);
      writeFileSync(
        path,
        a.all
          ? original.split(a.old).join(a.new)
          : original.slice(0, at) + a.new + original.slice(at + a.old.length),
      );
      hook('post-tool-use', {
        tool_name: 'Edit',
        tool_use_id: id,
        tool_input: {
          file_path: path,
          old_string: a.old,
          new_string: a.new,
          replace_all: a.all === true,
        },
        tool_response: {
          filePath: path,
          oldString: a.old,
          newString: a.new,
          originalFile: original,
        },
      });
    }
  }
  hook('stop', { last_assistant_message: 'Done.', stop_hook_active: false });
  hook('session-end', { reason: 'other' });
  // Fake usage, shaped like a real run: a big cached system prompt read on every turn.
  const turns = n + 1;
  print({
    subtype: 'success',
    is_error: false,
    result: 'Done.',
    session_id: session,
    num_turns: turns,
    duration_ms: Date.now() - t0,
    total_cost_usd: Number((0.012 * turns).toFixed(4)),
    usage: {
      input_tokens: 6 * turns,
      output_tokens: 120 * turns,
      cache_read_input_tokens: 14000 * turns,
      cache_creation_input_tokens: 3200,
    },
  });
}
