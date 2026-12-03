import {
  areaOf,
  diffDeps,
  isManifest,
  LOG_FORMAT,
  parseCatFileBatch,
  parseCommit,
  parseLog,
  pathKind,
  readDeps,
  reportFiles,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const STATE = '.reflex/out/catch-up.json';
const MAX_COMMITS = 2000;

/** "3 days", "2 weeks", "yesterday", "2026-11-20": a date git understands; null for a ref. */
export function sinceDate(text: string, now: Date): string | null {
  const t = text.trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t;
  if (t === 'yesterday') return new Date(now.getTime() - 86_400_000).toISOString();
  if (t === 'today') {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }
  const m = /^(?:last\s+)?(\d+)?\s*(hour|day|week|month)s?(?:\s+ago)?$/.exec(t);
  if (!m) return null;
  const n = Number(m[1] ?? 1);
  const ms = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 }[
    m[2] as 'hour'
  ];
  return new Date(now.getTime() - n * ms).toISOString();
}

/**
 * Dependency changes, one line per change. A change made in many manifests at once (a monorepo
 * bumping one package everywhere) is one line with a count, not one line per manifest.
 */
export function dependencyLines(
  deps: { manifest: string; added: string[]; removed: string[]; changed: string[] }[],
  max = 25,
): string[] {
  const where = new Map<string, string[]>();
  for (const d of deps)
    for (const [verb, list] of [
      ['added', d.added],
      ['removed', d.removed],
      ['changed', d.changed],
    ] as const)
      for (const x of list)
        where.set(`${verb} ${x}`, [...(where.get(`${verb} ${x}`) ?? []), d.manifest]);
  const lines = [...where]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([change, ms]) => `- ${change} (${ms.length === 1 ? ms[0] : `${ms.length} manifests`})`);
  return lines.length > max ? [...lines.slice(0, max), `- …and ${lines.length - max} more`] : lines;
}

/** Pull request number and title from a merge or squash commit. */
export function pullRequestOf(
  subject: string,
  body: string,
): { number: number; title: string } | null {
  const merge = /^Merge pull request #(\d+) from \S+/.exec(subject);
  if (merge) return { number: Number(merge[1]), title: body.split('\n')[0]?.trim() || subject };
  const squash = /^(.*\S)\s+\(#(\d+)\)$/.exec(subject);
  if (squash) return { number: Number(squash[2]), title: squash[1]! };
  const mr =
    /^Merge branch '[^']+' into [^\n]+/.test(subject) && /See merge request [^!]*!(\d+)/.exec(body);
  if (mr) return { number: Number(mr[1]), title: body.split('\n')[0]?.trim() ?? subject };
  return null;
}

