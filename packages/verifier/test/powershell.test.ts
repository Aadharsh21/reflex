import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileEpisode } from '@reflex/compiler/compile';
import { type DefinedReflex, isDefinedReflex } from '@reflex/runtime';
import { findPowerShell } from '@reflex/runtime/shell';
import { describe, expect, it } from 'vitest';
import { fixtureRepo, git } from '../../runtime/test/fixture.ts';
import { verify } from '../src/verify.ts';
import { recordTask } from './record.ts';

// The scenario from the first real session on Windows: Claude ran the task through its
// PowerShell tool. GitHub's runners all have PowerShell 7, so CI always runs this.
const run = findPowerShell() !== null || process.env.CI ? it : it.skip;
const GENERATED = fileURLToPath(new URL('./.generated/', import.meta.url));
mkdirSync(GENERATED, { recursive: true });
let n = 0;

async function load(source: string): Promise<DefinedReflex> {
  const file = join(GENERATED, `ps-${process.pid}-${n++}.ts`);
  writeFileSync(file, source);
  const mod = (await import(pathToFileURL(file).href)) as { default: unknown };
  if (!isDefinedReflex(mod.default)) throw new Error('not a reflex');
  return mod.default;
}

describe('M4 on Windows: tasks Claude ran through PowerShell', () => {
  run(
    'version bump verifies',
    async () => {
      const r = fixtureRepo();
      try {
        const ep = recordTask(
          r.dir,
          'bump the version with npm version minor --no-git-tag-version',
          [
            {
              powershell: 'npm version minor --no-git-tag-version',
              description: 'Bump minor version',
            },
          ],
        );
        const c = await compileEpisode(ep);
        if (!c.ok) throw new Error(c.reason);
        expect(c.source).toContain('ps`npm version ${params.bump} --no-git-tag-version`');
        const v = await verify({
          candidate: await load(c.source),
          reference: await load(c.literalSource),
          params: c.params,
          cassette: c.cassette,
          root: r.dir,
          head: ep.repo.head,
        });
        expect(v.status, v.mismatches.join('\n')).toBe('verified');
      } finally {
        r.cleanup();
      }
    },
    120_000,
  );

  run(
    'tag and push verifies without pushing, and a wrong command is rejected',
    async () => {
      const r = fixtureRepo();
      try {
        const ep = recordTask(r.dir, 'tag v2.3.0 and push the tag', [
          { powershell: "git tag 'v2.3.0'", description: 'Create the tag' },
          { powershell: 'git push origin v2.3.0', description: 'Push the tag' },
        ]);
        const c = await compileEpisode(ep);
        if (!c.ok) throw new Error(c.reason);
        const tagsBefore = git(r.remote, 'tag');
        const ok = await verify({
          candidate: await load(c.source),
          reference: await load(c.literalSource),
          params: c.params,
          cassette: c.cassette,
          root: r.dir,
          head: ep.repo.head,
        });
        expect(ok.status, ok.mismatches.join('\n')).toBe('verified');
        expect(ok.externalExecuted).toBe(0);
        expect(git(r.remote, 'tag')).toBe(tagsBefore);
        const broken = c.source.replace(
          'ps`git tag ${params.tag}`',
          'ps`git tag -f ${params.tag}`',
        );
        expect(broken).not.toBe(c.source);
        const bad = await verify({
          candidate: await load(broken),
          reference: await load(c.literalSource),
          params: c.params,
          cassette: c.cassette,
          root: r.dir,
          head: ep.repo.head,
        });
        expect(bad.status).toBe('rejected');
      } finally {
        r.cleanup();
      }
    },
    120_000,
  );
});
