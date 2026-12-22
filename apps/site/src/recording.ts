/**
 * One task from the 2026-12-07 live eval, shown step by step. The steps are what Claude did in
 * packages/compiler/test/fixtures/live-eval-5/add-api-route-{0,1}.json, `at` is when each tool
 * call started (seconds), and the script is what the compiler made of those two runs, shortened.
 */
export interface Step {
  tool: string;
  target: string;
  /** What the edit put in, split around the value that differs between the runs. */
  wrote?: [before: string, after: string];
  at: number;
}

export interface Run {
  route: string;
  seconds: number;
  steps: Step[];
}

const steps = (at: [number, number, number, number, number]): Step[] => [
  { tool: 'Read', target: 'src/routes.js', at: at[0] },
  { tool: 'Read', target: 'test/routes.test.js', at: at[1] },
  { tool: 'Edit', target: 'src/routes.js', wrote: ["path: '/", "'"], at: at[2] },
  { tool: 'Edit', target: 'test/routes.test.js', wrote: ["test('GET /", " answers'"], at: at[3] },
  { tool: 'PowerShell', target: 'node --test', at: at[4] },
];

export const RUNS: [Run, Run] = [
  { route: 'health', seconds: 7.7, steps: steps([1.4, 1.9, 3.9, 5.5, 6.3]) },
  { route: 'version', seconds: 9.1, steps: steps([1.7, 2.2, 4.1, 5.3, 7.1]) },
];

/** The third request, which neither recording had. */
export const HELD_OUT = 'status';

/** Median of the two runs above, from that eval's report. */
export const CLAUDE_TOKENS = 81_384;

export const request = (route: string): [string, string, string] => [
  'add a GET /',
  route,
  ` route to src/routes.js that returns { ok: true, route: '${route}' }, add a test for it to test/routes.test.js, and run the tests with node --test`,
];
