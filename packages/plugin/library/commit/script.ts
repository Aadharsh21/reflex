import {
  commitStyle,
  type DiffFile,
  type HistoryCommit,
  parseDiff,
  parseStatusZ,
  pathKind,
  scopeFromPaths,
  summarizeDiff,
  typeFromPaths,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const TYPES = [
  'feat',
  'fix',
  'refactor',
  'perf',
  'docs',
  'test',
  'build',
  'ci',
  'chore',
  'style',
  'revert',
] as const;

/** Files that should not go into a commit unless staged on purpose. */
const SECRET =
  /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$|dist$|defaults$)[\w.-]+)?|id_(?:rsa|dsa|ecdsa|ed25519)|[\w.-]*credentials[\w.-]*\.json|\.npmrc|\.pypirc|\.netrc)$|\.(?:pem|key|p12|pfx|keystore|jks|ppk)$/i;
const BIG = 10 * 1024 * 1024;

/** Dependency changes in a manifest diff: `"name": "^1.0.0"` going from one version to another. */
function dependencyBumps(
  files: DiffFile[],
): { name: string; from: string | null; to: string | null }[] | null {
  const manifests = files.filter((f) => pathKind(f.path) !== 'lock');
  if (manifests.length === 0 || !manifests.every((f) => /(?:^|\/)package\.json$/.test(f.path)))
    return null;
  const changes = new Map<string, { from: string | null; to: string | null }>();
  for (const f of manifests)
    for (const h of f.hunks)
      for (const l of h.lines) {
        if (l[0] !== '+' && l[0] !== '-') continue;
        const m = /^\s*"(@?[\w./-]+)":\s*"([^"]+)",?\s*$/.exec(l.slice(1));
        if (!m || ['version', 'name', 'main', 'type', 'description'].includes(m[1]!)) return null;
        const c = changes.get(m[1]!) ?? { from: null, to: null };
        if (l[0] === '-') c.from = m[2]!;
        else c.to = m[2]!;
        changes.set(m[1]!, c);
      }
  return changes.size ? [...changes].map(([name, c]) => ({ name, ...c })) : null;
}

function wrap(text: string, width = 72): string {
  return text
    .split('\n')
    .map((para) => {
      if (/^\s*[-*]\s/.test(para) || para.length <= width) return para;
      const out: string[] = [];
      let line = '';
      for (const word of para.split(/\s+/)) {
        if (line && line.length + 1 + word.length > width) {
          out.push(line);
          line = word;
        } else line = line ? `${line} ${word}` : word;
      }
      if (line) out.push(line);
      return out.join('\n');
    })
    .join('\n');
}

