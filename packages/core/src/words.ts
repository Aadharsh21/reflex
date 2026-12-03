/**
 * Shared word handling for intent matching: the compiler uses it to find repeats, the router
 * to match prompts to scripts. Content words only, lightly stemmed, with common synonyms
 * folded together ("bump" and "upgrade" both become "update").
 */

export const STOP_WORDS = new Set(
  'a an the and or but to of in on at for with from by into it its this that these those my your our me you we us please can could would should will just then now also again do does did make get set use run some all any new one are was were been being have has had there here what which who when where why how about than too very out over each every off yet'.split(
    ' ',
  ),
);

/** Common verbs people use interchangeably for the same task. */
export const SYNONYMS: Record<string, string> = {
  upgrade: 'update',
  bump: 'update',
  increment: 'update',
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
  prune: 'remove',
  erase: 'remove',
  prettify: 'format',
  reformat: 'format',
  autoformat: 'format',
  autoformatter: 'format',
  formatter: 'format',
  linter: 'lint',
  linting: 'lint',
  pipeline: 'ci',
  workflow: 'ci',
  raise: 'open',
};

/** One canonical form for a lowercase word: stemmed, then synonym-folded. */
export function canonicalWord(w: string): string {
  const stem = w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, '') : w;
  return SYNONYMS[w] ?? SYNONYMS[stem] ?? stem;
}

/** Content words of a text, in order, without typed values ("tag v2.3.0" gives ["tag"]). */
export function contentWords(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z'-]*/g)) {
    const w = m[0].replace(/'s$/, '').replace(/-+$/, '');
    if (w.length < 3 || STOP_WORDS.has(w)) continue;
    out.push(canonicalWord(w));
  }
  return out;
}
