// A believable REFLEX_HOME for dashboard tests and screenshots: recorded sessions with Claude
// Code transcripts (so baselines are measured the real way), scripts built from them, and runs
// with journals. `worst` adds the cases the UI must survive: long names, huge numbers, failures.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capture } from '@reflex/capture';
import { homePaths } from '@reflex/core/home';
import { Store } from '@reflex/store';

const DAY = 86_400_000;

interface SeedScript {
  name: string;
  description: string;
  /** Input tokens Claude spent per recorded task (output is a tenth of it). */
  tokens: number;
  runs: number;
  hole?: string;
  failEvery?: number;
}

const NORMAL: SeedScript[] = [
  {
    name: 'release-patch',
    description: 'Bump the patch version, update the changelog, tag and push',
    tokens: 182_000,
    runs: 23,
    hole: 'write release-notes',
  },
  {
    name: 'weekly-report',
    description: 'Pull the week of merged pull requests and write the team report',
    tokens: 241_000,
    runs: 9,
    hole: 'write summary',
  },
  {
    name: 'fix-lint',
    description: 'Run the linters and apply safe fixes across the repo',
    tokens: 96_000,
    runs: 41,
  },
  {
    name: 'db-snapshot',
    description: 'Dump the dev database, compress it and keep the last five',
    tokens: 58_000,
    runs: 17,
    failEvery: 6,
  },
  {
    name: 'triage-issues',
    description: 'Label new issues by area and post a short triage note',
    tokens: 133_000,
    runs: 12,
    hole: 'choose area',
  },
];
const WORST: SeedScript[] = [
  {
    // The longest name a script can have (64 characters).
    name: 'regenerate-all-the-localized-marketing-screenshots-for-every-supported-device'.slice(
      0,
      64,
    ),
    description: `Rebuild screenshots for ${'every locale and device size, '.repeat(6)}then upload`,
    tokens: 9_400_000,
    runs: 1250,
    hole: 'write captions-for-a-very-long-hole-name-that-keeps-going',
  },
  { name: 'never-ran', description: 'A script with no runs yet', tokens: 12_000, runs: 0 },
];

export interface SeedOptions {
  home: string;
  /** Repo folder sessions happened in. */
  cwd: string;
  now?: number;
  worst?: boolean;
  suggestions?: boolean;
}

