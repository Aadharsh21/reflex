import type { Verdict } from '@reflex/verifier';
import { describe, expect, it } from 'vitest';
import { explainRefusal, explainVerdict } from '../src/explain.ts';

const verdict = (episodes: number, ...mismatches: string[]): Verdict => ({
  status: 'rejected',
  episodes,
  verifiedEpisodes: 0,
  externalExecuted: 0,
  durationMs: 1,
  mismatches,
  summary: 'rejected',
  sandbox: 'copy',
});

describe('why a task was not saved', () => {
  it('names the tool step and what to use instead', () => {
    const e = explainRefusal({
      ok: false,
      reason: 'This task uses an MCP tool.',
      cause: 'mcp',
      step: 'step 2 of 3, mcp__github__create_issue',
    });
    expect(e.step).toBe('step 2 of 3, mcp__github__create_issue');
    expect(e.fix).toContain('`gh`');
  });

  it.each([
    [
      'step 2 differs: expected sh git tag v1, got sh git tag v2',
      'Claude did `git tag v1`, the script did `git tag v2`',
    ],
    ['missing step: sh npm test', 'the script left out `npm test`'],
    ['extra step: fs write a.txt', 'the script also did `fs write a.txt`'],
    ['file src/a b.ts differs', 'src/a b.ts came out different'],
    ['file out.txt missing', 'out.txt was not created'],
    ['file out.txt unexpected', 'out.txt should not be there'],
    ['script failed: Edit target not found in x\nmore', 'Edit target not found in x'],
  ])('puts "%s" in plain words', (mismatch, step) => {
    expect(explainVerdict(verdict(1, mismatch)).step).toBe(step);
    const two = explainVerdict(verdict(2, `run 2: ${mismatch}`));
    expect(two.step).toBe(`run 2, ${step}`);
    expect(two.why).toContain('1 of 2 runs');
  });

  it('says to commit first when the start of the task is missing', () => {
    const e = explainVerdict(
      verdict(
        1,
        'the recorded steps do not replay from the start commit: Command failed: cat a\nx',
      ),
    );
    expect(e.step).toBe('Command failed: cat a');
    expect(e.fix).toContain('was not committed');
  });

  it('names a folder outside the repo as the cause', () => {
    const e = explainVerdict(
      verdict(
        1,
        'the recorded steps do not replay from the start commit: "cd /srv/x && touch a" names /srv/x, outside the sandbox; it was not run.',
      ),
    );
    expect(e.why).toContain('outside this repo');
    expect(e.step).toBe('cd /srv/x && touch a (names /srv/x)');
  });

  it('names a command it could not read, and prefers a real difference over it', () => {
    const opaque =
      'the run cannot be reproduced in the sandbox: `foo | bar` was replayed from its recording, not run (Reflex cannot tell what it does), so its result is unknown';
    expect(explainVerdict(verdict(1, opaque)).step).toBe('foo | bar');
    expect(explainVerdict(verdict(2, `run 1: ${opaque}`, 'run 2: file a differs')).step).toBe(
      'run 2, a came out different',
    );
  });

  it('still answers when the verdict lists nothing', () => {
    expect(explainVerdict(verdict(1)).step).toBe('rejected');
  });
});
