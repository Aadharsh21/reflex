/**
 * The recordings behind the page: 12 chores from the 2026-12-07 live eval, each done twice by
 * Claude. They live in packages/compiler/test/fixtures/live-eval-5 and are read at build time.
 */
export type Kind = 'read' | 'write' | 'run';

export interface Recording {
  /** Whole run, in seconds. */
  seconds: number;
  /** When each tool call started, in seconds, and what kind of call it was. */
  calls: { at: number; kind: Kind }[];
}

interface Fixture {
  startedAt: number;
  endedAt: number;
  actions: { tool: string; ts: number }[];
}

const KINDS: Record<string, Kind> = {
  Read: 'read',
  Grep: 'read',
  Glob: 'read',
  Edit: 'write',
  Write: 'write',
};

const seconds = (ms: number) => Math.round(ms / 10) / 100;

export function compactRecording(f: Fixture): Recording {
  return {
    seconds: seconds(f.endedAt - f.startedAt),
    calls: f.actions.map((a) => ({
      at: seconds(a.ts - f.startedAt),
      kind: KINDS[a.tool] ?? 'run',
    })),
  };
}

/** What Claude spent on the `add-api-route` chore: the median of its two runs in that eval. */
export const CLAUDE_TOKENS = 81_384;

/** Routes a visitor can pick. Neither recording had them; those added /health and /version. */
export const ROUTES = ['status', 'metrics', 'orders'];

export const cleanRoute = (typed: string) =>
  typed
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 16);

/** What the compiled `add-api-route` script prints and writes, in order. «» marks the route. */
export const replay = (route: string): { step: string; adds?: string }[] => [
  {
    step: 'edit src/routes.js',
    adds: `{ method: 'GET', path: '/«${route}»', handler: () => ({ ok: true, route: '«${route}»' }) },`,
  },
  { step: 'edit test/routes.test.js', adds: `test('GET /«${route}» answers', () => {` },
  { step: 'Run the test suite' },
];

/** The compiled script, shortened. «» marks what became a parameter. */
export const SCRIPT = `export default defineReflex({
  name: 'add-api-route',
  params: z.object({
    «route»: z.string().min(1),
  }),
  effects: ['read', 'local-write'],

  async run({ params, ps, fs, step }) {
    await step('edit src/routes.js', () =>
      fs.edit('src/routes.js', {
        … path: '/«\${params.route}»' …
      }));
    await step('edit test/routes.test.js', () =>
      fs.edit('test/routes.test.js', {
        … 'GET /«\${params.route}» answers' …
      }));
    await step('Run the test suite',
      () => ps\`node --test\`);
  },
});`;
