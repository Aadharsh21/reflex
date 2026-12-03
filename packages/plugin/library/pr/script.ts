import {
  LOG_FORMAT,
  parseCommit,
  parseDiff,
  parseLog,
  parseRemote,
  pathKind,
  reportFiles,
  summarizeDiff,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const TEMPLATES = [
  '.github/pull_request_template.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
  'docs/pull_request_template.md',
  'pull_request_template.md',
  'PULL_REQUEST_TEMPLATE.md',
  '.gitlab/merge_request_templates/Default.md',
];

export default defineReflex({
  name: 'pr',
  description:
    'Write the pull request title and description for this branch from its commits and diff, then push and open it (asks first)',
  aliases: ['pull-request', 'open-pr', 'create-pr', 'pr-description'],
  examples: [
    'open a pull request',
    'create a PR for this branch',
    'write the PR description',
    'make a pull request',
    'open a PR for this branch',
    'write the pull request description',
    { prompt: 'open a draft PR', params: { draft: true } },
    { prompt: 'write a PR description but do not open it', params: { open: false } },
  ],
  params: z.object({
    base: z
      .string()
      .optional()
      .describe('Branch to merge into (default: the repository default branch)'),
    title: z.string().optional().describe('Use this title'),
    draft: z.boolean().default(false).describe('Open as a draft'),
    open: z
      .boolean()
      .default(true)
      .describe('Push the branch and open the pull request with gh (asks first)'),
  }),
  effects: ['read', 'local-write', 'external'],
  requires: ['git'],
  output: z.object({ title: z.string(), body: z.string(), url: z.string().nullable() }),

  async run({ params, sh, fs, hole, step, log, abort }) {
    const where = await step('find the branches', async () => {
      const branch = (await sh`git rev-parse --abbrev-ref HEAD`.quiet()).stdout.trim();
      let base = params.base ?? '';
      if (!base) {
        const head = await sh`git symbolic-ref --short refs/remotes/origin/HEAD`.nothrow().quiet();
        base = head.exitCode === 0 ? head.stdout.trim() : '';
      }
      if (!base) {
        for (const c of [
          'origin/main',
          'origin/master',
          'main',
          'master',
          'origin/develop',
          'develop',
        ]) {
          if ((await sh`git rev-parse --verify --quiet ${c}`.nothrow().quiet()).exitCode === 0) {
            base = c;
            break;
          }
        }
      }
      const remote = await sh`git remote get-url origin`.nothrow().quiet();
      return { branch, base, remote: remote.exitCode === 0 ? remote.stdout.trim() : null };
    });
    if (!where.base) abort('Could not tell which branch this merges into; pass --base <branch>.');
    const baseName = where.base.replace(/^origin\//, '');
    if (where.branch === 'HEAD') abort('You are not on a branch (detached HEAD).');
    if (where.branch === baseName)
      abort(`You are on ${baseName}; make a branch for the change first.`);

    const commits = await step('read the branch commits', async () =>
      parseLog(
        (await sh`git log ${`${where.base}..HEAD`} --no-merges --format=${LOG_FORMAT}`.quiet())
          .stdout,
      ),
    );
    if (commits.length === 0) abort(`This branch has no commits that ${where.base} does not have.`);
    const files = parseDiff(
      await step(
        'read the branch diff',
        async () =>
          (
            await sh`git diff -M --no-color --no-ext-diff --unified=1 ${`${where.base}...HEAD`}`.quiet()
          ).stdout,
      ),
    );
    const dirty = (await sh`git status --porcelain`.quiet()).stdout.trim();
    if (dirty) log('Note: uncommitted changes are not part of the pull request.');

    let template: string | null = null;
    for (const t of TEMPLATES) if (await fs.exists(t)) template = await fs.read(t);

    const parsed = commits.map((c) => parseCommit(c));
    const closes = [
      ...new Set(
        parsed.flatMap((c) =>
          c.footers
            .filter((f) => /^(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)$/i.test(f.token))
            .map((f) => f.value),
        ),
      ),
    ];
    const changes = parsed
      .slice()
      .reverse()
      .map(
        (c) =>
          `- ${c.description.charAt(0).toUpperCase()}${c.description.slice(1)}${c.scope ? ` (${c.scope})` : ''}`,
      );
    const tests = files.filter((f) => pathKind(f.path) === 'test');

    let title = params.title ?? (commits.length === 1 ? commits[0]!.subject : '');
    let summary =
      commits.length === 1 ? commits[0]!.body.replace(/\n(?:[\w-]+: .*\n?)+$/, '').trim() : '';
    let how = 'no tokens';
    if (!title || (!summary && !template) || template) {
      const answer = await hole.extract(
        'pull request description',
        z.object({
          title: z.string().describe('At most 70 characters, says what the change does'),
          summary: z
            .string()
            .describe(
              template
                ? 'The template filled in, in Markdown'
                : '2 to 4 sentences: what changes for users or developers, and why',
            ),
        }),
        {
          input: {
            branch: where.branch,
            commits: commits.map((c) => (c.body ? `${c.subject}\n${c.body}` : c.subject)).reverse(),
            diff: summarizeDiff(files, { budget: 7000 }),
            ...(template ? { template } : {}),
          },
          instructions: template
            ? 'Fill in this pull request template for the change. Keep its headings and checkboxes; answer from the commits and diff only and leave unknowns as they are. Also give a title.'
            : 'Write a pull request title and a short summary: what changes and why. Plain language, no marketing, no lists of files.',
          maxOutputTokens: template ? 900 : 400,
        },
      );
      title = title || answer.title;
      summary = answer.summary.trim();
      how = 'written by AI from the commits and a compact diff';
    }

    const body = template
      ? [summary, closes.length ? `\n${closes.map((c) => `Closes ${c}`).join('\n')}` : '']
          .join('\n')
          .trim()
      : [
          '## Summary',
          '',
          summary || changes.join('\n'),
          ...(summary && commits.length > 1 ? ['', '## Changes', '', ...changes] : []),
          ...(tests.length
            ? [
                '',
                '## Tests',
                '',
                ...tests.map(
                  (t) => `- ${t.status === 'added' ? 'Added' : 'Updated'} \`${t.path}\``,
                ),
              ]
            : []),
          ...(closes.length ? ['', ...closes.map((c) => `Closes ${c}`)] : []),
        ].join('\n');
    for (const f of reportFiles('pr', `# ${title}\n\n${body}\n`)) await fs.write(f.path, f.content);
    await fs.write('.reflex/out/pr-body.md', `${body}\n`);
    log(`Title: ${title}`);
    log(body);
    log(`(${how}; saved to .reflex/out/pr.md)`);

    let url: string | null = null;
    const github = where.remote ? parseRemote(where.remote) : null;
    if (params.open) {
      if (!github || !/github/i.test(github.host)) {
        log(
          'Not opening it: the origin remote is not on GitHub. Paste the description above into your pull request.',
        );
        return { title, body, url };
      }
      const existing = await sh`gh pr view ${where.branch} --json url --jq .url`.nothrow().quiet();
      if (existing.exitCode === 0 && existing.stdout.trim()) {
        url = existing.stdout.trim();
        log(`A pull request is already open: ${url}`);
        return { title, body, url };
      }
      url = await step.external(`push ${where.branch} and open the pull request`, async () => {
        const upstream = await sh`git rev-parse --abbrev-ref --symbolic-full-name @{u}`
          .nothrow()
          .quiet();
        await (upstream.exitCode === 0 ? sh`git push -q` : sh`git push -q -u origin HEAD`);
        const created =
          await sh`gh pr create --base ${baseName} --head ${where.branch} --title ${title} --body-file .reflex/out/pr-body.md ${params.draft ? ['--draft'] : []}`;
        return created.stdout.trim().split('\n').pop() ?? '';
      });
      log(`Opened ${url}`);
    }
    return { title, body, url };
  },
});
