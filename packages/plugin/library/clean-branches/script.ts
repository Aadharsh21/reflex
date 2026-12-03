import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const PROTECTED =
  /^(?:main|master|develop|development|dev|trunk|staging|production|prod|release(?:\/.*)?|hotfix\/.*|gh-pages)$/;

export default defineReflex({
  name: 'clean-branches',
  description:
    'Delete local branches whose work is already in the default branch (merged or squash-merged), keeping the rest',
  aliases: ['prune-branches', 'delete-merged-branches', 'branch-cleanup'],
  examples: [
    'clean up my branches',
    'delete merged branches',
    'remove old local branches',
    'prune branches that were merged',
    'delete branches whose remote is gone',
    'delete my local branches that were merged',
  ],
  params: z.object({
    squashed: z
      .boolean()
      .default(true)
      .describe('Also delete branches that were squash-merged or rebased in'),
    keep: z.array(z.string()).default([]).describe('Branch names to keep'),
  }),
  effects: ['read', 'local-write'],
  requires: ['git'],
  output: z.object({
    deleted: z.array(z.object({ name: z.string(), sha: z.string(), why: z.string() })),
    kept: z.number(),
  }),

  async run({ params, sh, step, log }) {
    const ctx = await step('fetch and list branches', async () => {
      const hasOrigin = (await sh`git remote get-url origin`.nothrow().quiet()).exitCode === 0;
      if (hasOrigin) await sh`git fetch -q --prune origin`.nothrow();
      const current = (await sh`git rev-parse --abbrev-ref HEAD`.quiet()).stdout.trim();
      let base = '';
      const head = await sh`git symbolic-ref --short refs/remotes/origin/HEAD`.nothrow().quiet();
      if (head.exitCode === 0) base = head.stdout.trim();
      for (const c of ['origin/main', 'origin/master', 'main', 'master'])
        if (
          !base &&
          (await sh`git rev-parse --verify --quiet ${c}`.nothrow().quiet()).exitCode === 0
        )
          base = c;
      const refs = (
        await sh`git for-each-ref ${'--format=%(refname:short)%09%(objectname)%09%(upstream:track)'} refs/heads`.quiet()
      ).stdout
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [name, sha, track] = l.split('\t');
          return { name: name!, sha: sha!, gone: /\[gone\]/.test(track ?? '') };
        });
      return { current, base, refs };
    });
    if (!ctx.base) {
      log('Could not find the default branch, so nothing was deleted.');
      return { deleted: [], kept: 0 };
    }
    const baseShort = ctx.base.replace(/^origin\//, '');
    const candidates = ctx.refs.filter(
      (r) =>
        r.name !== ctx.current &&
        r.name !== baseShort &&
        !PROTECTED.test(r.name) &&
        !params.keep.includes(r.name),
    );

    const verdicts = await step('find branches already in the default branch', async () => {
      const merged = new Set(
        (await sh`git branch ${'--format=%(refname:short)'} --merged ${ctx.base}`.quiet()).stdout
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
      );
      const out: { name: string; sha: string; why: string | null }[] = [];
      for (const b of candidates) {
        if (merged.has(b.name)) {
          out.push({ ...b, why: 'merged' });
          continue;
        }
        if (!params.squashed) {
          out.push({ ...b, why: null });
          continue;
        }
        // Squash-merge test: make one commit with the branch's final tree on top of where it
        // forked, then ask git cherry whether an equivalent patch is already in the base.
        const mb = await sh`git merge-base ${ctx.base} ${b.name}`.nothrow().quiet();
        if (mb.exitCode !== 0) {
          out.push({ ...b, why: null });
          continue;
        }
        const tree = (await sh`git rev-parse ${`${b.name}^{tree}`}`.quiet()).stdout.trim();
        const probe = (
          await sh`git commit-tree ${tree} -p ${mb.stdout.trim()} -m reflex-squash-probe`.quiet()
        ).stdout.trim();
        const cherry = (await sh`git cherry ${ctx.base} ${probe}`.quiet()).stdout.trim();
        out.push({
          ...b,
          why: cherry.startsWith('-')
            ? b.gone
              ? 'squash-merged, remote gone'
              : 'squash-merged'
            : null,
        });
      }
      return out;
    });

    const doomed = verdicts.filter(
      (v): v is { name: string; sha: string; why: string } => v.why !== null,
    );
    const kept = verdicts.length - doomed.length;
    if (doomed.length === 0) {
      log(
        `No branches to delete. ${kept ? `${kept} branch${kept === 1 ? ' has' : 'es have'} work that is not in ${ctx.base} yet.` : ''}`.trim(),
      );
      return { deleted: [], kept };
    }
    await step(`delete ${doomed.length} branch${doomed.length === 1 ? '' : 'es'}`, async () => {
      for (const d of doomed) await sh`git branch -q -D ${d.name}`;
    });
    log(
      `Deleted ${doomed.length} branch${doomed.length === 1 ? '' : 'es'} already in ${ctx.base}:`,
    );
    for (const d of doomed)
      log(`  ${d.name} (${d.why})  restore: git branch ${d.name} ${d.sha.slice(0, 12)}`);
    if (kept) log(`Kept ${kept} branch${kept === 1 ? '' : 'es'} with work not in ${ctx.base}.`);
    return { deleted: doomed.map((d) => ({ name: d.name, sha: d.sha, why: d.why })), kept };
  },
});
