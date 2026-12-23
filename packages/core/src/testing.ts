import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeDir } from './remove-dir.ts';

/** A throwaway directory, removed by the returned cleanup function. Tests only. */
export function tempDir(prefix = 'reflex-test-'): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    cleanup: () => {
      if (!removeDir(dir, 15_000)) throw new Error(`Still in use after 15 s: ${dir}`);
    },
  };
}