/** Fill `home` and return the store path. Deterministic for a given `now`. */
export function seedDashboard(o: SeedOptions): void {
  const now = o.now ?? Date.now();
  const env = { ...process.env, REFLEX_HOME: o.home };
  const paths = homePaths(env);
  mkdirSync(o.home, { recursive: true });
  const transcripts = join(o.home, 'transcripts');
  mkdirSync(transcripts, { recursive: true });
  const scripts = [...NORMAL, ...(o.worst ? WORST : [])];
  let seq = 0;

  const record = (session: string, prompt: string, tokens: number, at: number) => {
    const t = join(transcripts, `${session}.jsonl`);
    const msg = (id: string, dt: number, input: number) =>
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date(at + dt).toISOString(),
        requestId: `req_${id}`,
        message: {
          id,
          model: 'claude-sonnet-5-5',
          usage: {
            input_tokens: Math.round(input * 0.2),
            cache_read_input_tokens: Math.round(input * 0.8),
            output_tokens: Math.round(input / 10),
          },
        },
      });
    writeFileSync(
      t,
      [msg(`${session}-1`, 2000, tokens * 0.6), msg(`${session}-2`, 9000, tokens * 0.4)].join('\n'),
    );
    const ev = (event: string, extra: Record<string, unknown>, dt: number) =>
      capture(event, JSON.stringify({ session_id: session, cwd: o.cwd, ...extra }), {
        env,
        now: at + dt,
      });
    ev('session-start', { source: 'startup', transcript_path: t }, 0);
    ev('user-prompt-submit', { prompt }, 1000);
    ev(
      'post-tool-use',
      {
        tool_name: 'Bash',
        tool_input: { command: 'echo done' },
        tool_response: { stdout: 'done', stderr: '' },
      },
      5000,
    );
    ev('stop', { last_assistant_message: 'Done.' }, 10_000);
  };

  // Two recorded tasks per script, a week or two back.
  for (const [i, s] of scripts.entries())
    for (const k of [0, 1])
      record(
        `seed-${s.name.slice(0, 40)}-${k}`,
        `${s.description} (${k})`,
        s.tokens * (k ? 1.1 : 0.9),
        now - (14 + i) * DAY + k * DAY,
      );
  if (o.suggestions !== false) {
    record('seed-suggest-a', 'resize the product photos for the shop', 88_000, now - 3 * DAY);
    record('seed-suggest-b', 'resize the product photos for the shop', 91_000, now - 2 * DAY);
  }
  const store = new Store(paths.db);
  store.ingestAll(paths.journal);

  for (const s of scripts) {
    const dir = join(paths.globalScripts, s.name);
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(
      join(dir, 'script.ts'),
      `import { defineReflex, z } from '@aadharsh21/reflex/runtime';\n\nexport default defineReflex({\n  name: '${s.name}',\n  description: ${JSON.stringify(s.description)},\n  params: z.object({}),\n  async run({ sh${s.hole ? ', hole' : ''} }) {\n    await sh\`echo ok\`;\n${s.hole ? `    await hole.${s.hole.split(' ')[0]}('${s.hole.split(' ')[1]}');\n` : ''}  },\n});\n`,
    );
    writeFileSync(
      join(dir, 'card.json'),
      JSON.stringify({
        v: 1,
        name: s.name,
        scope: 'global',
        description: s.description,
        effects: s.failEvery ? ['read', 'local-write', 'external'] : ['read', 'local-write'],
        params: [
          { name: 'version', type: 'string', required: false, description: 'Version to release' },
        ],
        examples: [],
        aliases: [],
        sourceHash: '',
      }),
    );
    for (const k of [0, 1]) {
      const ep = store.episodes(`seed-${s.name.slice(0, 40)}-${k}`)[0];
      if (ep)
        writeFileSync(
          join(dir, 'tests', `${ep.id.replace(/[^\w.-]/g, '_')}.json`),
          JSON.stringify({ episode: ep.id }),
        );
    }
    for (let r = 0; r < s.runs; r++) {
      const id = `run_seed${String(seq++).padStart(6, '0')}`;
      const at = now - Math.floor(((r * 7919) % 29) * DAY + ((r * 104729) % DAY));
      const failed = s.failEvery ? r % s.failEvery === s.failEvery - 1 : false;
      const journal = join(paths.runs, `${id}.jsonl`);
      mkdirSync(paths.runs, { recursive: true });
      const holeTokens = s.hole ? 1800 + (r % 5) * 300 : 0;
      const lines = [
        { t: 'start', runId: id, script: s.name, mode: 'live', params: {}, cwd: o.cwd, at },
        { t: 'step-start', index: 0, name: 'check the working tree', external: false },
        {
          t: 'op',
          kind: 'sh',
          effect: 'read',
          detail: 'git status --porcelain',
          outcome: 'ran',
          durationMs: 18,
          exitCode: 0,
          step: 0,
        },
        { t: 'step', index: 0, name: 'check the working tree', status: 'ok', durationMs: 21 },
        { t: 'step-start', index: 1, name: 'do the work', external: false },
        {
          t: 'op',
          kind: 'sh',
          effect: 'local-write',
          detail: 'npm run build',
          outcome: 'ran',
          durationMs: 1400 + (r % 7) * 90,
          exitCode: failed ? 1 : 0,
          step: 1,
        },
        ...(s.hole
          ? [
              {
                t: 'op',
                kind: 'hole',
                effect: 'pure',
                detail: s.hole,
                outcome: 'ran',
                durationMs: 2300,
                step: 1,
                usage: {
                  inputTokens: holeTokens - 200,
                  outputTokens: 200,
                  costUsd: ((holeTokens - 200) * 2 + 200 * 10) / 1e6,
                },
                ...(r % 4 === 0 ? { cached: true } : {}),
              },
            ]
          : []),
        failed
          ? {
              t: 'step',
              index: 1,
              name: 'do the work',
              status: 'error',
              durationMs: 1500,
              error: 'Command failed: npm run build\nError: Cannot find module "./config"',
            }
          : {
              t: 'step',
              index: 1,
              name: 'do the work',
              status: 'ok',
              durationMs: 1500 + (s.hole ? 2300 : 0),
            },
        { t: 'log', message: failed ? 'build failed' : 'All done.' },
        { t: 'end', status: failed ? 'failed' : 'ok', durationMs: 1600 + (s.hole ? 2300 : 0) },
      ];
      writeFileSync(journal, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
      store.recordRun({
        id,
        script: s.name,
        scope: 'global',
        mode: 'live',
        status: failed ? 'failed' : 'ok',
        startedAt: at,
        endedAt: at + 1600,
        params: {},
        journal,
        error: failed ? 'Command failed: npm run build' : null,
      });
    }
  }
  if (o.suggestions !== false) {
    const eps = ['seed-suggest-a', 'seed-suggest-b']
      .map((s) => store.episodes(s)[0]!)
      .filter(Boolean);
    if (eps.length === 2)
      store.upsertSuggestion({
        id: 'sug_photos',
        cluster: 'seed-photos',
        episodeIds: eps.map((e) => e.id),
        intent: 'resize the product photos for the shop',
        root: o.cwd,
      });
  }
  store.close();
}
