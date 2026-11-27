// Measures capture hook latency. Fails (exit 1) if the in-process p95 exceeds the budget.
// "In-process" is the time from hook start to exit, as reported by the hook itself; "wall" adds
// Node's own start-up, which Reflex cannot shrink and which async hooks do not add to a turn.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUDGET_MS = Number(process.env.REFLEX_HOOK_BUDGET_MS ?? 50);
const RUNS = Number(process.env.REFLEX_BENCH_RUNS ?? 40);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const hook = join(root, 'packages/plugin/dist/hook.mjs');
const home = mkdtempSync(join(tmpdir(), 'reflex-bench-'));

const output = Array.from({ length: 60 }, (_, i) => `src/file-${i}.ts | ${i * 3} ++--`).join('\n');
const cases = {
  'post-tool-use': {
    session_id: 'bench',
    cwd: root,
    tool_name: 'Bash',
    tool_use_id: 'toolu_bench',
    tool_input: { command: 'git diff --stat HEAD~3', description: 'Show diff stat' },
    tool_response: { stdout: output, stderr: '', interrupted: false },
    duration_ms: 31,
  },
  'user-prompt-submit': {
    session_id: 'bench',
    cwd: root,
    prompt: 'bump the patch version and write the changelog',
  },
};

const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

const results = {};
let failed = false;
for (const [event, payload] of Object.entries(cases)) {
  const inProc = [];
  const wall = [];
  const input = JSON.stringify(payload);
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const r = spawnSync(process.execPath, [hook, event], {
      input,
      encoding: 'utf8',
      env: { ...process.env, REFLEX_HOME: home, REFLEX_HOOK_TIMING: '1', REFLEX_INTERNAL: '' },
    });
    wall.push(performance.now() - t0);
    const m = /reflex-hook-ms=([\d.]+)/.exec(r.stderr);
    if (r.status !== 0 || !m) throw new Error(`hook failed: ${r.stderr}`);
    inProc.push(Number(m[1]));
  }
  const res = {
    inProcessP50: +pct(inProc, 50).toFixed(2),
    inProcessP95: +pct(inProc, 95).toFixed(2),
    wallP50: +pct(wall, 50).toFixed(1),
    wallP95: +pct(wall, 95).toFixed(1),
  };
  results[event] = res;
  if (res.inProcessP95 > BUDGET_MS) failed = true;
}
rmSync(home, { recursive: true, force: true });

console.log(
  JSON.stringify(
    { platform: process.platform, node: process.version, runs: RUNS, budgetMs: BUDGET_MS, results },
    null,
    2,
  ),
);
if (failed) {
  console.error(`Capture hook p95 exceeded the ${BUDGET_MS} ms budget.`);
  process.exit(1);
}
