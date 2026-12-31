import { describe, expect, it } from 'vitest';
import { classifyShell } from '../src/effects.ts';
import { awkWords, readSed, sedPlaces } from '../src/sed.ts';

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

describe('where a value stands in a sed script', () => {
  const place = (script: string, value = 'VAL') => {
    const start = script.indexOf(value);
    return sedPlaces(script, [{ start, end: start + value.length }])[0];
  };
  it.each([
    ['s/VAL/b/', 'sedPattern:/'],
    ['s#a#x VAL y#g', 'sedReplacement:#'],
    ['/VAL/d', 'sedPattern:/'],
    ['\\#VAL#d', 'sedPattern:#'],
    ['/a/,/VAL/{s/x/y/}', 'sedPattern:/'],
    ['/a/i\\\nVAL', 'sedText'],
    ['1a VAL', 'sedText'],
    ['s/a/b/w VAL', 'line'],
    ['r VAL', 'line'],
    // Where another value could mean something else, it stays as recorded.
    ['y/VAL/abc/', null],
    ['b VAL', null],
    ['s/a/\\VAL/', null],
    ['VAL', null],
    ['sxVALxbx', null],
  ])('%s', (script, expected) => expect(place(script)).toBe(expected));
  it.each([
    ['s/"a": "b"/"a": "VAL"/', 'json:sedReplacement:/'],
    ['s/"VAL": "b"/x/', 'json:sedPattern:/'],
    ['1a\\  "VAL": "x",', 'json:sedText'],
    ['s/{}/{\\n  "a": "x",\\n  "VAL": 1}/', 'json:sedReplacement:/'],
    ['s/\\("a": "\\)[^"]*/\\1VAL/', 'json:sedReplacement:/'],
    ['s/("a": *")[^"]*(")/\\1VAL\\2/', 'json:sedReplacement:/'],
    ['s/("a": )("[^"]*")/\\1VAL/', 'sedReplacement:/'],
    ['s/"a": 1/"a": VAL/', 'sedReplacement:/'],
  ])('in a JSON file: %s', (script, expected) => {
    const start = script.indexOf('VAL');
    expect(sedPlaces(script, [{ start, end: start + 3 }], true)[0]).toBe(expected);
  });
  it('takes a whole line number only', () => {
    expect(place('12d', '12')).toBe('number');
    expect(place('12d', '1')).toBe(null);
  });
  it('keeps a pattern, and leaves escapes that are there', () => {
    expect(place('s/v[0-9]*/b/', 'v[0-9]*')).toBe(null);
    expect(place('s/a/1\\.4/', '1\\.4')).toBe('sedPattern:/');
  });
});

describe('which words of awk are its program', () => {
  it.each([
    [['{print}', 'a.txt'], [0]],
    [['-F', ',', '-v', 'a=1', '{print}', 'a.txt'], [4]],
    [['-F,', '--', '{print}', 'a.txt'], [2]],
    [
      ['--assign', 'a=1', '{print}'],
      [0, 1, 2],
    ],
    [[], []],
  ])('%j', (args, expected) => expect(awkWords(args)).toEqual(expected));
});
