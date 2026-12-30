import {
  classifyArgv,
  type EffectClass,
  maxEffect,
  type ShellEffect,
  usesNetwork,
} from './effects.ts';
import { inlineCode } from './inline-code.ts';

/**
 * A small reader for the PowerShell commands Claude Code runs through its PowerShell tool on
 * Windows (the Bash tool needs Git for Windows; the PowerShell tool does not).
 *
 * It handles what recorded commands mostly are: native programs and cmdlets with arguments,
 * single and double quotes, here-strings, backtick escapes, `;`, `&&`, `||`, pipes, redirects,
 * and `if ($?) { ... }` blocks (read as `&&`). Other script blocks, subexpressions and type
 * literals are reported as not simple, which makes the command `unknown` and keeps it verbatim
 * in scripts. Nothing is evaluated.
 */

export interface PsWord {
  text: string;
  value: string;
  /** Contains a `$variable` (in bare or double-quoted text): not a literal. */
  expands: boolean;
  start: number;
  end: number;
}

export interface PsCommand {
  words: PsWord[];
  redirects: { op: string; target: PsWord | null }[];
}

export interface PsList {
  items: { commands: PsCommand[]; op: ';' | '&&' | '||' | null }[];
}

const COMPLEX = /[{}()]|@['"({]|\$\(|^\[|\s\[[A-Za-z]/;
/** A here-string: `@'` or `@"`, a line break, the text, a line break, then `'@` or `"@`. */
const HERE = /@(['"])\r?\n[\s\S]*?\r?\n\1@/g;
/** `if ($?) {` and `if ($LASTEXITCODE -eq 0) {`: run the block when the last command worked. */
const IF_OK = /^if\s*\(\s*(?:\$\?|\$LASTEXITCODE\s+-eq\s+0)\s*\)\s*\{/i;

/** Whether `src` is simple apart from here-strings and `if ($?) { ... }` blocks. */
function simple(src: string): boolean {
  let m = src.replace(HERE, "''");
  let blocks = 0;
  m = m.replace(new RegExp(IF_OK.source.slice(1), 'gi'), () => {
    blocks++;
    return ';';
  });
  for (let n = 0; n < blocks; n++) {
    const close = m.indexOf('}');
    if (close === -1) return false;
    m = `${m.slice(0, close)};${m.slice(close + 1)}`;
  }
  // Quoted text is data: `"chore(release): 1.3.0"` is not a subexpression (`"$(...)"` still is).
  m = m.replace(/'[^']*'/g, "''").replace(/"(?:[^"`$]|`[\s\S]|\$(?!\())*"/g, '""');
  return !COMPLEX.test(m);
}

/** Parse a PowerShell command; null when it uses syntax beyond simple commands. */
export function parsePowerShell(src: string): PsList | null {
  if (!simple(src)) return null;
  let blocks = 0;
  const items: PsList['items'] = [];
  let commands: PsCommand[] = [];
  let cur: PsCommand = { words: [], redirects: [] };
  let i = 0;
  const flushCommand = () => {
    if (cur.words.length || cur.redirects.length) commands.push(cur);
    cur = { words: [], redirects: [] };
  };
  const flushItem = (op: ';' | '&&' | '||' | null) => {
    flushCommand();
    if (commands.length) items.push({ commands, op });
    commands = [];
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
    } else if (c === '#') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '\n' || c === ';') {
      flushItem(';');
      i++;
    } else if (cur.words.length === 0 && IF_OK.test(src.slice(i))) {
      // The block runs only if the previous command worked: as with `&&`.
      const prev = commands.length > 0 ? commands : items.at(-1)?.commands;
      if (commands.length > 0) flushItem('&&');
      else if (items.length > 0 && prev) items.at(-1)!.op = '&&';
      i += IF_OK.exec(src.slice(i))![0].length;
      blocks++;
    } else if (c === '}' && blocks > 0) {
      flushItem(';');
      blocks--;
      i++;
    } else if (src.startsWith('&&', i) || src.startsWith('||', i)) {
      flushItem(src.startsWith('&&', i) ? '&&' : '||');
      i += 2;
    } else if (c === '|') {
      flushCommand();
      i++;
    } else if (c === '&' && cur.words.length === 0) {
      i++; // call operator: `& 'C:\tools\x.exe' args`
    } else {
      const redirect = /^(?:[1-6*]?>>?(?:&[12])?|<)/.exec(src.slice(i));
      if (redirect && (cur.words.length > 0 || c === '>')) {
        i += redirect[0].length;
        if (/&[12]$/.test(redirect[0])) {
          cur.redirects.push({ op: redirect[0], target: null });
          continue;
        }
        while (src[i] === ' ' || src[i] === '\t') i++;
        const w = readWord(src, i);
        if (!w) return null;
        cur.redirects.push({ op: redirect[0], target: w });
        i = w.end;
        continue;
      }
      const w = readWord(src, i);
      if (!w) return null;
      // A here-string where a command name goes is an expression, not a command.
      if (cur.words.length === 0 && /^@['"]/.test(w.text)) return null;
      cur.words.push(w);
      i = w.end;
    }
  }
  flushItem(null);
  const last = items.at(-1);
  if (last) last.op = null;
  return { items };
}

function readWord(src: string, start: number): PsWord | null {
  let i = start;
  let value = '';
  let expands = false;
  const here = /^@(['"])\r?\n([\s\S]*?)\r?\n\1@/.exec(src.slice(start));
  if (here) {
    // The text between the line breaks, as written (`@"` would expand `$x`, like `"`).
    const body = here[2]!;
    return {
      text: here[0],
      value: body,
      expands: here[1] === '"' && /\$[A-Za-z_{(]/.test(body),
      start,
      end: start + here[0].length,
    };
  }
  while (i < src.length) {
    const c = src[i]!;
    if (' \t\r\n;|'.includes(c) || src.startsWith('&&', i) || (c === '>' && value !== '')) break;
    // PowerShell ends a token that opens with a quote at its closing quote: `'a'b` and `"a"'b'`
    // are two arguments, while `a'b'` is one (PowerShell/PowerShell#15888).
    const opensToken = i === start;
    if (c === '`') {
      const n = src[i + 1] ?? '';
      value += n === 'n' ? '\n' : n === 't' ? '\t' : n;
      i += 2;
    } else if (c === "'") {
      let j = i + 1;
      for (;;) {
        if (j >= src.length) return null;
        if (src[j] === "'" && src[j + 1] === "'") {
          value += "'";
          j += 2;
        } else if (src[j] === "'") break;
        else value += src[j++];
      }
      i = j + 1;
      if (opensToken) break;
    } else if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '`') {
          const n = src[j + 1] ?? '';
          value += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          j += 2;
          continue;
        }
        if (src[j] === '$' && /[A-Za-z_{]/.test(src[j + 1] ?? '')) expands = true;
        value += src[j++];
      }
      if (j >= src.length) return null;
      i = j + 1;
      if (opensToken) break;
    } else {
      if (c === '$' && /[A-Za-z_{:]/.test(src[i + 1] ?? '')) expands = true;
      value += c;
      i++;
    }
  }
  if (i === start) return null;
  return { text: src.slice(start, i), value, expands, start, end: i };
}

/** Quote a value so PowerShell passes it as exactly one literal argument. */
export function quotePs(value: string): string {
  if (/^[A-Za-z][A-Za-z0-9_./\\:-]*$/.test(value)) return value;
  return `'${value.replace(/'/g, "''")}'`;
}

/** Quoting-independent key for a PowerShell command (see `canonicalCommand` for Bash). */
export function canonicalPowerShell(command: string): string {
  const list = parsePowerShell(command);
  if (!list) return `ps-raw:${command.trim().replace(/\s+/g, ' ')}`;
  return JSON.stringify(
    list.items.map((i) => [
      i.commands.map((c) => [
        c.words.map((w) => w.value),
        c.redirects.map((r) => [r.op, r.target?.value ?? null]),
      ]),
      i.op,
    ]),
  );
}

const PS_READ = new Set(
  'get-childitem gci ls dir get-content gc cat type get-item gi get-location gl pwd test-path select-string sls measure-object measure select-object select where-object where sort-object sort format-table ft format-list fl out-string convertto-json convertfrom-json resolve-path rvpa split-path join-path compare-object get-command gcm get-process gps ps get-date get-filehash get-help help get-member gm get-variable gv get-psdrive get-service gsv'.split(
    ' ',
  ),
);
const PS_PURE = new Set(
  'write-output echo write write-host write-verbose write-information set-location cd sl chdir push-location pushd pop-location popd start-sleep sleep out-null clear-host cls'.split(
    ' ',
  ),
);
const PS_LOCAL_WRITE = new Set(
  'set-content sc add-content ac out-file new-item ni mkdir md remove-item rm del erase rd rmdir ri copy-item cp copy cpi move-item mv move mi rename-item ren rni set-item si clear-content clc expand-archive compress-archive tee-object tee'.split(
    ' ',
  ),
);
const PS_UNKNOWN = new Set(
  'start-process saps start invoke-expression iex invoke-command icm stop-process kill spps set-executionpolicy invoke-item ii'.split(
    ' ',
  ),
);
const PS_WEB = new Set(['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm']);

function psParam(args: string[], ...names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!.toLowerCase();
    for (const n of names) {
      if (a === n) return args[i + 1];
      if (a.startsWith(`${n}:`)) return args[i]!.slice(n.length + 1);
    }
  }
  return undefined;
}

/** Classify one PowerShell command line (cmdlets and native programs). */
export function classifyPowerShellArgv(args: string[]): [EffectClass, string] {
  if (args.length === 0) return ['pure', 'empty command'];
  const name = (args[0]!.replace(/\\/g, '/').split('/').pop() ?? '')
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|ps1)$/, '');
  const rest = args.slice(1);
  if (PS_WEB.has(name)) {
    const method = (psParam(rest, '-method') ?? 'get').toLowerCase();
    if (
      !['get', 'head', 'options'].includes(method) ||
      psParam(rest, '-body', '-infile') !== undefined
    ) {
      return ['external', `${name} sends a request`];
    }
    return psParam(rest, '-outfile') !== undefined
      ? ['local-write', `${name} saves a file`]
      : ['read', `${name} GET`];
  }
  if (name === 'send-mailmessage') return ['external', 'sends mail'];
  if (PS_PURE.has(name)) return ['pure', `${name} is pure`];
  if (PS_READ.has(name)) return ['read', `${name} reads`];
  if (PS_LOCAL_WRITE.has(name)) return ['local-write', `${name} changes files`];
  if (PS_UNKNOWN.has(name)) return ['unknown', `${name} can run anything`];
  if (/^[a-z]+-[a-z]+$/.test(name)) {
    const verb = name.split('-')[0]!;
    if (
      [
        'get',
        'test',
        'find',
        'search',
        'measure',
        'select',
        'show',
        'read',
        'resolve',
        'compare',
        'format',
        'convertto',
        'convertfrom',
      ].includes(verb)
    )
      return ['read', `${verb}- cmdlet`];
  }
  return classifyArgv(args);
}

/** .NET calls a small script may make, by effect. Anything else keeps a script `unknown`. */
const NET_READ =
  /^\[(?:System\.)?IO\.(?:File|Path|Directory)\]::(?:ReadAllText|ReadAllLines|ReadAllBytes|Exists|GetFileName|GetFileNameWithoutExtension|GetExtension|GetDirectoryName|Combine|GetFiles|GetDirectories)$/i;
const NET_WRITE =
  /^\[(?:System\.)?IO\.File\]::(?:WriteAllText|WriteAllLines|AppendAllText|AppendAllLines)$/i;
const STRING_METHODS = new Set(
  'replace trim trimend trimstart split contains tolower toupper startswith endswith substring indexof join length count'.split(
    ' ',
  ),
);

/**
 * The effect of a small PowerShell script the command reader does not take (`foreach ($f in
 * 'a','b') { $c = [IO.File]::ReadAllText($f); [IO.File]::WriteAllText($f, $c.Replace(..)) }`),
 * or null when it does anything this does not know. Allowed: `foreach` and `if` blocks,
 * variables, string methods, the `[IO.File]` calls above, and plain commands (classified as
 * usual). Nothing is evaluated; the result is the most a step can do, never less.
 */
export function classifyScript(src: string): ShellEffect | null {
  // Blank quoted text so its contents cannot look like code.
  const code = src
    .replace(HERE, "''")
    .replace(/'(?:[^']|'')*'/g, "''")
    // Double-quoted text that only expands plain variables (`"$PWD/$f"`) runs no code.
    .replace(/"(?:[^"`$]|`[\s\S]|\$(?=[A-Za-z_]))*"/g, '""');
  // Subexpressions, and double-quoted text left unblanked (it expands more than a variable).
  if (/\$\(/.test(code) || code.replace(/""/g, '').includes('"')) return null;
  // Blocks only where a loop, a branch or a filter opens them (not `& { }` or `-ScriptBlock`).
  for (let i = code.indexOf('{'); i !== -1; i = code.indexOf('{', i + 1)) {
    const head = code.slice(0, i);
    if (
      !/(?:foreach\s*\([^()]*\)|(?:else)?if\s*\((?:[^()]|\([^()]*\))*\)|else|Where-Object|\?)\s*$/i.test(
        head,
      )
    )
      return null;
  }
  let effect: EffectClass = 'pure';
  const commands: ShellEffect['commands'] = [];
  // Statements split at `;`, newlines and braces; block heads are checked on their own.
  for (const raw of code.split(/[;\n{}]/)) {
    const st = raw.trim();
    if (st === '') continue;
    if (/^foreach\s*\(\s*\$\w+\s+in\s+[^()]*\)$/i.test(st)) continue;
    if (
      /^(?:if|elseif)\s*\(\s*(?:-not\s+)?\$[\w?]+(?:\s+-(?:eq|ne)\s+(?:\$\w+|\d+|''|""))?\s*\)$/i.test(
        st,
      )
    )
      continue;
    if (/^else$/i.test(st)) continue;
    // `$x = <expr>` or a bare expression statement: only known calls and string methods.
    const expr = st.replace(/^\$\w+\s*=\s*/, '');
    // An expression starts with a type, a variable, a string or a number; `$x = Remove-Item a`
    // assigns a command's output, so that command is classified like any other below.
    if (/^(?:[[$]|''|""|\d)/.test(expr)) {
      let own: EffectClass = 'pure';
      for (const m of expr.matchAll(/\[[\w.]+\]::\w+/g)) {
        if (NET_WRITE.test(m[0])) own = maxEffect(own, 'local-write');
        else if (NET_READ.test(m[0])) own = maxEffect(own, 'read');
        else return null;
      }
      for (const m of expr.matchAll(/\.(\w+)\s*\(/g))
        if (!STRING_METHODS.has(m[1]!.toLowerCase())) return null;
      if (/[[\]](?!::)/.test(expr.replace(/\[[\w.]+\]::\w+/g, ''))) return null;
      if (/\|/.test(expr)) return null;
      commands.push({ argv: [st], effect: own, reason: 'script expression' });
      effect = maxEffect(effect, own);
      continue;
    }
    // Anything else must be a plain command line.
    if (!parsePowerShell(expr)) return null;
    const inner = classifyPowerShell(expr);
    commands.push(...inner.commands);
    effect = maxEffect(effect, inner.effect);
  }
  return { effect, commands, parsed: false };
}

export function classifyPowerShell(command: string): ShellEffect {
  const list = parsePowerShell(command);
  if (!list) return classifyScript(command) ?? { effect: 'unknown', commands: [], parsed: false };
  const commands: ShellEffect['commands'] = [];
  let effect: EffectClass = 'pure';
  for (const item of list.items) {
    for (const c of item.commands) {
      const argv = c.words.map((w) => w.value);
      let [e, reason] = argv.length
        ? classifyPowerShellArgv(argv)
        : (['pure', 'empty'] as [EffectClass, string]);
      // `node -e "...$x..."`: what the code says is only known once PowerShell fills it in.
      const code = inlineCode(argv);
      if (code && c.words[code.index]?.expands) [e, reason] = ['unknown', 'runs arbitrary code'];
      for (const r of c.redirects) {
        const t = r.target?.value.toLowerCase();
        if (r.op.includes('>') && t && t !== '$null' && t !== 'nul') {
          if (maxEffect(e, 'local-write') !== e) reason = 'redirects output to a file';
          e = maxEffect(e, 'local-write');
        }
      }
      commands.push({ argv, effect: e, reason });
      effect = maxEffect(effect, e);
    }
  }
  return { effect, commands, parsed: true };
}

/** True when a PowerShell command probably reaches the network (replayed during verification). */
export function powerShellUsesNetwork(command: string): boolean {
  const list = parsePowerShell(command);
  if (!list) {
    // A small script is as networked as the commands in it; one this cannot read may be.
    const script = classifyScript(command);
    if (!script) return true;
    return script.commands.some(
      (c) =>
        c.reason !== 'script expression' &&
        powerShellUsesNetwork(c.argv.map((a) => quotePs(a)).join(' ')),
    );
  }
  return list.items.some((i) =>
    i.commands.some((c) => {
      const argv = c.words.map((w) => w.value);
      const name = (argv[0] ?? '').toLowerCase();
      if (PS_WEB.has(name) || name === 'send-mailmessage') return true;
      return usesNetwork(
        argv
          .map((a) => (/^[A-Za-z0-9_./:=@+-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`))
          .join(' '),
      );
    }),
  );
}