export default defineReflex({
  name: 'catch-up',
  description:
    'Catch up on what changed in the repo since I last looked: new commits on the main branch by area and person, merged pull requests, features, fixes, breaking changes, new tags and dependency changes',
  aliases: ['whats-new', 'what-changed', 'recent-changes', 'repo-news'],
  examples: [
    'catch me up on this repo',
    'what changed since I was away',
    'what did the team merge this week',
    "what's new on main",
    'what changed since v1.2.0',
  ],
  params: z.object({
    since: z
      .string()
      .optional()
      .describe(
        'A tag, commit, or time like "3 days" or 2026-11-20 (default: since the last catch-up, or 7 days)',
      ),
    branch: z.string().optional().describe('Branch to read (default: the remote default branch)'),
    fetch: z.boolean().default(true).describe('Fetch from origin first'),
  }),
  requires: ['git'],
  effects: ['read', 'local-write'],
  output: z.object({
    commits: z.number(),
    authors: z.number(),
    pullRequests: z.number(),
    from: z.string(),
    to: z.string(),
    notPulled: z.number(),
  }),

  async run({ params, sh, fs, step, log, env, abort }) {
    const git = sh.as('read');
    const ok = async (ref: string) =>
      (await git`git rev-parse --verify --quiet ${`${ref}^{commit}`}`.nothrow().quiet())
        .exitCode === 0;

    const target = await step('fetch and find the branch', async () => {
      const hasOrigin = (await git`git remote get-url origin`.nothrow().quiet()).exitCode === 0;
      if (hasOrigin && params.fetch) await git`git fetch -q --prune --tags origin`.nothrow();
      if (params.branch) {
        for (const c of hasOrigin && !params.branch.includes('/')
          ? [`origin/${params.branch}`, params.branch]
          : [params.branch])
          if (await ok(c)) return c;
        abort(`Branch ${params.branch} not found.`);
      }
      if (hasOrigin) {
        const head = await git`git symbolic-ref --short refs/remotes/origin/HEAD`.nothrow().quiet();
        if (head.exitCode === 0 && (await ok(head.stdout.trim()))) return head.stdout.trim();
      }
      for (const c of ['origin/main', 'origin/master', 'main', 'master']) if (await ok(c)) return c;
      return 'HEAD';
    });
    const targetSha = (await git`git rev-parse ${target}`.quiet()).stdout.trim();

    const base = await step('pick the starting point', async () => {
      const saved = await (async () => {
        try {
          return JSON.parse(await fs.read(STATE)) as { lastSeen?: Record<string, string> };
        } catch {
          return {};
        }
      })();
      const now = env.now();
      const isAncestor = async (sha: string) =>
        (await git`git merge-base --is-ancestor ${sha} ${targetSha}`.nothrow().quiet()).exitCode ===
        0;
      if (params.since) {
        const date = sinceDate(params.since, now);
        if (date === null) {
          if (!(await ok(params.since)))
            abort(`"${params.since}" is not a tag, commit or time like "3 days".`);
          const sha = (
            await git`git rev-parse ${`${params.since}^{commit}`}`.quiet()
          ).stdout.trim();
          return { sha, label: params.since };
        }
        const sha = (
          await git`git rev-list -1 ${`--before=${date}`} ${targetSha}`.nothrow().quiet()
        ).stdout.trim();
        return {
          sha: sha || null,
          label: /^(?:\d{4}-|yesterday$|today$)/i.test(params.since.trim())
            ? `since ${params.since}`
            : `in the last ${params.since.replace(/^last\s+/i, '').replace(/\s+ago$/i, '')}`,
        };
      }
      const last = saved.lastSeen?.[target];
      if (last && (await ok(last)) && (await isAncestor(last)))
        return { sha: last, label: 'since your last catch-up' };
      const week = new Date(now.getTime() - 7 * 86_400_000).toISOString();
      const sha = (
        await git`git rev-list -1 ${`--before=${week}`} ${targetSha}`.nothrow().quiet()
      ).stdout.trim();
      return { sha: sha || null, label: 'in the last 7 days' };
    });
    const range = base.sha ? `${base.sha}..${targetSha}` : targetSha;

    const data = await step('read the new commits', async () => {
      const commits = parseLog(
        (
          await git`git log --no-merges -n ${String(MAX_COMMITS)} ${`--format=${LOG_FORMAT}`} --name-only ${range}`.quiet()
        ).stdout,
      );
      const firstParent = parseLog(
        (
          await git`git log --first-parent -n ${String(MAX_COMMITS)} ${`--format=${LOG_FORMAT}`} ${range}`.quiet()
        ).stdout,
      );
      const tags = base.sha
        ? (
            await git`git tag --merged ${targetSha} --no-merged ${base.sha} --sort=-creatordate`
              .nothrow()
              .quiet()
          ).stdout
            .split('\n')
            .filter(Boolean)
        : [];
      const status = base.sha
        ? (await git`git diff --name-status --no-renames ${base.sha} ${targetSha}`.quiet()).stdout
        : '';
      const added: string[] = [];
      const deleted: string[] = [];
      const touched: string[] = [];
      for (const line of status.split('\n')) {
        const [k, p] = line.split('\t');
        if (!k || !p) continue;
        touched.push(p);
        if (k === 'A') added.push(p);
        else if (k === 'D') deleted.push(p);
      }
      const deps: { manifest: string; added: string[]; removed: string[]; changed: string[] }[] =
        [];
      // One git process for every manifest at both ends (a monorepo has dozens).
      const manifests = touched.filter(isManifest).slice(0, 200);
      const contents = manifests.length
        ? parseCatFileBatch(
            (
              await git.with({
                input: `${manifests.flatMap((m) => [`${base.sha}:${m}`, `${targetSha}:${m}`]).join('\n')}\n`,
              })`git cat-file --batch`
                .nothrow()
                .quiet()
            ).stdout,
          )
        : [];
      manifests.forEach((m, k) => {
        const before = contents[2 * k];
        const after = contents[2 * k + 1];
        const d = diffDeps(
          (before ? readDeps(m, before) : null) ?? new Map<string, string>(),
          (after ? readDeps(m, after) : null) ?? new Map<string, string>(),
        );
        if (d.added.length + d.removed.length + d.changed.length === 0) return;
        deps.push({
          manifest: m,
          added: d.added.map((x) => `${x.name} ${x.to}`),
          removed: d.removed.map((x) => x.name),
          changed: d.changed.map((x) => `${x.name} ${x.from} → ${x.to}`),
        });
      });
      const branch = (await git`git rev-parse --abbrev-ref HEAD`.nothrow().quiet()).stdout.trim();
      const tracks = (
        await git`git rev-parse --abbrev-ref --symbolic-full-name @{u}`.nothrow().quiet()
      ).stdout.trim();
      const notPulled =
        target !== 'HEAD' && (tracks === target || branch === target.replace(/^origin\//, ''))
          ? Number(
              (
                await git`git rev-list --count ${`HEAD..${targetSha}`}`.nothrow().quiet()
              ).stdout.trim() || 0,
            )
          : 0;
      return { commits, firstParent, tags, added, deleted, deps, notPulled, branch };
    });

    // ---- summarize ------------------------------------------------------------------------
    const parsed = data.commits.map((c) => ({ ...parseCommit(c), files: c.files }));
    const authors = new Map<string, number>();
    for (const c of parsed) authors.set(c.author ?? '?', (authors.get(c.author ?? '?') ?? 0) + 1);
    const areas = new Map<string, { commits: number; files: Set<string>; people: Set<string> }>();
    for (const c of parsed) {
      const seen = new Set<string>();
      for (const f of c.files) {
        const a = areaOf(f);
        const e = areas.get(a) ?? { commits: 0, files: new Set(), people: new Set() };
        e.files.add(f);
        e.people.add(c.author ?? '?');
        if (!seen.has(a)) e.commits++;
        seen.add(a);
        areas.set(a, e);
      }
    }
    const prs = data.firstParent
      .map((c) => ({
        pr: pullRequestOf(c.subject, c.body),
        author: c.author,
        merge: /^Merge /.test(c.subject),
      }))
      .filter((x) => x.pr);
    const breaking = parsed.filter((c) => c.breaking);
    const feats = parsed.filter((c) => c.type === 'feat' && !c.breaking);
    const fixes = parsed.filter((c) => c.type === 'fix' || c.type === 'perf');
    const conventional = parsed.filter((c) => c.type).length >= parsed.length / 2;
    const line = (c: (typeof parsed)[number]) =>
      `${c.scope ? `${c.scope}: ` : ''}${c.description} (${c.hash.slice(0, 7)}, ${c.author})`;
    const ci = [...new Set(parsed.flatMap((c) => c.files).filter((f) => pathKind(f) === 'ci'))];
    const span = parsed.length
      ? `${(parsed[parsed.length - 1]!.date ?? '').slice(0, 10)} to ${(parsed[0]!.date ?? '').slice(0, 10)}`
      : '';

    const md: string[] = [`# Catch-up: ${target}`, ''];
    if (!parsed.length) md.push(`Nothing new on ${target} ${base.label}.`);
    else {
      md.push(
        `${parsed.length} commit${parsed.length === 1 ? '' : 's'} by ${authors.size} ${authors.size === 1 ? 'person' : 'people'} on ${target} ${base.label} (${span})${prs.length ? `, ${prs.length} pull request${prs.length === 1 ? '' : 's'} merged` : ''}.`,
      );
      if (data.notPulled)
        md.push(
          `Your local ${data.branch} is ${data.notPulled} commit${data.notPulled === 1 ? '' : 's'} behind: run \`git pull\` (or \`rfx run sync\`).`,
        );
      if (breaking.length)
        md.push(
          '',
          '## Breaking changes',
          '',
          ...breaking.map(
            (c) => `- ${c.breakingNote ?? c.description} (${c.hash.slice(0, 7)}, ${c.author})`,
          ),
        );
      // Squash-merged pull requests already appear as commits below (with their number), so in a
      // Conventional Commits repo only merge-commit pull requests get their own list.
      const listed = conventional ? prs.filter((x) => x.merge) : prs;
      if (listed.length)
        md.push(
          '',
          '## Merged pull requests',
          '',
          ...listed.slice(0, 40).map((x) => `- #${x.pr!.number} ${x.pr!.title} (${x.author})`),
          ...(listed.length > 40 ? [`- …and ${listed.length - 40} more`] : []),
        );
      if (conventional) {
        if (feats.length)
          md.push(
            '',
            '## Features',
            '',
            ...feats.slice(0, 30).map((c) => `- ${line(c)}`),
            ...(feats.length > 30 ? [`- …and ${feats.length - 30} more`] : []),
          );
        if (fixes.length)
          md.push(
            '',
            '## Fixes',
            '',
            ...fixes.slice(0, 30).map((c) => `- ${line(c)}`),
            ...(fixes.length > 30 ? [`- …and ${fixes.length - 30} more`] : []),
          );
        const others = new Map<string, number>();
        for (const c of parsed)
          if (!c.breaking && !['feat', 'fix', 'perf'].includes(c.type ?? ''))
            others.set(c.type ?? 'other', (others.get(c.type ?? 'other') ?? 0) + 1);
        if (others.size)
          md.push(
            '',
            `Also: ${[...others]
              .sort((a, b) => b[1] - a[1])
              .map(([t, n]) => `${n} ${t}`)
              .join(', ')}.`,
          );
      } else
        md.push(
          '',
          '## Commits',
          '',
          ...parsed.slice(0, 30).map((c) => `- ${c.subject} (${c.hash.slice(0, 7)}, ${c.author})`),
          ...(parsed.length > 30 ? [`- …and ${parsed.length - 30} more`] : []),
        );
      md.push(
        '',
        '## By area',
        '',
        ...[...areas]
          .sort((a, b) => b[1].commits - a[1].commits)
          .slice(0, 15)
          .map(
            ([a, e]) =>
              `- ${a}: ${e.commits} commit${e.commits === 1 ? '' : 's'}, ${e.files.size} file${e.files.size === 1 ? '' : 's'} (${[...e.people].slice(0, 3).join(', ')}${e.people.size > 3 ? ', …' : ''})`,
          ),
        '',
        '## By person',
        '',
        ...[...authors]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 15)
          .map(([a, n]) => `- ${a}: ${n}`),
      );
      if (data.tags.length)
        md.push('', '## New tags', '', `- ${data.tags.slice(0, 10).join(', ')}`);
      if (data.deps.length)
        md.push(
          '',
          '## Dependencies',
          '',
          ...dependencyLines(data.deps),
          '',
          'Run your install command (`rfx run context` lists it) to pick these up.',
        );
      if (data.added.length || data.deleted.length || ci.length)
        md.push(
          '',
          '## Files',
          '',
          ...(data.added.length
            ? [
                `- ${data.added.length} added: ${data.added.slice(0, 12).join(', ')}${data.added.length > 12 ? ', …' : ''}`,
              ]
            : []),
          ...(data.deleted.length
            ? [
                `- ${data.deleted.length} deleted: ${data.deleted.slice(0, 12).join(', ')}${data.deleted.length > 12 ? ', …' : ''}`,
              ]
            : []),
          ...(ci.length ? [`- CI changed: ${ci.join(', ')}`] : []),
        );
    }

    for (const f of reportFiles('catch-up', md.join('\n'))) await fs.write(f.path, f.content);
    const state = await (async () => {
      try {
        return JSON.parse(await fs.read(STATE)) as { lastSeen?: Record<string, string> };
      } catch {
        return {};
      }
    })();
    await fs.write(
      STATE,
      `${JSON.stringify({ ...state, lastSeen: { ...state.lastSeen, [target]: targetSha } }, null, 2)}\n`,
    );

    log(md.slice(2).join('\n'));
    log('Saved to .reflex/out/catch-up.md. Next time, catch-up starts from here.');
    return {
      commits: parsed.length,
      authors: authors.size,
      pullRequests: prs.length,
      from: base.sha?.slice(0, 7) ?? '(start)',
      to: targetSha.slice(0, 7),
      notPulled: data.notPulled,
    };
  },
});
