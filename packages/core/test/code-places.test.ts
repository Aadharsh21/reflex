import { describe, expect, it } from 'vitest';
import { codePlaces, type Language } from '../src/inline-code.ts';

/** The place of `«...»` in the code. */
function place(marked: string, language: Language = 'node') {
  const start = marked.indexOf('«');
  const end = marked.indexOf('»') - 1;
  return codePlaces(marked.replace(/[«»]/g, ''), language, [{ start, end }])[0];
}

describe('the place of a value in a small program', () => {
  it.each([
    ["j['«promo»']='x'", 'string'],
    ["j['cart']['«promo»']='x'", 'string'],
    ['j.a=`Hi «Ann», ${x}`', 'template'],
    ["j.a=`${f('«Ann»')}`", 'string'],
    ['j.a=String.raw`«Ann»`', 'plain'],
    ['j.«cart.promo»="x"', 'member'],
    ['j?.«promo»', 'name'],
    ['j.new«Promo»Label=1', 'part'],
    ['Object.assign(j,{ «promo»: "x" })', 'key'],
    ['const «promo» = 1', 'name'],
    ['j.count=«5»', 'number'],
    ['j.count=«5»0', null],
    ['x.replace(/«promo»/g, "y")', 'plain'],
    ['x.replace(/«a+»/g, "y")', null],
    ['// add «promo»\nj.a=1', 'comment'],
    ['j.a=«"x"»', null],
    ['f(«a, b»)', null],
    ["j.«a»='unfinished", null],
  ])('%s', (code, expected) => {
    expect(place(code)).toBe(expected);
  });

  it.each([
    ['d["«promo»"] = "x"', 'string'],
    ['d["a"] = f"Hi «Ann» {x}"', 'format'],
    ['d["a"] = f"{d[\'«promo»\']}"', 'plain'],
    ['d["a"] = r"«promo»"', 'plain'],
    ['d.«promo» = 1', 'name'],
    ['x = 1  # «promo»', 'comment'],
    ['x = """\n«promo»\n"""', 'string'],
  ])('%s (Python)', (code, expected) => {
    expect(place(code, 'python')).toBe(expected);
  });
});
