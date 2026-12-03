#!/usr/bin/env node
// Stands between Reflex and `claude` during an eval (set as REFLEX_CLAUDE_BIN), so every model
// call Reflex makes (naming while compiling, parameter fills, holes, repairs) is counted, wherever
// in Reflex it comes from. It passes arguments, stdin and stdout through unchanged and appends the
// call's usage to REFLEX_EVAL_METER, tagged with REFLEX_EVAL_PHASE.
//   REFLEX_EVAL_REAL_CLAUDE  JSON {"command": ..., "args": [...]}: how to start the real claude
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const real = JSON.parse(process.env.REFLEX_EVAL_REAL_CLAUDE ?? '{"command":"claude","args":[]}');
const child = spawn(real.command, [...real.args, ...process.argv.slice(2)], {
  stdio: ['pipe', 'pipe', 'inherit'],
});
let out = '';
child.stdout.on('data', (d) => {
  out += d;
  process.stdout.write(d);
});
process.stdin.pipe(child.stdin);
child.on('error', (err) => {
  process.stderr.write(`meter: could not start claude: ${err.message}\n`);
  process.exitCode = 127;
});
child.on('close', (code) => {
  let usage = null;
  let costUsd = 0;
  try {
    const r = JSON.parse(out);
    usage = r.usage ?? null;
    costUsd = r.total_cost_usd ?? 0;
  } catch {}
  if (process.env.REFLEX_EVAL_METER)
    appendFileSync(
      process.env.REFLEX_EVAL_METER,
      `${JSON.stringify({ phase: process.env.REFLEX_EVAL_PHASE ?? '', code, usage, costUsd })}\n`,
    );
  process.exitCode = code ?? 1;
});
