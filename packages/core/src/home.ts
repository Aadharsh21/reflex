import { homedir } from 'node:os';
import { join } from 'node:path';

/** Environment variable that marks a process as one Reflex itself started (recursion guard). */
export const INTERNAL_ENV = 'REFLEX_INTERNAL';

/** True when this process was started by Reflex (a hole, synthesis or healing call). */
export function isInternal(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env[INTERNAL_ENV];
  return v !== undefined && v !== '' && v !== '0';
}

/** Root of all Reflex state. `REFLEX_HOME` overrides the default `~/.reflex`. */
export function reflexHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.REFLEX_HOME;
  return override && override.trim() !== '' ? override : join(homedir(), '.reflex');
}

export interface HomePaths {
  root: string;
  journal: string;
  db: string;
  library: string;
  globalScripts: string;
  cache: string;
  runs: string;
  pausedFlag: string;
  daemon: string;
}

export function homePaths(env: NodeJS.ProcessEnv = process.env): HomePaths {
  const root = reflexHome(env);
  return {
    root,
    journal: join(root, 'journal'),
    db: join(root, 'reflex.db'),
    library: join(root, 'library'),
    globalScripts: join(root, 'library', 'global'),
    cache: join(root, 'cache'),
    runs: join(root, 'runs'),
    pausedFlag: join(root, 'paused'),
    daemon: join(root, 'daemon.json'),
  };
}

/** Make a session id safe to use as a file name on every OS. */
export function safeFileName(id: string): string {
  const cleaned = id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128);
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? '_' : cleaned;
}
