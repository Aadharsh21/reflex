import type { Action, Episode } from '@reflex/core/ir';

/**
 * Episode fingerprints for repeat detection (ARCHITECTURE.md section 7.1 step 4).
 *
 * Structure: each useful action becomes a skeleton token (command head, subcommand and flags,
 * with literal arguments replaced by type tokens such as <ver> or <path>), and the episode
 * becomes the set of 1- to 3-grams over those tokens, summarized as a MinHash signature.
 * Intent: the prompt's content words with typed values (versions, paths, names) removed.
 * Embedding similarity replaces the lexical intent score once the router has vectors (M6).
 */

export const MINHASH_SIZE = 128;

const SUBCOMMAND = /^[a-z][a-z-]*$/;
const KNOWN_FILES =
  /(?:^|\/)(package\.json|CHANGELOG\.md|README\.md|tsconfig\.json|Cargo\.toml|pyproject\.toml|go\.mod|Dockerfile|\.gitignore)$/i;

function argType(a: string): string {
  if (/^v?\d+\.\d+\.\d+/.test(a)) return '<ver>';
  if (/^\d+$/.test(a)) return '<num>';
  if (/[/\\]|\.[A-Za-z0-9]{1,6}$/.test(a)) return '<path>';
  return '<str>';
}

function fileToken(path: string): string {
  const known = KNOWN_FILES.exec(path);
  if (known) return known[1]!.toLowerCase();
  const ext = /\.([A-Za-z0-9]{1,6})$/.exec(path)?.[1];
  return ext ? `.${ext.toLowerCase()}` : '<file>';
}

/** Skeleton tokens for one action; a shell action yields one token per command. */
export function actionSkeleton(a: Action): string[] {
  switch (a.kind) {
    case 'shell': {
      const cmds = (a.args.commands as { argv: string[] }[] | undefined) ?? [];
      if (cmds.length === 0) return [`sh:${String(a.args.command ?? '').split(/\s+/)[0] ?? ''}`];
      return cmds.map(({ argv }) => {
        const head = (argv[0] ?? '')
          .replace(/\\/g, '/')
          .split('/')
          .pop()!
          .toLowerCase()
          .replace(/\.(?:exe|cmd)$/, '');
        const parts = [head];
        argv.slice(1).forEach((w, i) => {
          if (w.startsWith('-')) parts.push(w.split('=')[0]!);
          else if (i === 0 && SUBCOMMAND.test(w)) parts.push(w);
          else parts.push(argType(w));
        });
        return `sh:${parts.join(' ')}`;
      });
    }
    case 'read':
    case 'write':
    case 'edit':
      return [`${a.kind}:${fileToken(String(a.args.path ?? ''))}`];
    default:
      return [`${a.kind}:${a.tool}`];
  }
}

/** The actions a fingerprint (and a compiled script) is built from. */
export function usefulActions(ep: Episode): Action[] {
  return ep.actions.filter(
    (a) => a.pruned === null && a.kind !== 'search' && !(a.kind === 'other' && a.effect === 'pure'),
  );
}

export function structureTokens(ep: Episode): string[] {
  return usefulActions(ep).flatMap(actionSkeleton);
}

export function shingles(tokens: string[]): Set<string> {
  const out = new Set<string>();
  for (let n = 1; n <= 3; n++) {
    for (let i = 0; i + n <= tokens.length; i++) out.add(tokens.slice(i, i + n).join(' > '));
  }
  if (tokens.length > 0) out.add(`first:${tokens[0]}`);
  return out;
}

function fnv1a(s: string, seed: number): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // final avalanche so nearby seeds give independent permutations
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** MinHash signature: for each of `size` hash functions, the minimum over the set. */
export function minhash(set: Set<string>, size = MINHASH_SIZE): Uint32Array {
  const sig = new Uint32Array(size).fill(0xffffffff);
  for (const s of set) {
    for (let k = 0; k < size; k++) {
      const h = fnv1a(s, Math.imul(k + 1, 0x9e3779b1));
      if (h < sig[k]!) sig[k] = h;
    }
  }
  return sig;
}

/** Estimated Jaccard similarity of the two sets behind two signatures. */
export function minhashSimilarity(a: Uint32Array, b: Uint32Array): number {
  let same = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) same++;
  return same / a.length;
}

const STOP = new Set(
  'a an the and or but to of in on at for with from by into it its this that these those my your our me you we us please can could would should will just then now also again do does did make get set use run some all any new one'.split(
    ' ',
  ),
);

/** Common verbs people use interchangeably for the same task. */
const SYNONYMS: Record<string, string> = {
  upgrade: 'update',
  bump: 'update',
  create: 'add',
  make: 'add',
  scaffold: 'add',
  generate: 'add',
  build: 'build',
  ship: 'push',
  publish: 'push',
  summarize: 'report',
  summary: 'report',
  delete: 'remove',
  drop: 'remove',
};

/** Content words of the prompts, without typed values: "tag v2.3.0" and "tag v2.4.0" match. */
export function intentWords(ep: Episode): Set<string> {
  const out = new Set<string>();
  for (const m of ep.prompts
    .join(' ')
    .toLowerCase()
    .matchAll(/[a-z][a-z'-]*/g)) {
    const w = m[0].replace(/'s$/, '');
    if (w.length < 3 || STOP.has(w)) continue;
    const stem = w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, '') : w;
    out.add(SYNONYMS[w] ?? SYNONYMS[stem] ?? stem);
  }
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export interface Fingerprint {
  episodeId: string;
  structure: Uint32Array;
  tokens: string[];
  intent: Set<string>;
}

export function fingerprint(ep: Episode): Fingerprint {
  const tokens = structureTokens(ep);
  return {
    episodeId: ep.id,
    structure: minhash(shingles(tokens)),
    tokens,
    intent: intentWords(ep),
  };
}