export default defineReflex({
  name: 'commit',
  description:
    'Commit my changes with a message in the repository’s own style, written from a compact summary of the diff',
  aliases: ['commit-changes', 'git-commit'],
  examples: [
    'commit my changes',
    'commit this',
    'commit everything',
    'write a commit message and commit',
    'commit the staged changes',
    'make a commit',
    'commit my current work',
    'commit what I have so far',
    { prompt: 'commit and push', params: { push: true } },
    { prompt: 'commit with message "fix typo"', params: { message: 'fix typo' } },
  ],
  params: z.object({
    message: z.string().optional().describe('Use this message instead of writing one'),
    stage: z
      .enum(['auto', 'staged', 'all'])
      .default('auto')
      .describe('auto: what is staged, or every change when nothing is'),
    type: z.enum(TYPES).optional().describe('Conventional commit type to use'),
    scope: z.string().optional().describe('Conventional commit scope to use'),
    push: z.boolean().default(false).describe('Push after committing'),
  }),
  effects: ['read', 'local-write', 'external'],
  requires: ['git'],
  output: z.object({ commit: z.string(), message: z.string(), files: z.number() }),

  async run({ params, sh, fs, hole, step, log, abort }) {
    const status = await step('look at the changes', async () =>
      parseStatusZ((await sh`git status --porcelain=v1 -z --untracked-files=all`.quiet()).stdout),
    );
    const conflicts = status.filter(
      (e) =>
        e.index === 'U' ||
        e.worktree === 'U' ||
        (e.index === 'A' && e.worktree === 'A') ||
        (e.index === 'D' && e.worktree === 'D'),
    );
    if (conflicts.length)
      abort(`Resolve the merge conflicts first: ${conflicts.map((e) => e.path).join(', ')}`);
    const staged = status.filter((e) => e.index !== ' ' && e.index !== '?');
    if (status.length === 0) abort('Nothing to commit: the working tree is clean.');
    const mode = params.stage === 'auto' ? (staged.length ? 'staged' : 'all') : params.stage;
    if (mode === 'staged' && staged.length === 0)
      abort('Nothing is staged. Stage files first, or run with --stage all.');

    if (mode === 'all') {
      const skipped = await step('stage every change', async () => {
        const skip: string[] = [];
        for (const e of status) {
          if (e.index !== '?' && e.index !== ' ') continue; // already staged on purpose
          if (SECRET.test(e.path)) skip.push(`${e.path} (looks like a secret)`);
          else if (e.worktree !== 'D' && ((await fs.stat(e.path))?.size ?? 0) > BIG)
            skip.push(`${e.path} (over 10 MB)`);
        }
        await sh`git add -A`.quiet();
        const paths = skip.map((s) => s.replace(/ \(.*\)$/, ''));
        if (paths.length) {
          const reset = await sh`git reset -q -- ${paths}`.nothrow().quiet();
          if (reset.exitCode !== 0) await sh`git rm -q --cached -- ${paths}`.nothrow().quiet();
        }
        return skip;
      });
      if (skipped.length)
        log(`Left out: ${skipped.join(', ')}. Stage them yourself if they belong in the commit.`);
    }

    const diff = await step('read the staged diff', async () => {
      const text = (await sh`git diff --cached -M --no-color --no-ext-diff --unified=1`.quiet())
        .stdout;
      const ws = await sh`git diff --cached -w --no-ext-diff --quiet`.nothrow().quiet();
      return { text, whitespaceOnly: ws.exitCode === 0 };
    });
    const files = parseDiff(diff.text);
    if (files.length === 0) abort('Nothing ended up staged (everything was left out).');
    const paths = files.map((f) => f.path);

    const history = await step('learn the commit style', async () => {
      const r = await sh`git log -n 200 --no-merges --format=%x1e%s --name-only`.nothrow().quiet();
      return r.stdout
        .split('\x1e')
        .filter((c) => c.trim())
        .map((c): HistoryCommit => {
          const [subject, ...rest] = c.split('\n');
          return { subject: subject ?? '', files: rest.map((x) => x.trim()).filter(Boolean) };
        });
    });
    const style = commitStyle(history);
    // A new repository has no style yet: use Conventional Commits.
    const conventional = history.length < 5 || style.conventional >= 0.5;
    const lower = history.length < 5 ? true : style.lowercase >= 0.5;

    let message = params.message?.trim() ?? '';
    let how = 'your message';
    if (!message) {
      const type = params.type ?? typeFromPaths(paths, diff.whitespaceOnly);
      const scope =
        params.scope ??
        (style.scoped >= 0.3 || history.length < 5 ? scopeFromPaths(paths, history) : null);
      const head = (t: string) => (conventional ? `${t}${scope ? `(${scope})` : ''}: ` : '');
      const cased = (s: string) => {
        const t = s.trim().replace(/\.+$/, '');
        return lower || conventional
          ? t.charAt(0).toLowerCase() + t.slice(1)
          : t.charAt(0).toUpperCase() + t.slice(1);
      };
      const bumps = dependencyBumps(files);
      if (diff.whitespaceOnly) {
        message = `${head('style')}${cased(`format ${files.length === 1 ? files[0]!.path : `${files.length} files`}`)}`;
        how = 'written from the diff, no tokens';
      } else if (bumps && bumps.length <= 3 && bumps.every((b) => b.from && b.to)) {
        const what = bumps.map((b) => `${b.name} from ${b.from} to ${b.to}`).join(', ');
        message = `${conventional ? `build(deps): ` : ''}${cased(`bump ${what}`)}`;
        how = 'written from the diff, no tokens';
      } else {
        const answer = await hole.extract(
          'commit message',
          z.object({
            type: z.enum(TYPES),
            subject: z
              .string()
              .describe('Imperative, specific, at most 60 characters, no trailing period'),
            body: z
              .string()
              .describe(
                'Why the change was made, if not obvious from the subject; empty otherwise',
              ),
          }),
          {
            input: {
              diff: summarizeDiff(files, { budget: 6000 }),
              typeHint: type,
              recentSubjects: style.examples,
            },
            instructions:
              'Write the commit message for this staged change. The subject says what changed in the imperative mood ("add", "fix", not "added"); be specific about the behavior, not the files. Use the type hint if given. Leave the body empty unless the reason is not obvious; then 1 to 3 short sentences. Match the tone of the recent subjects.',
            maxOutputTokens: 300,
          },
        );
        const t = type ?? answer.type;
        message = `${head(t)}${cased(answer.subject)}`;
        const body = answer.body.trim();
        if (body) message += `\n\n${wrap(body)}`;
        how = 'written by AI from a compact diff summary';
      }
    }

    const r = await step('commit', async () => {
      const out = await sh.with({ input: `${message}\n` })`git commit -q -F -`.nothrow().quiet();
      return { code: out.exitCode, output: `${out.stdout}\n${out.stderr}`.trim() };
    });
    if (r.code !== 0)
      abort(
        `git commit failed (a hook may have stopped it):\n${r.output.split('\n').slice(-12).join('\n')}`,
      );
    const sha = (await sh`git rev-parse --short HEAD`.quiet()).stdout.trim();
    log(`Committed ${sha}: ${message.split('\n')[0]}`);
    log(
      `${files.length} file${files.length === 1 ? '' : 's'}, +${files.reduce((a, f) => a + f.added, 0)} -${files.reduce((a, f) => a + f.removed, 0)} (${how})`,
    );

    if (params.push) {
      await step.external('push', async () => {
        const upstream = await sh`git rev-parse --abbrev-ref --symbolic-full-name @{u}`
          .nothrow()
          .quiet();
        if (upstream.exitCode === 0) await sh`git push -q`;
        else await sh`git push -q -u origin HEAD`;
      });
      log('Pushed.');
    }
    return { commit: sha, message, files: files.length };
  },
});
