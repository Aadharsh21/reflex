import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homePaths } from '@reflex/core/home';
import { Store } from '@reflex/store';

declare const __REFLEX_VERSION__: string | undefined;

/** Version baked in at bundle time; falls back to the package version in development. */
export const VERSION: string =
  typeof __REFLEX_VERSION__ === 'string' ? __REFLEX_VERSION__ : '0.1.0-dev';

/** Path to a file shipped next to the CLI bundle (`hook.mjs`, `runtime.mjs`). */
export function distFile(name: string): string {
  const sibling = fileURLToPath(new URL(`./${name}`, import.meta.url));
  if (existsSync(sibling)) return sibling;
  return fileURLToPath(new URL(`../../plugin/dist/${name}`, import.meta.url));
}

export interface Ctx {
  env: NodeJS.ProcessEnv;
  cwd: string;
  json: boolean;
  out: (s: string) => void;
  err: (s: string) => void;
  /** Open the index and ingest new journal lines first. Closed by the caller via `done`. */
  store: () => Store;
  done: () => void;
}

export function makeCtx(
  opts: Partial<Pick<Ctx, 'env' | 'cwd' | 'json' | 'out' | 'err'>> = {},
): Ctx {
  const env = opts.env ?? process.env;
  let store: Store | null = null;
  return {
    env,
    cwd: opts.cwd ?? process.cwd(),
    json: opts.json ?? false,
    out: opts.out ?? ((s) => process.stdout.write(`${s}\n`)),
    err: opts.err ?? ((s) => process.stderr.write(`${s}\n`)),
    store: () => {
      if (!store) {
        const paths = homePaths(env);
        store = new Store(paths.db);
        store.ingestAll(paths.journal);
      }
      return store;
    },
    done: () => {
      store?.close();
      store = null;
    },
  };
}
