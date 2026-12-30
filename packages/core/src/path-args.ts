import { argv, type CommandList, type SimpleCommand, tryParseBash } from './bash.ts';
import { withoutKeywords } from './effects.ts';
import { inlineCode, readCode } from './inline-code.ts';
import { parsePowerShell } from './powershell.ts';

/**
 * The arguments of a command that can name a file, for the check that a command being verified
 * stays in its sandbox. A site address looks like an absolute path (`/api`), so arguments that
 * are only text are left out: what `echo` prints, the pattern `grep` looks for, a `sed` script,
 * a commit message. When in doubt an argument counts as a path.
 */
export interface PathArg {
  text: string;
  /** Text in a program (`node -e`) that is not handed straight to a call: maybe a path. */
  maybe?: boolean;
}

/** Programs that take the names of files from what they read. */
const TAKES_NAMES = /^(?:xargs|parallel|read|mapfile|readarray|eval|source|\.|cpio|tar|rsync|pax)$/;

const value = (text: string): PathArg => ({ text });

/** Positions of the arguments that are options' text (`-m <message>`) or the first operand. */
function textPositions(args: string[], optionText: RegExp, takesValue: RegExp | null): Set<number> {
  const out = new Set<number>();
  let i = 1;
  let given = false;
  let operand = -1;
  for (; i < args.length; i++) {
    const a = args[i]!;
    if (optionText.test(a)) {
      given = true;
      out.add(++i);
    } else if (takesValue?.test(a)) i++;
    else if (a === '--') {
      if (operand === -1) operand = i + 1;
      break;
    } else if (!a.startsWith('-') && a !== '' && operand === -1) operand = i;
  }
  if (!given && takesValue && operand !== -1) out.add(operand);
  return out;
}

