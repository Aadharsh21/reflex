import {
  existingUses,
  isGenerated,
  isLockfile,
  loneStyleFor,
  renameInText,
  renamePath,
  renameRule,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const BINARY =
  /\.(?:png|jpe?g|gif|webp|ico|bmp|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|war|class|exe|dll|so|dylib|o|a|wasm|woff2?|ttf|otf|eot|mp[34]|mov|avi|mkv|webm|wav|flac|ogg|psd|ai|sketch|fig|sqlite|db|bin|dat|pyc)$/i;
const SKIP = /(?:^|\/)(?:CHANGELOG|HISTORY|NEWS)(?:\.\w+)?$|(?:^|\/)(?:LICENSE|COPYING)/i;

/** A glob like `src/**\/*.ts` as a regular expression over repository paths. */
function globRe(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export default defineReflex({
  name: 'rename-symbol',
  description:
    'Rename a name across the repository in every case style (fooBar, FooBar, foo_bar, FOO_BAR, foo-bar), including plurals and file names',
  aliases: ['rename', 'rename-everywhere', 'refactor-rename'],
  examples: [
    { prompt: 'rename user to account everywhere', params: { from: 'user', to: 'account' } },
    {
      prompt: 'rename userProfile to accountProfile across the codebase',
      params: { from: 'userProfile', to: 'accountProfile' },
    },
    { prompt: 'rename the Widget component to Gadget', params: { from: 'Widget', to: 'Gadget' } },
    { prompt: 'replace every use of fooBar with bazQux', params: { from: 'fooBar', to: 'bazQux' } },
  ],
  params: z.object({
    from: z.string().min(1).describe('The current name, in any case style'),
    to: z.string().min(1).describe('The new name, in any case style'),
    paths: z.string().optional().describe('Only files matching this glob, like src/**'),
    plurals: z.boolean().default(true).describe('Also rename plurals (users → accounts)'),
    files: z
      .boolean()
      .default(true)
      .describe('Also rename files and folders whose names contain it'),
    force: z
      .boolean()
      .default(false)
      .describe('Go ahead with uncommitted changes or when the new name is already used'),
  }),
  effects: ['read', 'local-write'],
  requires: ['git'],
  output: z.object({ changes: z.number(), files: z.number(), moved: z.number() }),

  async run({ params, sh, fs, step, log, abort }) {
    const rule = renameRule(params.from, params.to, params.plurals);
    if (rule.from.join(' ').toLowerCase() === rule.to.join(' ').toLowerCase())
      abort('The old and new names are the same words.');

    const dirty = (await sh`git status --porcelain --untracked-files=no`.quiet()).stdout.trim();
    if (dirty && !params.force)
      abort(
        'Commit or stash your changes first, so the rename can be undone with one `git reset --hard` (or pass --force).',
      );

    const listed = await step('list the tracked files', async () => {
      const all = (await sh`git ls-files -z`.quiet()).stdout.split('\0').filter(Boolean);
      const only = params.paths ? globRe(params.paths.replace(/^\.\//, '')) : null;
      const prefix =
        params.paths && !/[*?]/.test(params.paths)
          ? params.paths.replace(/^\.\//, '').replace(/\/?$/, '/')
          : null;
      return all.filter(
        (p) =>
          !BINARY.test(p) &&
          !isLockfile(p) &&
          !isGenerated(p) &&
          !SKIP.test(p) &&
          (!only || only.test(p) || (prefix !== null && p.startsWith(prefix))),
      );
    });

    const plan = await step('find every use', async () => {
      const edits: { path: string; text: string; count: number }[] = [];
      const changes = new Map<string, { to: string; count: number }>();
      let collisions = 0;
      const collisionFiles: string[] = [];
      for (const p of listed) {
        const st = await fs.stat(p);
        if (!st || st.isDirectory || st.size > 2 * 1024 * 1024) continue;
        const text = await fs.read(p);
        if (text.includes('\u0000')) continue;
        const r = renameInText(text, { ...rule, loneStyle: loneStyleFor(p) });
        const clash = existingUses(text, rule);
        if (clash) {
          collisions += clash;
          collisionFiles.push(p);
        }
        if (r.count === 0) continue;
        edits.push({ path: p, text: r.text, count: r.count });
        for (const [k, v] of r.changes) {
          const c = changes.get(k);
          if (c) c.count += v.count;
          else changes.set(k, { ...v });
        }
      }
      const moves = params.files
        ? listed
            .map((p) => ({ from: p, to: renamePath(p, { ...rule, loneStyle: loneStyleFor(p) }) }))
            .filter((m) => m.to !== m.from)
        : [];
      return {
        edits,
        changes: [...changes].map(([from, v]) => ({ from, ...v })),
        collisions,
        collisionFiles,
        moves,
      };
    });

    const count = plan.edits.reduce((a, e) => a + e.count, 0);
    if (count === 0 && plan.moves.length === 0)
      abort(`"${params.from}" does not appear in ${params.paths ?? 'the tracked files'}.`);
    if (plan.collisions && !params.force)
      abort(
        `"${params.to}" is already used ${plan.collisions} time${plan.collisions === 1 ? '' : 's'} (${plan.collisionFiles.slice(0, 5).join(', ')}${plan.collisionFiles.length > 5 ? ', …' : ''}). Renaming into it would merge two names; pass --force if that is what you want.`,
      );
    for (const m of plan.moves) {
      if (!listed.includes(m.to) && (await fs.exists(m.to)))
        abort(`Cannot move ${m.from}: ${m.to} already exists.`);
    }

    await step(`edit ${plan.edits.length} file${plan.edits.length === 1 ? '' : 's'}`, async () => {
      for (const e of plan.edits) await fs.write(e.path, e.text);
    });
    if (plan.moves.length) {
      await step(
        `move ${plan.moves.length} file${plan.moves.length === 1 ? '' : 's'}`,
        async () => {
          for (const m of plan.moves) {
            await fs.mkdir(m.to.split('/').slice(0, -1).join('/') || '.');
            await sh`git mv -- ${m.from} ${m.to}`.quiet();
          }
          // Folders the moves emptied.
          const dirs = [
            ...new Set(
              plan.moves.flatMap((m) =>
                m.from
                  .split('/')
                  .slice(0, -1)
                  .map((_, i, a) => a.slice(0, i + 1).join('/')),
              ),
            ),
          ];
          for (const d of dirs.sort((a, b) => b.length - a.length)) {
            const left = await fs.list(d).catch(() => null);
            if (left && left.length === 0) await fs.remove(d);
          }
        },
      );
    }

    const top = plan.changes.sort((a, b) => b.count - a.count).slice(0, 12);
    log(
      `Renamed "${params.from}" to "${params.to}": ${count} change${count === 1 ? '' : 's'} in ${plan.edits.length} file${plan.edits.length === 1 ? '' : 's'}${plan.moves.length ? `, ${plan.moves.length} file${plan.moves.length === 1 ? '' : 's'} moved` : ''}.`,
    );
    log(top.map((c) => `  ${c.from} → ${c.to}  ×${c.count}`).join('\n'));
    if (plan.changes.length > top.length)
      log(`  … ${plan.changes.length - top.length} more spellings`);
    for (const m of plan.moves.slice(0, 8)) log(`  ${m.from} → ${m.to}`);
    if (!dirty) log('Review with `git diff`; undo everything with `git reset --hard`.');
    return { changes: count, files: plan.edits.length, moved: plan.moves.length };
  },
});
