import {
  LOG_FORMAT,
  type LogCommit,
  parseCommit,
  parseLog,
  reportFiles,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const GROUPS: [string, (t: string | null) => boolean][] = [
  ['Features', (t) => t === 'feat'],
  ['Fixes', (t) => t === 'fix'],
  ['Performance', (t) => t === 'perf'],
  ['Refactoring', (t) => t === 'refactor'],
  ['Docs', (t) => t === 'docs'],
  ['Tests', (t) => t === 'test' || t === 'tests'],
  ['Other', () => true],
];

const pad = (n: number) => String(n).padStart(2, '0');
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Start of the window: midnight local time `back` days ago, or of the previous workday. */
function windowStart(now: Date, period: string): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (period === 'today') return d;
  if (period === 'week') return new Date(d.getTime() - 6 * 86_400_000);
  if (period === 'month') return new Date(d.getTime() - 29 * 86_400_000);
  // yesterday, or (auto) the previous workday: on Monday that is Friday.
  const back =
    period === 'auto' && d.getDay() === 1 ? 3 : period === 'auto' && d.getDay() === 0 ? 2 : 1;
  return new Date(d.getTime() - back * 86_400_000);
}

export default defineReflex({
  name: 'standup',
  description:
    'Summarize what I worked on: my commits since the last workday (or a week or month), grouped by day and kind, plus work in progress',
  aliases: ['what-did-i-do', 'work-summary', 'weekly-report', 'daily-update'],
  examples: [
    'what did I do yesterday',
    'write my standup update',
    'summarize my work this week',
    'what did I work on',
    { prompt: 'weekly report of my commits', params: { period: 'week' } },
    { prompt: 'what did I work on last week', params: { period: 'week' } },
    { prompt: 'what did I get done this month', params: { period: 'month' } },
    { prompt: 'what did I do today', params: { period: 'today' } },
  ],
  params: z.object({
    period: z
      .enum(['auto', 'today', 'yesterday', 'week', 'month'])
      .default('auto')
      .describe('auto: since the start of the previous workday'),
    author: z.string().optional().describe('Whose commits (default: your git user.email)'),
    repos: z
      .string()
      .optional()
      .describe('A folder of repositories to include too (searched two levels deep)'),
  }),
  effects: ['read', 'local-write'],
  output: z.object({ commits: z.number(), text: z.string() }),

  async run({ params, sh, fs, step, log, env, abort }) {
    const start = windowStart(env.now(), params.period);
    const until = params.period === 'yesterday' ? windowStart(env.now(), 'today') : null;
    const inRepo = (await sh`git rev-parse --is-inside-work-tree`.nothrow().quiet()).exitCode === 0;
    const me =
      params.author ?? (await sh`git config user.email`.nothrow().quiet()).stdout.trim() ?? '';
    if (!me) abort('Set your git user.email (or pass --author) so I know which commits are yours.');

    const repos: { name: string; dir: string }[] = [];
    if (inRepo) {
      const root = (await sh`git rev-parse --show-toplevel`.quiet()).stdout.trim();
      repos.push({ name: root.split(/[\\/]/).pop() ?? 'repo', dir: root });
    }
    if (params.repos) {
      const top =
        params.repos.startsWith('/') || /^[A-Za-z]:[\\/]/.test(params.repos)
          ? params.repos
          : `${env.invokedFrom}/${params.repos}`;
      for (const a of await fs.list(top)) {
        if (!a.isDirectory) continue;
        const one = `${top}/${a.name}`;
        if (await fs.exists(`${one}/.git`)) repos.push({ name: a.name, dir: one });
        else
          for (const b of await fs.list(one).catch(() => []))
            if (b.isDirectory && (await fs.exists(`${one}/${b.name}/.git`)))
              repos.push({ name: `${a.name}/${b.name}`, dir: `${one}/${b.name}` });
      }
    }
    if (repos.length === 0)
      abort('Run this inside a git repository, or pass --repos <folder of repositories>.');

    const found = await step('read your commits', async () => {
      const out: { repo: string; commits: LogCommit[]; wip: string | null }[] = [];
      for (const r of repos) {
        const g = sh.with({ cwd: r.dir });
        const args = [
          `--since=${start.toISOString()}`,
          ...(until ? [`--until=${until.toISOString()}`] : []),
          `--author=${me}`,
        ];
        const log = await g`git log --all --no-merges ${args} --format=${LOG_FORMAT}`
          .nothrow()
          .quiet();
        const commits = log.exitCode === 0 ? parseLog(log.stdout) : [];
        const status = (await g`git status --porcelain`.nothrow().quiet()).stdout.trim();
        const branch = (await g`git rev-parse --abbrev-ref HEAD`.nothrow().quiet()).stdout.trim();
        const wip = status
          ? `${status.split('\n').length} uncommitted file${status.split('\n').length === 1 ? '' : 's'} on ${branch}`
          : null;
        if (commits.length || wip) out.push({ repo: r.name, commits, wip });
      }
      return out;
    });

    const total = found.reduce((a, r) => a + r.commits.length, 0);
    const lines: string[] = [];
    const label =
      params.period === 'auto'
        ? `since ${day(start)}`
        : params.period === 'week'
          ? 'in the last 7 days'
          : params.period === 'month'
            ? 'in the last 30 days'
            : params.period;
    lines.push(
      `${total} commit${total === 1 ? '' : 's'} ${label}${repos.length > 1 ? ` across ${found.filter((r) => r.commits.length).length} repositories` : ''}`,
    );
    for (const r of found) {
      if (repos.length > 1) lines.push('', `## ${r.repo}`);
      const byDay = new Map<string, LogCommit[]>();
      for (const c of r.commits) {
        const d = day(new Date(c.date));
        byDay.set(d, [...(byDay.get(d) ?? []), c]);
      }
      for (const [d, commits] of [...byDay].sort((a, b) => (a[0] < b[0] ? 1 : -1))) {
        const weekday = new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });
        lines.push('', `${weekday} ${d}`);
        const parsed = commits.map((c) => parseCommit(c)).reverse();
        const used = new Set<number>();
        for (const [title, test] of GROUPS) {
          const items = parsed
            .map((c, i) => ({ c, i }))
            .filter(({ c, i }) => !used.has(i) && test(c.type));
          if (!items.length) continue;
          for (const { i } of items) used.add(i);
          const texts = [
            ...new Set(
              items.map(
                ({ c }) =>
                  `${c.description.charAt(0).toUpperCase()}${c.description.slice(1)}${c.scope ? ` (${c.scope})` : ''}`,
              ),
            ),
          ];
          lines.push(`- ${title}: ${texts.join('; ')}`);
        }
      }
      if (r.wip) lines.push('', `In progress: ${r.wip}`);
    }
    const text = lines.join('\n');
    log(text);
    if (inRepo) for (const f of reportFiles('standup', text)) await fs.write(f.path, f.content);
    return { commits: total, text };
  },
});
