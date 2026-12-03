import { describe, expect, it } from 'vitest';
import { countLine, extractFailures, formatFailures, tail } from '../src/failures.ts';

const pick = (out: string, root?: string) =>
  extractFailures(out, root ? { root } : {}).map((f) => ({
    kind: f.kind,
    file: f.file,
    line: f.line,
    code: f.code,
    test: f.test,
    message: f.message,
  }));

describe('extractFailures', () => {
  it('tsc in both formats, with absolute Windows paths made relative', () => {
    const out = [
      "src/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      "C:\\work\\app\\src\\b.ts:3:1 - error TS2304: Cannot find name 'x'.",
      '',
      '3 errors',
    ].join('\n');
    expect(pick(out, 'C:/work/app')).toEqual([
      {
        kind: 'error',
        file: 'src/a.ts',
        line: 12,
        code: 'TS2322',
        test: undefined,
        message: "Type 'string' is not assignable to type 'number'.",
      },
      {
        kind: 'error',
        file: 'src/b.ts',
        line: 3,
        code: 'TS2304',
        test: undefined,
        message: "Cannot find name 'x'.",
      },
    ]);
  });

  it('ESLint stylish output', () => {
    const out =
      "\n/home/u/app/src/a.js\n   1:7  error    'x' is assigned a value but never used  no-unused-vars\n  10:1  warning  Unexpected console statement          no-console\n\n✖ 2 problems (1 error, 1 warning)\n";
    expect(pick(out, '/home/u/app')).toEqual([
      {
        kind: 'error',
        file: 'src/a.js',
        line: 1,
        code: 'no-unused-vars',
        test: undefined,
        message: "'x' is assigned a value but never used",
      },
      {
        kind: 'warning',
        file: 'src/a.js',
        line: 10,
        code: 'no-console',
        test: undefined,
        message: 'Unexpected console statement',
      },
    ]);
  });

  it('Biome diagnostics', () => {
    const out =
      'src/index.ts:2:7 lint/style/useConst  FIXABLE  ━━━━━━━━━━━━━━━━━━━━\n\n  × This let declares a variable that is only assigned once.\n\n    1 │ let a = 1;\n';
    expect(pick(out)).toEqual([
      {
        kind: 'error',
        file: 'src/index.ts',
        line: 2,
        code: 'lint/style/useConst',
        test: undefined,
        message: 'This let declares a variable that is only assigned once.',
      },
    ]);
  });

  it('ruff, mypy, go build and python warnings through the colon parser', () => {
    const out = [
      'app/main.py:1:8: F401 [*] `os` imported but unused',
      'app/util.py:4: error: Incompatible return value type (got "int", expected "str")  [return-value]',
      './server.go:12:3: undefined: handler',
      'app/x.py:9: DeprecationWarning: old api',
      'Found 1 error.',
    ].join('\n');
    expect(pick(out)).toEqual([
      {
        kind: 'error',
        file: 'app/main.py',
        line: 1,
        code: 'F401',
        test: undefined,
        message: '`os` imported but unused',
      },
      {
        kind: 'error',
        file: 'app/util.py',
        line: 4,
        code: 'return-value',
        test: undefined,
        message: 'Incompatible return value type (got "int", expected "str")',
      },
      {
        kind: 'error',
        file: './server.go',
        line: 12,
        code: undefined,
        test: undefined,
        message: 'undefined: handler',
      },
      {
        kind: 'warning',
        file: 'app/x.py',
        line: 9,
        code: undefined,
        test: undefined,
        message: 'DeprecationWarning: old api',
      },
    ]);
  });

  it('pytest failures with assertion detail', () => {
    const out = [
      '============================= FAILURES =============================',
      '_____________________________ test_add _____________________________',
      '',
      '    def test_add():',
      '>       assert add(1, 2) == 4',
      'E       assert 3 == 4',
      'E        +  where 3 = add(1, 2)',
      '',
      'tests/test_math.py:5: AssertionError',
      '=========================== short test summary info ===========================',
      'FAILED tests/test_math.py::test_add - assert 3 == 4',
      '1 failed, 3 passed in 0.12s',
    ].join('\n');
    const f = extractFailures(out);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      kind: 'test',
      test: 'tests/test_math.py::test_add',
      file: 'tests/test_math.py',
      line: 5,
      message: 'assert 3 == 4',
    });
    expect(f[0]!.detail).toContain('+  where 3 = add(1, 2)');
  });

  it('Vitest and Jest failures with their location', () => {
    const vitest = [
      ' FAIL  test/math.test.ts > math > adds',
      'AssertionError: expected 3 to be 4 // Object.is equality',
      '',
      '- Expected',
      '+ Received',
      '',
      '- 4',
      '+ 3',
      '',
      ' ❯ test/math.test.ts:5:15',
      "      3|   it('adds', () => {",
      ' Test Files  1 failed (1)',
    ].join('\n');
    expect(extractFailures(vitest)[0]).toMatchObject({
      kind: 'test',
      source: 'vitest',
      test: 'math > adds',
      file: 'test/math.test.ts',
      line: 5,
      message: 'AssertionError: expected 3 to be 4 // Object.is equality',
    });
    const jest = [
      ' FAIL  src/sum.test.js',
      '  ● sum › adds 1 + 2 to equal 3',
      '',
      '    expect(received).toBe(expected) // Object.is equality',
      '',
      '    Expected: 4',
      '    Received: 3',
      '',
      '      at Object.toBe (src/sum.test.js:4:21)',
      '',
      'Test Suites: 1 failed, 1 total',
    ].join('\n');
    const j = extractFailures(jest)[0]!;
    expect(j).toMatchObject({
      source: 'jest',
      test: 'sum > adds 1 + 2 to equal 3',
      file: 'src/sum.test.js',
      line: 4,
    });
    expect(j.detail).toEqual(['Expected: 4', 'Received: 3']);
  });

  it('go test, cargo and rust compiler errors', () => {
    const go =
      '=== RUN   TestAdd\n--- FAIL: TestAdd (0.00s)\n    math_test.go:9: got 3, want 4\nFAIL\nFAIL\texample.com/m\t0.002s\n';
    expect(pick(go)).toEqual([
      {
        kind: 'test',
        file: 'math_test.go',
        line: 9,
        code: undefined,
        test: 'TestAdd',
        message: 'got 3, want 4',
      },
    ]);
    const cargo = [
      'error[E0425]: cannot find value `y` in this scope',
      ' --> src/main.rs:2:13',
      '  |',
      'error: could not compile `app` due to previous error',
      "thread 'tests::adds' panicked at src/lib.rs:10:5:",
      'assertion `left == right` failed',
      '  left: 3',
      ' right: 4',
    ].join('\n');
    expect(pick(cargo)).toEqual([
      {
        kind: 'error',
        file: 'src/main.rs',
        line: 2,
        code: 'E0425',
        test: undefined,
        message: 'cannot find value `y` in this scope',
      },
      {
        kind: 'test',
        file: 'src/lib.rs',
        line: 10,
        code: undefined,
        test: 'tests::adds',
        message: 'assertion `left == right` failed',
      },
    ]);
  });

  it('Maven, Kotlin, dotnet and Actions annotations', () => {
    const out = [
      '[ERROR] /src/main/java/App.java:[12,5] cannot find symbol',
      'e: file:///w/src/Main.kt:3:9 Unresolved reference: foo',
      '  Failed Tests.CalcTest.Adds [12 ms]',
      '  Error Message:',
      '   Assert.Equal() Failure',
      '##[error]Process completed with exit code 1.',
      '##[error]The job ran out of time',
    ].join('\n');
    const f = extractFailures(out);
    expect(f.map((x) => x.source)).toEqual(['maven', 'kotlin', 'dotnet', 'actions']);
    expect(f[2]).toMatchObject({ test: 'Tests.CalcTest.Adds', message: 'Assert.Equal() Failure' });
  });

  it('python tracebacks point at the last frame outside libraries', () => {
    const out =
      'Traceback (most recent call last):\n  File "app/run.py", line 3, in <module>\n    main()\n  File "/usr/lib/python3/site-packages/x.py", line 9, in f\n    raise\nValueError: bad input\n';
    expect(pick(out)).toEqual([
      {
        kind: 'error',
        file: 'app/run.py',
        line: 3,
        code: undefined,
        test: undefined,
        message: 'ValueError: bad input',
      },
    ]);
  });

  it('falls back to error-looking lines, ignoring "0 errors"', () => {
    const out =
      'building...\n0 errors, 0 warnings\nfatal: unable to access the repository\nhint: check the url\n';
    const f = extractFailures(out);
    expect(f).toHaveLength(1);
    expect(f[0]!.message).toBe('fatal: unable to access the repository');
    expect(f[0]!.detail).toEqual(['hint: check the url']);
  });

  it('ignores colors and progress rewrites, and does not double count', () => {
    const out =
      "\u001b[31msrc/a.ts(1,1): error TS1005: ';' expected.\u001b[0m\r\nprogress 10%\rprogress 100%\n";
    expect(extractFailures(out)).toHaveLength(1);
    expect(tail(out, 1)).toEqual(['progress 100%']);
  });
});

describe('formatFailures', () => {
  it('groups by file, caps output and counts', () => {
    const lines = Array.from(
      { length: 8 },
      (_, i) => `src/a.ts(${i + 1},1): error TS1000: problem ${i}`,
    );
    const f = extractFailures([...lines, 'src/b.ts(1,1): warning TS2000: careful'].join('\n'));
    const out = formatFailures(f, { perFile: 3 });
    expect(out.split('\n')).toEqual([
      'src/a.ts',
      '  1:1  TS1000  problem 0',
      '  2:1  TS1000  problem 1',
      '  3:1  TS1000  problem 2',
      '  … 5 more',
    ]);
    expect(countLine(f)).toBe('8 errors, 1 warning');
  });
});
