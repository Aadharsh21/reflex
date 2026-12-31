import { describe, expect, it } from 'vitest';
import { classifyShell } from '../src/effects.ts';
import { readSed } from '../src/sed.ts';

describe('sed scripts', () => {
  it.each([
    "sed -i 's#a#b#g;e touch y' x",
    "sed 's/a/b/;1e id' x",
    "sed -n '/x/{p;e id\n}' x",
    "sed 's/a/id/e' x",
    "sed 's/a/id/2ge;p' x",
    "sed -e 's/a/b/' -e '1e id' x",
    "sed --expression='e id' x",
    "sed -i '' '$!e id' x",
    'sed -f script.sed x',
  ])('%s asks first', (command) => {
    expect(classifyShell(command).effect).toBe('unknown');
  });

  it.each([
    ["sed -n '1,/^## /p' x", 'read'],
    ["sed -n '/start/,/end/{/skip/d;p}' x", 'read'],
    ["sed '/^$/d; s/e/E/g; 2q' x", 'read'],
    ["sed 's|a;e|b|' example", 'read'],
    ["sed -E 's/(a|e)+/\\1/Ig' x", 'read'],
    ["sed '1i\\\nexport one\\\nexport two' x", 'read'],
    ["sed '$a end' x", 'read'],
    ["sed ':a;N;$!ba;s/\\n/ /g' x", 'read'],
    ["sed 'y/abc/xye/' x", 'read'],
    ["sed '\\#^/api#s##/v2#' x", 'read'],
    ["sed 's/a/b/w out.txt' x", 'local-write'],
    ["sed -i '0,/^## 1$/s//## 2\\n\\n## 1/' x", 'local-write'],
    ["sed -i '' 's/a/b/' x", 'local-write'],
    ["sed -i .bak 's/a/b/' x", 'local-write'],
    ["sed -i.bak -e 's/a/b/' x", 'local-write'],
    ["sed -Ei 's/a/b/' x", 'local-write'],
  ])('%s is %s', (command, effect) => {
    expect(classifyShell(command).effect).toBe(effect);
  });

  it('gives up on what it does not know', () => {
    expect(readSed('s/a/b')).toBeNull();
    expect(readSed('k')).toBeNull();
    expect(readSed('p x')).toBeNull();
  });
});
