// Measures capture hook latency. Fails (exit 1) if the in-process p95 exceeds the budget.
// "In-process" is the time from hook start to exit, as reported by the hook itself; "wall" adds
// Node's own start-up, which Reflex cannot shrink and which async hooks do not add to a turn.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUDGET_MS = Number(process.env.REFLEX_HOOK_BUDGET_MS ?? 50);
const RUNS = Number(process.env.REFLEX_BENCH_RUNS ?? 40);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const hook = join(root, 'packages/plugin/dist/hook.mjs');
const home = mkdtempSync(join(tmpdir(), 'reflex-bench-'));

// A global library of 100 scripts, so the prompt hook's router (nudge mode) is measured too.
const ROUTE_BUDGET_MS = Number(process.env.REFLEX_ROUTE_BUDGET_MS ?? 150);
const verbs = [
  'deploy',
  'build',
  'tag',
  'bump',
  'sync',
  'clean',
  'backup',
  'format',
  'migrate',
  'report',
];
const things = [
  'staging',
  'docs',
  'images',
  'database',
  'changelog',
  'branches',
  'release',
  'assets',
  'logs',
  'cache',
];
for (let i = 0; i < 100; i++) {
  const name = `${verbs[i % 10]}-${things[Math.floor(i / 10)]}`;
  const dir = join(home, 'library', 'global', name);
  mkdirSync(dir, { recursive: true });
  const description = `${verbs[i % 10]} the ${things[Math.floor(i / 10)]}`;
  const source = `export default defineReflex({ name: '${name}', description: '${description}', run() {} });\n`;
  writeFileSync(join(dir, 'script.ts'), source);
  writeFileSync(
    join(dir, 'card.json'),
    JSON.stringify({
      v: 1,
      name,
      scope: 'global',
      description,
      effects: ['read'],
      params: [],
      aliases: [],
      examples: [{ prompt: `please ${description} now`, params: {} }],
      sourceHash: createHash('sha256').update(source).digest('hex'),
      sourceSize: statSync(join(dir, 'script.ts')).size,
      sourceMtimeMs: statSync(join(dir, 'script.ts')).mtimeMs,
    }),
  );
}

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
  // Matches "sync the docs" among 100 scripts: the nudge path, reading every card.
  'user-prompt-submit (routing)': {
    session_id: 'bench',
    cwd: root,
    prompt: 'sync the docs',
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
    const r = spawnSync(process.execPath, [hook, event.split(' ')[0]], {
      input,
      encoding: 'utf8',
      env: {
        ...process.env,
        REFLEX_HOME: home,
        REFLEX_HOOK_TIMING: '1',
        REFLEX_INTERNAL: '',
        REFLEX_NO_BACKGROUND: '1',
      },
    });
    wall.push(performance.now() - t0);
    const m = /reflex-hook-ms=([\d.]+)/.exec(r.stderr);
    if (r.status !== 0 || !m) throw new Error(`hook failed: ${r.stderr}`);
    if (event.includes('routing') && !r.stdout.includes('rfx run sync-docs'))
      throw new Error(`routing case did not nudge: ${r.stdout}`);
    inProc.push(Number(m[1]));
  }
  const res = {
    inProcessP50: +pct(inProc, 50).toFixed(2),
    inProcessP95: +pct(inProc, 95).toFixed(2),
    wallP50: +pct(wall, 50).toFixed(1),
    wallP95: +pct(wall, 95).toFixed(1),
  };
  results[event] = res;
  // Every prompt runs the router over the script library, so prompts get the routing budget.
  if (res.inProcessP95 > (event.startsWith('user-prompt-submit') ? ROUTE_BUDGET_MS : BUDGET_MS))
    failed = true;
}
rmSync(home, { recursive: true, force: true });

console.log(
  JSON.stringify(
    {
      platform: process.platform,
      node: process.version,
      runs: RUNS,
      budgetMs: BUDGET_MS,
      routeBudgetMs: ROUTE_BUDGET_MS,
      results,
    },
    null,
    2,
  ),
);
if (failed) {
  console.error(
    `Hook p95 exceeded its budget (capture ${BUDGET_MS} ms, routing ${ROUTE_BUDGET_MS} ms).`,
  );
  process.exit(1);
}
