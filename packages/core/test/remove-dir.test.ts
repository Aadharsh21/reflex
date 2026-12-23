import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { removeDir } from '../src/remove-dir.ts';

describe('removeDir', () => {
  it('removes a folder and what is in it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reflex-rm-'));
    writeFileSync(join(dir, 'a.txt'), 'a');
    expect(removeDir(dir, 0)).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  it('starts over while the folder is in use', () => {
    let tries = 0;
    const rm = () => {
      tries++;
      if (tries < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    };
    expect(removeDir('x', 5_000, rm)).toBe(true);
    expect(tries).toBe(3);
  });

  it('gives up without throwing', () => {
    const rm = () => {
      throw Object.assign(new Error('not empty'), { code: 'ENOTEMPTY' });
    };
    expect(removeDir('x', 150, rm)).toBe(false);
  });
});