/** Files a `sed` script writes to: `w out.txt`, `s/a/b/w out.txt`. */
function sedWrites(script: string): string[] {
  return script
    .split(/[\n;]/)
    .flatMap((s) => [
      /^\s*(?:[\d,$~+! ]|\/[^/]*\/|\{)*[wW]\s+(\S+)/.exec(s)?.[1],
      /s([/|#,@:!]).*?\1.*?\1[gpiIm0-9]*w\s+(\S+)/.exec(s)?.[2],
    ])
    .filter((f) => f !== undefined);
}

/** `args`: the command's words. `text`: whether what it prints stays text. */
function ofCommand(args: string[], printsText: boolean): PathArg[] {
  const all = (skip: Set<number>) => args.filter((_, i) => !skip.has(i)).map(value);
  const name = args[0] ?? '';
  if (name === 'echo' || name === 'printf') return printsText ? [] : args.map(value);
  if (/^(?:[ef]?grep|rg)$/.test(name))
    return all(
      textPositions(args, /^(?:-[a-zA-Z]*e|--regexp)$/, /^(?:-[ABCmgtf]|--(?:glob|type|file))$/),
    );
  if (name === 'git' && args[1] === 'grep')
    return all(new Set([...textPositions(args.slice(1), /^-e$/, /^-[ABC]$/)].map((i) => i + 1)));
  if (name === 'git' && (args[1] === 'commit' || args[1] === 'tag'))
    return all(textPositions(args, /^(?:-[a-zA-Z]*m|--message)$/, null));
  if (name === 'sed') {
    const text = textPositions(args, /^(?:-[nErsuz]*e|--expression)$/, /^(?:-f|-l|--file)$/);
    return [...all(text), ...[...text].flatMap((i) => sedWrites(args[i] ?? '')).map(value)];
  }
  if (name === 'awk') {
    const text = textPositions(args, /^$/, /^(?:-F|-v|-f)$/);
    // `print > "/etc/x"` writes a file, and `getline < "/etc/x"` reads one.
    return [...text].some((i) => /[<>]|getline/.test(args[i] ?? '')) ? args.map(value) : all(text);
  }
  if (name === 'jq') {
    const text = args.flatMap((a, i) => (/^--arg(?:json)?$/.test(a) ? [i + 1, i + 2] : []));
    return all(new Set(text));
  }
  const code = inlineCode(args);
  const reading = code?.code ? readCode(code.code, code.language) : null;
  if (reading)
    return [
      ...all(new Set([code!.index])),
      ...reading.absolute.map((a) => (a.used ? { text: a.text } : { text: a.text, maybe: true })),
    ];
  return args.map(value);
}

/** `names`: something in the command, or after it in a pipe, takes file names from text. */
function ofList(list: CommandList, names: boolean): PathArg[] {
  return list.items.flatMap(({ pipeline }) =>
    pipeline.commands.flatMap((cmd, i): PathArg[] => {
      const after = pipeline.commands.slice(i + 1);
      // Printed text stays text on its way to a file or the screen, also through `tee`.
      const piped = after.some(
        (c) => c.type !== 'command' || !/^(?:tee|cat)$/.test(argv(c)[0] ?? ''),
      );
      const redirects = cmd.redirects.flatMap((r): PathArg[] => [value(r.target.value)]);
      if (cmd.type !== 'command') return [...ofList(cmd.body, names || piped), ...redirects];
      return [...ofSimple(cmd, !names && !piped), ...redirects];
    }),
  );
}

function ofSimple(cmd: SimpleCommand, printsText: boolean): PathArg[] {
  // What `$(...)` prints becomes part of a command, so nothing in it is only text.
  const inner = [...cmd.assignments, ...cmd.words, ...cmd.redirects.map((r) => r.target)].flatMap(
    (w) => w.substitutions.flatMap((s) => ofList(s, true)),
  );
  const heredoc = cmd.redirects.find((r) => r.heredoc)?.heredoc;
  const args = withoutKeywords(argv(cmd)) ?? argv(cmd);
  const code = heredoc ? inlineCode(args) : null;
  const reading = code && code.code === null ? readCode(heredoc!.body, code.language) : null;
  return [
    ...cmd.assignments.map((w) => value(w.value.replace(/^\w+=/, ''))),
    ...ofCommand(args, printsText),
    ...(reading?.absolute ?? []).map((a) =>
      a.used ? { text: a.text } : { text: a.text, maybe: true },
    ),
    ...inner,
  ];
}

function commandNames(list: CommandList): string[] {
  return list.items.flatMap(({ pipeline }) =>
    pipeline.commands.flatMap((c) =>
      c.type === 'command' ? [(withoutKeywords(argv(c)) ?? [])[0] ?? ''] : commandNames(c.body),
    ),
  );
}

/** PowerShell cmdlets whose second argument (or `-Value`) is the text they write. */
const PS_WRITES_TEXT = /^(?:add-content|ac|set-content|sc)$/i;
const PS_PRINTS = /^(?:write-output|echo|write|write-host)$/i;

function ofPowerShell(args: string[], last: boolean): PathArg[] {
  const name = args[0] ?? '';
  if (PS_PRINTS.test(name)) return last ? [] : args.map(value);
  if (!PS_WRITES_TEXT.test(name)) return args.map(value);
  const named = args.findIndex((a) => /^-value$/i.test(a));
  if (named !== -1) return args.filter((_, i) => i !== named + 1).map(value);
  // Positions: the path, then the value. `-Path x` and other options take their own value.
  const free: number[] = [];
  let path = false;
  for (let i = 1; i < args.length; i++) {
    if (/^-(?:path|literalpath)$/i.test(args[i]!)) path = true;
    if (/^-(?:nonewline|force|passthru)$/i.test(args[i]!)) continue;
    if (/^-[a-z]/i.test(args[i]!)) i++;
    else free.push(i);
  }
  const text = free[path ? 0 : 1];
  return args.filter((_, i) => i !== text).map(value);
}

export function pathArgs(command: string, shell: 'bash' | 'powershell' = 'bash'): PathArg[] {
  if (shell === 'powershell') {
    const list = parsePowerShell(command);
    if (list)
      return list.items.flatMap((i) =>
        i.commands.flatMap((c, k) => [
          ...ofPowerShell(
            c.words.map((w) => w.value),
            k === i.commands.length - 1,
          ),
          ...c.redirects.flatMap((r) => (r.target ? [value(r.target.value)] : [])),
        ]),
      );
    // Text swapped for other text: `$c -replace '/api', '/v2'`, `$c.Replace('/api', '/v2')`.
    const q = `'(?:[^']|'')*'`;
    const swaps = new RegExp(`(-[ci]?replace\\s+|\\.Replace\\(\\s*)${q}\\s*,\\s*${q}`, 'gi');
    const rest = command.replace(swaps, '$1');
    return [...rest.matchAll(/(?:^|[\s'"(,])([^\s'"();,|&]+)/g)].map((m) => value(m[1]!));
  }
  const list = tryParseBash(command);
  if (!list)
    return [...command.matchAll(/(?:^|[\s'"(>])([^\s'";|&()<>]+)/g)].map((m) => value(m[1]!));
  return ofList(
    list,
    commandNames(list).some((n) => TAKES_NAMES.test(n)),
  );
}
