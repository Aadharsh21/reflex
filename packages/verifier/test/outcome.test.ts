import { execFileSync } from 'node:child_process';
import { defineReflex } from '@reflex/runtime';
import { afterAll, describe, expect, it } from 'vitest';
import { fixtureRepo } from '../../runtime/test/fixture.ts';
import { verify } from '../src/verify.ts';

const repo = fixtureRepo();
afterAll(() => repo.cleanup());
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.dir, encoding: 'utf8' }).trim();
const cassette = { version: 1 as const, sh: [], http: [], holes: [] };

/** What the recorded run did: wrote the file with the shell, then committed and tagged. */
const recorded = defineReflex({
  name: 'recorded',
  description: 'notes, committed and tagged, by way of the shell',
  effects: ['read', 'local-write'],
  run: async ({ sh }) => {
    await sh`printf 'done\n' > NOTES.md`;
    await sh`git add NOTES.md && git commit -q -m "add notes" && git tag v9.9.9`;
  },
});

/** The same result by other steps. */
const sameResult = defineReflex({
  name: 'same-result',
  description: 'notes, committed and tagged, by way of fs',
  effects: ['read', 'local-write'],
  run: async ({ fs, sh }) => {
    await fs.write('NOTES.md', 'done\n');
    await sh`git add -A`;
    await sh`git commit -q -m "add notes"`;
    await sh`git tag v9.9.9`;
  },
});

/** The same files, but no tag. */
const noTag = defineReflex({
  name: 'no-tag',
  description: 'notes, committed, not tagged',
  effects: ['read', 'local-write'],
  run: async ({ fs, sh }) => {
    await fs.write('NOTES.md', 'done\n');
    await sh`git add -A && git commit -q -m "add notes"`;
  },
});

const check = (candidate: typeof recorded, compare?: 'same' | 'outcome') =>
  verify({
    candidate,
    reference: recorded,
    params: {},
    cassette,
    root: repo.dir,
    head,
    ...(compare ? { compare } : {}),
  });

describe('outcome comparison (a run that took other steps)', () => {
  it('accepts the same files, commits and tags reached by other steps', async () => {
    expect((await check(sameResult, 'outcome')).status).toBe('verified');
  });
  it('still holds a run of its own to the same steps', async () => {
    expect((await check(sameResult)).status).toBe('rejected');
  });
  it('rejects a result that is missing a tag the run made', async () => {
    const v = await check(noTag, 'outcome');
    expect(v.status).toBe('rejected');
    expect(v.mismatches.join('\n')).toMatch(/git: missing refs\/tags\/v9\.9\.9/);
  });
});
