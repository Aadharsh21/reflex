import { rmSync } from 'node:fs';

/**
 * Remove a folder that a process which is just ending may still be using. Returns false if it is
 * still there after `ms`. `rmSync`'s own `maxRetries` is not enough on Node 22 (ADR 0041): it
 * lists each folder once, so a file written after that fails every retry with ENOTEMPTY, and it
 * does not retry a folder that is busy. Each try here starts over.
 */
export function removeDir(
  dir: string,
  ms: number,
  rm: (dir: string) => void = (d) => rmSync(d, { recursive: true, force: true }),
): boolean {
  const end = Date.now() + ms;
  for (;;) {
    try {
      rm(dir);
      return true;
    } catch {
      if (Date.now() >= end) return false;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
