import { defineReflex, z } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: 'sync',
  description:
    'Bring this branch up to date with the default branch (fetch, then rebase or merge), and list any conflicts',
  aliases: ['sync-main', 'update-branch', 'rebase-main'],
  examples: [
    'sync with main',
    'update my branch with main',
    'rebase on main',
    'pull the latest main into my branch',
    'get the latest changes',
    { prompt: 'merge main into my branch', params: { strategy: 'merge' } },
    { prompt: 'rebase onto the latest master', params: { strategy: 'rebase' } },
  ],
  params: z.object({
    strategy: z
      .enum(['auto', 'rebase', 'merge'])
      .default('auto')
      .describe(
        'auto: your pull.rebase setting, else rebase a branch nobody else has, merge a pushed one',
      ),
    base: z.string().optional().describe('Branch to sync with (default: the default branch)'),
  }),
  effects: ['read', 'local-write'],
  requires: ['git'],
  output: z.object({
    branch: z.string(),
    base: z.string(),
    incoming: z.number(),
    conflicts: z.array(z.string()),
  }),

  async run({ params, sh, step, log, abort }) {
    const info = await step('fetch and find the branches', async () => {
      const hasOrigin = (await sh`git remote get-url origin`.nothrow().quiet()).exitCode === 0;
      if (hasOrigin) await sh`git fetch -q --prune origin`;
      const branch = (await sh`git rev-parse --abbrev-ref HEAD`.quiet()).stdout.trim();
      let base = params.base
        ? hasOrigin && !params.base.includes('/')
          ? `origin/${params.base}`
          : params.base
        : '';
      if (!base && hasOrigin) {
        const head = await sh`git symbolic-ref --short refs/remotes/origin/HEAD`.nothrow().quiet();
        if (head.exitCode === 0) base = head.stdout.trim();
      }
      if (!base) {
        for (const c of ['origin/main', 'origin/master', 'main', 'master'])
          if ((await sh`git rev-parse --verify --quiet ${c}`.nothrow().quiet()).exitCode === 0) {
            base = c;
            break;
          }
      }
      const upstream = await sh`git rev-parse --abbrev-ref --symbolic-full-name @{u}`
        .nothrow()
        .quiet();
      const pullRebase = (await sh`git config --get pull.rebase`.nothrow().quiet()).stdout.trim();
      return {
        hasOrigin,
        branch,
        base,
        upstream: upstream.exitCode === 0 ? upstream.stdout.trim() : null,
        pullRebase,
      };
    });
    if (info.branch === 'HEAD') abort('You are not on a branch (detached HEAD).');
    if (!info.base) abort('Could not find the default branch; pass --base <branch>.');
    const baseShort = info.base.replace(/^origin\//, '');

    const incoming = Number(
      (await sh`git rev-list --count ${`HEAD..${info.base}`}`.quiet()).stdout.trim(),
    );
    const outgoing = Number(
      (await sh`git rev-list --count ${`${info.base}..HEAD`}`.quiet()).stdout.trim(),
    );

    if (info.branch === baseShort) {
      if (incoming === 0) {
        log(`${info.branch} is up to date with ${info.base}.`);
        return { branch: info.branch, base: info.base, incoming: 0, conflicts: [] };
      }
      const ff = await step(
        `fast-forward ${info.branch}`,
        async () =>
          (await sh`git merge -q --ff-only --autostash ${info.base}`.nothrow().quiet()).exitCode,
      );
      if (ff !== 0)
        abort(
          `${info.branch} has ${outgoing} commit${outgoing === 1 ? '' : 's'} that ${info.base} does not, so it cannot fast-forward. Rebase or merge it on purpose.`,
        );
      log(`Fast-forwarded ${info.branch} by ${incoming} commit${incoming === 1 ? '' : 's'}.`);
      return { branch: info.branch, base: info.base, incoming, conflicts: [] };
    }
    if (incoming === 0) {
      log(`${info.branch} already has everything from ${info.base}.`);
      return { branch: info.branch, base: info.base, incoming: 0, conflicts: [] };
    }

    // Rewriting a branch others may have pulled needs a force push; merge it unless told otherwise.
    const strategy =
      params.strategy !== 'auto'
        ? params.strategy
        : info.pullRebase === 'true' ||
            info.pullRebase === 'merges' ||
            info.pullRebase === 'interactive'
          ? 'rebase'
          : info.pullRebase === 'false'
            ? 'merge'
            : info.upstream
              ? 'merge'
              : 'rebase';
    const r = await step(`${strategy} onto ${info.base}`, async () => {
      const out =
        strategy === 'rebase'
          ? await sh`git rebase --autostash ${info.base}`.nothrow().quiet()
          : await sh`git merge --autostash --no-edit ${info.base}`.nothrow().quiet();
      const conflicts = (await sh`git diff --name-only --diff-filter=U`.nothrow().quiet()).stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      return { code: out.exitCode, conflicts, output: `${out.stdout}\n${out.stderr}`.trim() };
    });
    if (r.conflicts.length) {
      const next =
        strategy === 'rebase'
          ? 'Fix them, `git add` each file, then `git rebase --continue` (or `git rebase --abort` to go back).'
          : 'Fix them, `git add` each file, then `git commit` (or `git merge --abort` to go back).';
      abort(
        `${r.conflicts.length} file${r.conflicts.length === 1 ? ' conflicts' : 's conflict'} with ${info.base}: ${r.conflicts.join(', ')}. ${next}`,
      );
    }
    if (r.code !== 0)
      abort(`git ${strategy} failed:\n${r.output.split('\n').slice(-8).join('\n')}`);
    log(
      strategy === 'rebase'
        ? `Rebased ${info.branch} onto ${info.base}: ${incoming} new commit${incoming === 1 ? '' : 's'} underneath your ${outgoing}.${info.upstream ? ' The branch was pushed before, so the next push needs --force-with-lease.' : ''}`
        : `Merged ${incoming} commit${incoming === 1 ? '' : 's'} from ${info.base} into ${info.branch}.`,
    );
    return { branch: info.branch, base: info.base, incoming, conflicts: [] };
  },
});
