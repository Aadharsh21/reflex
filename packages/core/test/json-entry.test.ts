import { describe, expect, it } from 'vitest';
import { listEnds } from '../src/bash.ts';
import { addJsonEntry, jsonEntry } from '../src/json-entry.ts';

const nested =
  '{\n  "nav": {\n    "home": "Home"\n  },\n  "cart": {\n    "empty": "Empty"\n  }\n}\n';

describe('adding one text to a JSON file', () => {
  it('puts a dotted key in its own section', () => {
    expect(addJsonEntry(nested, 'nav.orders', 'Your orders')).toBe(
      nested.replace('"Home"', '"Home",\n    "orders": "Your orders"'),
    );
  });

  it('escapes quotes, backslashes and new lines', () => {
    const text = 'Say "hi"\\\n$& $1';
    expect(JSON.parse(addJsonEntry(nested, 'cart.note', text)).cart.note).toBe(text);
  });

  it('makes a section that is not there yet', () => {
    expect(JSON.parse(addJsonEntry(nested, 'gift.card.title', 'Gift'))).toMatchObject({
      gift: { card: { title: 'Gift' } },
      cart: { empty: 'Empty' },
    });
    expect(addJsonEntry('{}\n', 'a.b', 'x')).toBe('{\n  "a": {\n    "b": "x"\n  }\n}\n');
  });

  it('keeps flat keys flat', () => {
    expect(addJsonEntry('{\n  "cart.empty": "Empty"\n}\n', 'cart.note', 'x')).toBe(
      '{\n  "cart.empty": "Empty",\n  "cart.note": "x"\n}\n',
    );
    expect(addJsonEntry('{"a": "1"}', 'b', '2')).toBe('{"a": "1", "b": "2"}');
    expect(addJsonEntry('{"a":"1"}', 'b', '2')).toBe('{"a":"1","b":"2"}');
  });

  it('leaves everything else as written: tabs, CRLF, a BOM, lists on one line', () => {
    const tabs =
      '\uFEFF{\r\n\t"list": [1, 2, {"x": "}"}],\r\n\t"cart": {\r\n\t\t"a": "b"\r\n\t}\r\n}';
    expect(addJsonEntry(tabs, 'cart.c', 'd')).toBe(
      tabs.replace('"a": "b"', '"a": "b",\r\n\t\t"c": "d"'),
    );
  });

  it('refuses a key that is there, and a path through a text', () => {
    expect(() => addJsonEntry(nested, 'cart.empty', 'x')).toThrow('already there');
    expect(() => addJsonEntry(nested, 'cart.empty.more', 'x')).toThrow('not a section');
    expect(() => addJsonEntry('[]', 'a', 'x')).toThrow('object');
  });

  it('recognizes only a change it can repeat exactly', () => {
    const after = addJsonEntry(nested, 'cart.promo', 'Promo');
    expect(jsonEntry(nested, after)).toEqual({ key: 'cart.promo', value: 'Promo' });
    // First in its section, not last; two entries; a changed text; not JSON.
    const first = nested.replace('"empty"', '"promo": "Promo",\n    "empty"');
    expect(jsonEntry(nested, first)).toBeNull();
    expect(jsonEntry(nested, addJsonEntry(after, 'nav.x', 'y'))).toBeNull();
    expect(jsonEntry(nested, nested.replace('Empty', 'None'))).toBeNull();
    expect(jsonEntry('// note\n{}', '{}')).toBeNull();
  });
});

it('knows where each command of a list ends', () => {
  const src = 'node -e "a;b" ; git diff --stat\nls';
  expect(
    listEnds(src)!.map((e) =>
      src
        .slice(0, e)
        .split(/[;\n] ?(?=git|ls)/)
        .at(-1)!
        .trim(),
    ),
  ).toEqual(['node -e "a;b"', 'git diff --stat', 'ls']);
  expect(listEnds('echo "')).toBeNull();
});
