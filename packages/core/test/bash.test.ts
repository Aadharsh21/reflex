import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  allCommands,
  argv,
  BashParseError,
  parseBash,
  quoteArg,
  render,
  tryParseBash,
} from '../src/bash.ts';

/** Structural view without source positions, for comparing two parses. */
function shape(src: string): unknown {
  return JSON.parse(JSON.stringify(parseBash(src)));
}

const CORPUS = [
  'git status --porcelain',
  'git add -A && git commit -m "chore: release v1.2.3"',
  "npm test || echo 'tests failed'",
  'cat package.json | jq -r .version',
  'ls -la src/ | grep -v node_modules | wc -l',
  'cd packages/core; pnpm build',
  'FOO=bar BAZ="qux quux" node script.js --flag',
  'echo "hello $USER, today is $(date +%Y-%m-%d)"',
  'echo `git rev-parse --short HEAD`',
  'git log $(git describe --tags --abbrev=0)..HEAD --oneline',
  'npm run build > build.log 2>&1',
  'node -e "console.log(1)" &> out.txt',
  'sort < input.txt >> output.txt',
  'grep -r "TODO" src/ 2>/dev/null',
  "cat <<'EOF' > notes.md\n# Title\n$NOT_EXPANDED\nEOF",
  'cat <<EOF | tee file.txt\nline one\nline $two\nEOF',
  'cat <<-EOF\n\tindented\n\tEOF',
  'git commit -F - <<EOF && git push\nfeat: thing\n\nbody\nEOF',
  '(cd fixtures && ls)',
  '{ echo a; echo b; } > both.txt',
  'echo ${HOME}/bin ${PATH:-/usr/bin}',
  'echo $((1 + 2))',
  "echo $'tab\\there'",
  'test -f package.json && echo yes',
  '! grep -q foo bar.txt',
  'sleep 5 &',
  'echo one # a comment',
  'C:/Users/dev/project/run.sh --path "C:\\Users\\dev\\My Project"',
  'node "C:\\Program Files\\nodejs\\node.exe" --version',
  "echo 'it'\\''s'",
  'git diff --stat HEAD~1 \\\n  -- src/',
  'for_real=1 make -j4',
  'npx vitest run --reporter=dot',
  'echo a |& tee err.log',
  'find . -name "*.ts" -exec wc -l {} +',
  'a && b || c; d',
  'echo "nested $(echo "inner $(echo deep)")"',
];

describe('bash parser', () => {
  it.each(CORPUS)('round-trips: %s', (src) => {
    const once = render(parseBash(src));
    expect(shape(once)).toEqual(shape(src));
    expect(render(parseBash(once))).toBe(once);
  });

  it('extracts argv and assignments', () => {
    const list = parseBash('FOO=1 git commit -m "fix: a b" --no-verify');
    const cmd = allCommands(list)[0]!;
    expect(argv(cmd)).toEqual(['git', 'commit', '-m', 'fix: a b', '--no-verify']);
    expect(cmd.assignments.map((a) => a.value)).toEqual(['FOO=1']);
  });

  it('finds commands inside substitutions, pipelines and groups', () => {
    const list = parseBash('echo $(git push) | (curl -X POST x) && { rm -rf dist; }');
    const heads = allCommands(list).map((c) => c.words[0]?.value);
    expect(heads).toEqual(['echo', 'git', 'curl', 'rm']);
  });

  it('reads heredoc bodies', () => {
    const list = parseBash("cat <<'EOF' > a.txt\nx $y\nEOF\necho done");
    const r = allCommands(list)[0]!.redirects[0]!;
    expect(r.heredoc).toEqual({ delimiter: 'EOF', quoted: true, stripTabs: false, body: 'x $y\n' });
    expect(list.items).toHaveLength(2);
  });

  it('keeps Windows paths intact inside quotes', () => {
    const cmd = allCommands(parseBash('type "C:\\a b\\c.txt"'))[0]!;
    expect(argv(cmd)[1]).toBe('C:\\a b\\c.txt');
  });

  it('reports syntax it cannot handle', () => {
    expect(() => parseBash('echo "unclosed')).toThrow(BashParseError);
    expect(() => parseBash('(echo')).toThrow(BashParseError);
    expect(tryParseBash("echo 'x")).toBeNull();
  });

  it('quoteArg output always parses back to the same single value', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const value = s.replace(/\0/g, '');
        const cmd = allCommands(parseBash(`echo ${quoteArg(value)}`))[0]!;
        expect(argv(cmd)).toEqual(['echo', value]);
      }),
      { numRuns: 1000 },
    );
  });

  it('round-trips generated command lists', () => {
    const word = fc.oneof(
      fc.stringMatching(/^[a-z][a-z0-9._/-]{0,8}$/),
      fc.string({ maxLength: 10 }).map((s) => quoteArg(s.replace(/\0/g, ''))),
    );
    const cmd = fc.array(word, { minLength: 1, maxLength: 5 }).map((ws) => ws.join(' '));
    const op = fc.constantFrom(' && ', ' || ', '; ', ' | ');
    const list = fc
      .tuple(cmd, fc.array(fc.tuple(op, cmd), { maxLength: 4 }))
      .map(([first, rest]) => first + rest.map(([o, c]) => o + c).join(''));
    fc.assert(
      fc.property(list, (src) => {
        expect(shape(render(parseBash(src)))).toEqual(shape(src));
      }),
      { numRuns: 1000 },
    );
  });
});

describe('canonicalCommand', () => {
  it('ignores quoting style and spacing', async () => {
    const { canonicalCommand } = await import('../src/bash.ts');
    expect(canonicalCommand(`git commit -m "a b"`)).toBe(canonicalCommand(`git  commit -m 'a b'`));
    expect(canonicalCommand('git commit -m x')).not.toBe(canonicalCommand('git commit -m y'));
    expect(canonicalCommand('echo "x')).toMatch(/^raw:/);
    expect(canonicalCommand('(cd a && ls) > out')).toBe(canonicalCommand('( cd a  &&  ls ) >out'));
  });
});
