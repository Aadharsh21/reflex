// biome-ignore-all lint/suspicious/noTemplateCurlyInString: this file writes TypeScript source that contains template literals

import { classifyShell } from '@reflex/core/effects';
import type { CodePlace } from '@reflex/core/inline-code';
import { classifyPowerShell } from '@reflex/core/powershell';
import { PATH_PARTS, substitute } from './generalize.ts';
import type { Binding, Extraction, Part, ScriptPlan, StepPlan, Template } from './plan.ts';

/**
 * Deterministic code generation: a ScriptPlan becomes one readable TypeScript file against the
 * runtime SDK. Named steps, a comment for each step Claude described, params with
 * descriptions, and small helpers only when used.
 */

function quote(s: string): string {
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}'`;
}

function escapeTemplate(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

/**
 * A step name with parameter placeholders ("Bump <bump> version") becomes a template literal,
 * so a run shows the value it used ("Bump patch version"), not the placeholder.
 */
function stepName(name: string, ctx: Ctx): string {
  const params = new Map(
    [...ctx.byId.values()].filter((b) => b.kind === 'param').map((b) => [b.name, b.id]),
  );
  if (
    !/<[A-Za-z_]\w*>/.test(name) ||
    ![...name.matchAll(/<([A-Za-z_]\w*)>/g)].some((m) => params.has(m[1]!))
  )
    return quote(name);
  const parts = name.split(/(<[A-Za-z_]\w*>)/);
  return `\`${parts
    .map((p) => {
      const id = /^<([A-Za-z_]\w*)>$/.exec(p)?.[1];
      return id && params.has(id) ? `\${${expr(params.get(id)!, ctx)}}` : escapeTemplate(p);
    })
    .join('')}\``;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

function regexLiteral(source: string): string {
  return `/${source.replace(/(^|[^\\])\//g, '$1\\/')}/m`;
}

interface Ctx {
  byId: Map<string, Binding>;
  sourceVar: Map<number, string>;
  helpers: Set<'pick' | 'bump' | 'next' | 'lines' | 'sortLines' | 'inJson' | PlaceKind>;
  uses: Set<string>;
}

function expr(id: string, ctx: Ctx): string {
  const b = ctx.byId.get(id);
  if (!b) throw new Error(`unknown binding ${id}`);
  switch (b.kind) {
    case 'param':
      ctx.uses.add('params');
      return `params.${b.name}`;
    case 'env':
      ctx.uses.add('env');
      return b.env ?? 'env.today()';
    case 'judgment':
      return b.name;
    case 'derived': {
      const d = b.derived!;
      if ('from' in d) return b.name;
      const inner = expr(d.of, ctx);
      switch (d.transform) {
        case 'lower':
          return `${inner}.toLowerCase()`;
        case 'upper':
          return `${inner}.toUpperCase()`;
        case 'capitalize':
          return `(${inner}.charAt(0).toUpperCase() + ${inner}.slice(1))`;
        case 'folder':
        case 'no-ext':
        case 'route':
        case 'stem':
          return `${inner}.replace(${PATH_PARTS[d.transform]}, '')`;
        case 'regex-escape':
          return `${inner}.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')`;
        default:
          ctx.helpers.add('bump');
          return `bumpVersion(${inner}, '${d.transform.slice(5)}')`;
      }
    }
  }
}

/** Whether a value comes from what the user typed. */
function typed(id: string, ctx: Ctx): boolean {
  const b = ctx.byId.get(id);
  return b?.kind === 'param' || (!!b?.derived && 'of' in b.derived && typed(b.derived.of, ctx));
}

/** A JS string expression for a template. */
function jsString(t: Template, ctx: Ctx, json = false): string {
  // Between quotes in a JSON file, a value's own quotes are escaped.
  if (json && t.some((p) => 'ref' in p)) {
    let before = '';
    return `\`${t
      .map((p) => {
        if ('lit' in p) {
          before += p.lit;
          return escapeTemplate(p.lit);
        }
        const quoted = (before.replace(/\\./g, '').match(/"/g) ?? []).length % 2 === 1;
        if (!quoted || !typed(p.ref, ctx)) return `\${${expr(p.ref, ctx)}}`;
        ctx.helpers.add('inJson');
        return `\${inJson(${expr(p.ref, ctx)})}`;
      })
      .join('')}\``;
  }
  if (t.length === 0) return "''";
  if (t.length === 1 && 'ref' in t[0]!) return expr(t[0].ref, ctx);
  if (t.every((p) => 'lit' in p) && !t.some((p) => 'lit' in p && p.lit.includes('\n'))) {
    return quote(t.map((p) => ('lit' in p ? p.lit : '')).join(''));
  }
  return `\`${t.map((p) => ('lit' in p ? escapeTemplate(p.lit) : `\${${expr(p.ref, ctx)}}`)).join('')}\``;
}

/** An `sh` or `ps` tagged template: literal parts are shell source, references are quoted. */
function shTemplate(t: Template, ctx: Ctx, tag = 'sh'): string {
  const value = (p: Exclude<Part, { lit: string }>) =>
    p.code ? inCode(p.ref, p.code, ctx) : expr(p.ref, ctx);
  // Values in a quoted heredoc body go in as plain text: the whole command is built here.
  if (t.some((p) => 'raw' in p && p.raw))
    return `${tag}.raw(\`${t
      .map((p) =>
        'lit' in p
          ? escapeTemplate(p.lit)
          : p.quote === "'"
            ? `\${String(${value(p)}).replace(/['\\u2018-\\u201b]/g, '$&$&')}`
            : `\${${p.code ? value(p) : `String(${value(p)})`}}`,
      )
      .join('')}\`)`;
  return `${tag}\`${t.map((p) => ('lit' in p ? escapeTemplate(p.lit) : `\${${value(p)}}`)).join('')}\``;
}

type PlaceKind = Exclude<
  CodePlace extends infer P ? (P extends `${infer K}:${string}` ? K : P) : never,
  'json'
>;

/**
 * How a value is written into the code of a small program (`node -e`, `sed`), for each
 * place it can stand in, so that it cannot end the text around it or become code.
 */
export const IN_CODE: Record<
  PlaceKind,
  {
    name: string;
    doc: string;
    body: string[];
    /** Also takes the sign that ends the text. */
    end?: true;
  }
> = {
  string: {
    name: 'inCode',
    doc: 'A value as it is written inside a string of a small program.',
    body: [
      String.raw`return String(value).replace(/[\\'"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r');`,
    ],
  },
  template: {
    name: 'inTemplate',
    doc: 'A value as it is written between backquotes in JavaScript.',
    body: [String.raw`return String(value).replace(/[\\${'`'}$]/g, '\\$&');`],
  },
  format: {
    name: 'inFormat',
    doc: 'A value as it is written inside a Python f-string.',
    body: [
      String.raw`return String(value).replace(/[\\'"]/g, '\\$&').replace(/[{}]/g, '$&$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r');`,
    ],
  },
  comment: {
    name: 'inComment',
    doc: 'A value as it is written in a comment, which it cannot end.',
    body: [String.raw`return String(value).replace(/[\r\n\u2028\u2029]|\*\//g, ' ');`],
  },
  member: {
    name: 'asMember',
    doc: 'A dotted key as code: `.cart.promo`, or `["free-shipping"]` for what is not a name.',
    body: [
      "const keys = String(value).split('.');",
      "if (keys.includes('')) throw new Error(`Cannot use ${JSON.stringify(value)} as a key in the program`);",
      String.raw`return keys.map((k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? ${'`.${k}`'} : ${'`[${JSON.stringify(k)}]`'})).join('');`,
    ],
  },
  key: {
    name: 'asKey',
    doc: 'A key of an object as code, in quotes when it is not a name.',
    body: [
      String.raw`return /^[A-Za-z_$][\w$]*$/.test(String(value)) ? String(value) : JSON.stringify(String(value));`,
    ],
  },
  name: {
    name: 'asName',
    doc: 'A name in a small program. Anything else would be code, so it stops the run.',
    body: [
      String.raw`if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(String(value)))`,
      '  throw new Error(`Cannot use ${JSON.stringify(value)} as a name in the program`);',
      'return String(value);',
    ],
  },
  part: {
    name: 'inName',
    doc: 'A piece of a name in a small program. Anything else would be code, so it stops the run.',
    body: [
      String.raw`if (!/^[\w$]+$/.test(String(value)))`,
      '  throw new Error(`Cannot use ${JSON.stringify(value)} in a name in the program`);',
      'return String(value);',
    ],
  },
  number: {
    name: 'asNumber',
    doc: 'A number in a small program. Anything else would be code, so it stops the run.',
    body: [
      String.raw`if (!/^\d+(?:\.\d+)?$/.test(String(value)))`,
      '  throw new Error(`Cannot use ${JSON.stringify(value)} as a number in the program`);',
      'return String(value);',
    ],
  },
  plain: {
    name: 'asPlain',
    doc: 'Text without signs that mean something in a pattern or a raw string.',
    body: [
      String.raw`if (!/^[\p{L}\p{N}_ :,@#%=<>&;~!-]*$/u.test(String(value)))`,
      '  throw new Error(`Cannot use ${JSON.stringify(value)} in the text of the program`);',
      'return String(value);',
    ],
  },
  line: {
    name: 'inLine',
    doc: 'Text that ends with its line, such as a file name in a sed script.',
    body: [
      String.raw`if (/[\r\n]/.test(String(value)))`,
      '  throw new Error(`Cannot use ${JSON.stringify(value)} in the text of the program`);',
      'return String(value);',
    ],
  },
  awk: {
    name: 'inAwk',
    doc: 'Text in an awk program, without signs that could end it there.',
    body: [
      String.raw`if (!/^[\p{L}\p{N}_ .:,@#%=/+~!?^-]*$/u.test(String(value)))`,
      '  throw new Error(`Cannot use ${JSON.stringify(value)} in the text of the program`);',
      'return String(value);',
    ],
  },
  sedPattern: {
    name: 'inPattern',
    doc: 'A value in a sed pattern that ends with `end`, which it cannot end.',
    end: true,
    body: [
      String.raw`return String(value).replace(/\\[.*[\]^$/]|[\s\S]/g, (c) =>`,
      String.raw`  c === '\n' ? '\\n' : c === end || /^[\\[*]$/.test(c) ? ${'`\\\\${c}`'} : c,`,
      ');',
    ],
  },
  sedReplacement: {
    name: 'inReplacement',
    doc: 'A value in the new text of a sed command that ends with `end`, which it cannot end.',
    end: true,
    body: [
      String.raw`return String(value).replace(/[\s\S]/g, (c) => (c === end || /[\\&\n]/.test(c) ? ${'`\\\\${c}`'} : c));`,
    ],
  },
  sedText: {
    name: 'inSedText',
    doc: 'A value in lines that a sed script adds.',
    body: [String.raw`return String(value).replace(/[\\\n]/g, '\\$&');`],
  },
};

function inCode(ref: string, place: CodePlace, ctx: Ctx): string {
  const [kind, end] = place.replace(/^json:/, '').split(/:(.+)/) as [PlaceKind, string?];
  ctx.helpers.add(kind);
  // A value from a file or an output has its JSON escapes already.
  const json = place.startsWith('json:') && typed(ref, ctx);
  if (json) ctx.helpers.add('inJson');
  const value = json ? `inJson(${expr(ref, ctx)})` : expr(ref, ctx);
  return `${IN_CODE[kind].name}(${value}${end ? `, ${quote(end)}` : ''})`;
}

function extraction(how: Extraction, source: string, what: string, ctx: Ctx): string {
  ctx.helpers.add('pick');
  switch (how.type) {
    case 'trim':
      return `pick(${source}.trim(), ${quote(what)})`;
    case 'regex':
      return `pick(${regexLiteral(how.source)}.exec(${source})?.[1], ${quote(what)})`;
    case 'json': {
      const path = how.path
        .map((k) =>
          typeof k === 'number' ? `?.[${k}]` : IDENTIFIER.test(k) ? `?.${k}` : `?.[${quote(k)}]`,
        )
        .join('');
      return `pick(JSON.parse(${source})${path}, ${quote(what)})`;
    }
    case 'next':
      ctx.helpers.add('next');
      return `pick(next(${regexLiteral(how.source)}, ${source}, ${how.width}), ${quote(what)})`;
    case 'sorted':
      ctx.helpers.add('sortLines');
      return `pick(sortLines(${source}, ${how.unique}, ${how.nocase}), ${quote(what)})`;
    case 'lines':
      ctx.helpers.add('lines');
      return `pick(lines(${regexLiteral(how.source)}, ${source}, ${quote(how.prefix)}, ${how.until !== undefined ? quote(how.until) : 'undefined'}${how.format !== undefined ? `, ${quote(how.format)}` : ''}), ${quote(what)})`;
  }
}

function paramSchema(b: Binding): string {
  const p = b.param!;
  const desc = p.description || `recorded as ${b.value}`;
  let s: string;
  switch (p.type) {
    case 'enum': {
      const options = p.options?.includes(b.value) ? p.options : [...(p.options ?? []), b.value];
      s = `z.enum([${options.map(quote).join(', ')}])`;
      break;
    }
    case 'boolean':
      s = 'z.boolean()';
      break;
    case 'number':
      s = 'z.number()';
      break;
    default:
      s = 'z.string().min(1)';
  }
  if (!p.required) {
    const v =
      p.type === 'boolean'
        ? String(/^(?:true|yes|on)$/.test(b.value))
        : p.type === 'number'
          ? b.value
          : quote(b.value);
    s += `.default(${v})`;
  }
  return `${s}.describe(${quote(desc)})`;
}

function header(plan: ScriptPlan): string {
  const lines = [
    `${plan.intent.split('\n')[0]}`,
    '',
    `Compiled by Reflex from episode ${plan.episodeId}, recorded ${new Date(plan.recordedAt).toISOString().slice(0, 10)}.`,
  ];
  const params = plan.bindings.filter((b) => b.kind === 'param');
  const holes = plan.bindings.filter((b) => b.kind === 'judgment');
  if (params.length) {
    lines.push('', 'Parameters (recorded values):');
    for (const b of params) lines.push(`  ${b.name}: ${JSON.stringify(b.value)}`);
  }
  if (holes.length)
    lines.push('', `AI holes: ${holes.map((h) => h.judgment!.purpose).join('; ')}.`);
  return `/**\n${lines.map((l) => ` *${l ? ` ${l.replace(/\*\//g, '*\\/')}` : ''}`).join('\n')}\n */`;
}

const changes = (s: StepPlan): boolean => {
  if (s.kind === 'write' || s.kind === 'edit') return true;
  if (s.kind !== 'sh') return false;
  const { effect } = (s.shell === 'powershell' ? classifyPowerShell : classifyShell)(s.command);
  return effect !== 'pure' && effect !== 'read';
};

/**
 * Conditions that all hold when the task was already done with these parameters: a replacement
 * whose old and new text are now the same, an inserted line that is already in its file. Running
 * the steps again would repeat the insertion (a second `## 1.8.0` in the changelog).
 */
function alreadyDone(plan: ScriptPlan, ctx: Ctx): string[] {
  const first = plan.steps.findIndex(changes);
  if (first === -1) return [];
  const before = new Set(
    plan.steps.slice(0, first).flatMap((s) => (s.when || s.kind === 'write' ? [] : [s.seq])),
  );
  /** Known before the first change: a parameter, a date, or read by an earlier step. */
  const known = (id: string): boolean => {
    const b = ctx.byId.get(id);
    if (!b || b.kind === 'judgment') return false;
    if (b.kind !== 'derived') return true;
    return 'from' in b.derived! ? before.has(b.derived.from) : known(b.derived!.of);
  };
  const fromParam = (id: string): boolean => {
    const b = ctx.byId.get(id);
    if (b?.kind === 'param') return true;
    return b?.kind === 'derived' && 'of' in b.derived! && fromParam(b.derived.of);
  };
  const refs = (t: Template) => t.flatMap((p) => ('ref' in p ? [p.ref] : []));
  const out = new Set<string>();
  let inserts = false;
  for (const s of plan.steps) {
    if (s.kind !== 'edit' || s.when) continue;
    for (const h of s.hunks) {
      if (!refs(s.path).every(known)) continue;
      const at = insertedLine(h.old, h.new, fromParam);
      if (at) {
        inserts = true;
        const text = `(await fs.read(${jsString(s.path, ctx)}).catch(() => '')).split(/\\r?\\n/)`;
        const line = jsString(at.line, ctx);
        out.add(
          at.whole
            ? `${text}.includes(${at.line.length === 1 ? `String(${line})` : line})`
            : `${text}.some((l) => l.startsWith(${line}))`,
        );
      } else if (
        [...refs(h.old), ...refs(h.new)].every(known) &&
        refs(h.new).some(fromParam) &&
        refs(h.old).some((r) => !fromParam(r))
      )
        out.add(`${jsString(h.old, ctx)} === ${jsString(h.new, ctx)}`);
    }
  }
  // Replacing a value with itself is harmless; only an insertion does damage the second time.
  return inserts ? [...out] : [];
}

/**
 * The first line an edit adds that names a parameter (`## ${params.version}`), up to anything
 * only known at run time (a date, a value read from a file); null when the edit adds no such line.
 */
function insertedLine(
  old: Template,
  next: Template,
  fromParam: (id: string) => boolean,
): { line: Template; whole: boolean } | null {
  const lines = (t: Template): Template[] => {
    const out: Template[] = [[]];
    for (const p of t) {
      if ('ref' in p) {
        out.at(-1)!.push(p);
        continue;
      }
      p.lit.split(/\r?\n/).forEach((text, i) => {
        if (i > 0) out.push([]);
        if (text) out.at(-1)!.push({ lit: text });
      });
    }
    return out;
  };
  const had = new Set(lines(old).map((l) => JSON.stringify(l)));
  const all = lines(next);
  // An insertion keeps every whole line it was anchored on.
  if (![...had].every((l) => all.some((x) => JSON.stringify(x) === l))) return null;
  for (const l of all) {
    if (had.has(JSON.stringify(l))) continue;
    const cut = l.findIndex((p) => 'ref' in p && !fromParam(p.ref));
    const line = cut === -1 ? l : l.slice(0, cut);
    if (line.some((p) => 'ref' in p)) return { line, whole: cut === -1 };
  }
  return null;
}

export function synthesize(plan: ScriptPlan): string {
  const ctx: Ctx = {
    byId: new Map(plan.bindings.map((b) => [b.id, b])),
    sourceVar: new Map(),
    helpers: new Set(),
    uses: new Set(),
  };
  const body: string[] = [];
  const declared = new Set<string>();

  const declareDerived = (seq: number, source: string, label: string) => {
    for (const b of plan.bindings) {
      if (
        b.kind === 'derived' &&
        b.derived &&
        'from' in b.derived &&
        b.derived.from === seq &&
        !declared.has(b.id)
      ) {
        declared.add(b.id);
        body.push(
          `    const ${b.name} = ${extraction(b.derived.how, source, `${b.name} in ${label}`, ctx)};`,
        );
      }
    }
  };

  const declareHoles = (s: StepPlan) => {
    const refs: string[] = [];
    if (s.kind === 'write') refs.push(...s.content.flatMap((p) => ('ref' in p ? [p.ref] : [])));
    if (s.kind === 'edit')
      refs.push(...s.hunks.flatMap((h) => h.new.flatMap((p) => ('ref' in p ? [p.ref] : []))));
    for (const r of refs) {
      const b = ctx.byId.get(r);
      if (b?.kind !== 'judgment' || declared.has(b.id)) continue;
      declared.add(b.id);
      ctx.uses.add('hole');
      const j = b.judgment!;
      const inputs = j.inputs
        .map((seq) => ctx.sourceVar.get(seq))
        .filter((v): v is string => v !== undefined);
      const input =
        inputs.length === 1
          ? inputs[0]!
          : `{ ${inputs.map((v, i) => `input${i + 1}: ${v}`).join(', ')} }`;
      body.push(`    // Judgment: written fresh each run from the step output above.`);
      body.push(`    const ${b.name} = await hole.write(${quote(j.purpose)}, {`);
      body.push(`      input: ${input},`);
      body.push(
        `      instructions: ${jsString(
          substitute(j.instructions, plan.bindings, (x) => x.kind === 'param'),
          ctx,
        )},`,
      );
      body.push(`      maxOutputTokens: ${j.maxOutputTokens},`);
      body.push('    });');
    }
  };

  let openWhen: string | null = null;
  const done = alreadyDone(plan, ctx);
  const firstChange = plan.steps.find(changes);
  for (const s of plan.steps) {
    const whenKey = s.when ? JSON.stringify(s.when) : null;
    if (openWhen !== null && whenKey !== openWhen) {
      body.push('    }');
      openWhen = null;
    }
    if (body.length > 0) body.push('');
    if (s === firstChange && done.length > 0) {
      for (const k of ['fs', 'step', 'abort']) ctx.uses.add(k);
      body.push(
        '    // Run again with the same values, the steps below would add everything twice.',
      );
      body.push("    await step('check that this is not done yet', async () => {");
      body.push(`      if (${done.join(' && ')})`);
      body.push("        abort('Already done with these values, so nothing was changed.');");
      body.push('    });');
      body.push('');
    }
    const start = body.length;
    declareHoles(s);
    switch (s.kind) {
      case 'read': {
        ctx.uses.add('fs');
        body.push(
          `    const ${s.outputVar} = await fs.read(${s.pathTemplate ? jsString(s.pathTemplate, ctx) : quote(s.path)});`,
        );
        ctx.sourceVar.set(s.seq, s.outputVar);
        declareDerived(s.seq, s.outputVar, s.path);
        break;
      }
      case 'grep': {
        ctx.uses.add('fs');
        const o = Object.keys(s.opts).length ? `, ${JSON.stringify(s.opts)}` : '';
        body.push(`    const ${s.outputVar} = await fs.grep(${quote(s.pattern)}${o});`);
        ctx.sourceVar.set(s.seq, s.outputVar);
        declareDerived(s.seq, s.outputVar, `matches of ${s.pattern}`);
        break;
      }
      case 'glob': {
        ctx.uses.add('fs');
        body.push(`    const ${s.outputVar} = (await fs.glob(${quote(s.pattern)})).join('\\n');`);
        ctx.sourceVar.set(s.seq, s.outputVar);
        declareDerived(s.seq, s.outputVar, `files matching ${s.pattern}`);
        break;
      }
      case 'sh': {
        const tag = s.shell === 'powershell' ? 'ps' : 'sh';
        ctx.uses.add(tag);
        ctx.uses.add('step');
        if (s.comment) body.push(`    // ${s.comment.replace(/\n/g, ' ')}`);
        const call = `${s.external ? 'step.external' : 'step'}(${stepName(s.name, ctx)}, () => ${shTemplate(s.template, ctx, tag)}${s.tolerant ? '.nothrow()' : ''})`;
        const v = s.outputVar ?? (s.logOutput ? `out${s.seq}` : undefined);
        body.push(v ? `    const ${v} = await ${call};` : `    await ${call};`);
        if (v) {
          ctx.sourceVar.set(s.seq, `${v}.stdout`);
          declareDerived(s.seq, `${v}.stdout`, `the output of ${s.name}`);
        }
        if (s.logOutput) {
          ctx.uses.add('log');
          body.push(`    log(${v}.stdout.trim());`);
        }
        break;
      }
      case 'write':
        ctx.uses.add('fs');
        ctx.uses.add('step');
        body.push(
          `    await step(${stepName(s.name, ctx)}, () => fs.write(${jsString(s.path, ctx)}, ${jsString(s.content, ctx)}));`,
        );
        break;
      case 'edit': {
        ctx.uses.add('fs');
        ctx.uses.add('step');
        if (s.entry) {
          body.push(`    await step(${stepName(s.name, ctx)}, () =>`);
          body.push(
            `      fs.addJsonEntry(${[s.path, s.entry.key, s.entry.value].map((t) => jsString(t, ctx)).join(', ')}),`,
          );
          body.push('    );');
          break;
        }
        const json = s.path.some((p) => 'lit' in p && /\.json$/i.test(p.lit));
        const text = (t: Template) => jsString(t, ctx, json);
        const hunks = s.hunks.map(
          (h) =>
            `{ old: ${text(h.old)}, new: ${text(h.new)}${h.replaceAll ? ', replaceAll: true' : ''} }`,
        );
        body.push(`    await step(${stepName(s.name, ctx)}, () =>`);
        body.push(`      fs.edit(${jsString(s.path, ctx)}, ${hunks.join(', ')}),`);
        body.push('    );');
        break;
      }
    }
    if (whenKey && s.when) {
      // Steps that ran in only some recorded runs: indent them under their condition.
      for (let i = start; i < body.length; i++) if (body[i] !== '') body[i] = `  ${body[i]}`;
      if (openWhen === null) {
        const cond =
          s.when.kind === 'output-includes'
            ? `${ctx.sourceVar.get(s.when.seq) ?? 'undefined'}.includes(${quote(s.when.token)})`
            : (() => {
                ctx.uses.add('hole');
                return `(await hole.judge(${quote(s.when.question)}, {})).answer`;
              })();
        const comment =
          s.when.kind === 'output-includes'
            ? `    // Only some recorded runs did this: the ones where the output above mentioned ${s.when.token}.`
            : '    // Only some recorded runs did this, and nothing in their output told them apart.';
        body.splice(start, 0, comment, `    if (${cond}) {`);
        openWhen = whenKey;
      }
    }
  }
  if (openWhen !== null) body.push('    }');

  const params = plan.bindings.filter((b) => b.kind === 'param');
  const order = ['params', 'sh', 'ps', 'fs', 'hole', 'step', 'env', 'log', 'abort'];
  const destructure = order.filter((k) => ctx.uses.has(k));
  const helpers: string[] = [];
  if (ctx.helpers.has('pick')) {
    helpers.push(
      [
        '',
        '/** A value read from an earlier step; stops the run with a clear message if it is missing. */',
        'function pick(found: unknown, what: string): string {',
        "  if (typeof found !== 'string' && typeof found !== 'number') throw new Error(`Could not find ${what}`);",
        "  if (found === '') throw new Error(`Could not find ${what}`);",
        '  return String(found);',
        '}',
      ].join('\n'),
    );
  }
  for (const [place, { name, doc, body, end }] of Object.entries(IN_CODE)) {
    if (!ctx.helpers.has(place as PlaceKind)) continue;
    helpers.push(
      [
        '',
        `/** ${doc} */`,
        `function ${name}(value: unknown${end ? ', end: string' : ''}): string {`,
        ...body.map((l) => `  ${l}`),
        '}',
      ].join('\n'),
    );
  }
  if (ctx.helpers.has('inJson')) {
    helpers.push(
      [
        '',
        '/** A value as it is written between quotes in a JSON file. */',
        'function inJson(value: unknown): string {',
        '  return JSON.stringify(String(value)).slice(1, -1);',
        '}',
      ].join('\n'),
    );
  }
  if (ctx.helpers.has('next')) {
    helpers.push(
      [
        '',
        '/** One past the highest number the pattern finds, zero-padded; undefined when none. */',
        'function next(pattern: RegExp, text: string, width: number): string | undefined {',
        "  const found = [...text.matchAll(new RegExp(pattern.source, 'gm'))].map((m) => Number(m[1]));",
        "  return found.length ? String(Math.max(...found) + 1).padStart(width, '0') : undefined;",
        '}',
      ].join('\n'),
    );
  }
  if (ctx.helpers.has('sortLines')) {
    helpers.push(
      [
        '',
        '/** The lines of `text` sorted (case-insensitively first when `nocase`), optionally unique. */',
        'function sortLines(text: string, unique: boolean, nocase: boolean): string {',
        "  const eol = text.includes('\\r\\n') ? '\\r\\n' : '\\n';",
        "  const trailing = text.endsWith('\\n');",
        '  let lines = text.split(/\\r?\\n/);',
        '  if (trailing) lines.pop();',
        '  if (unique) lines = [...new Set(lines)];',
        '  const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);',
        '  lines.sort(nocase ? (a, b) => byCode(a.toLowerCase(), b.toLowerCase()) || byCode(a, b) : byCode);',
        "  return lines.join(eol) + (trailing ? eol : '');",
        '}',
      ].join('\n'),
    );
  }
  if (ctx.helpers.has('lines')) {
    helpers.push(
      [
        '',
        '/**',
        ' * One item per matching line (up to a line equal to `until`), after `prefix`: group 1, or',
        ' * `format` with `$1`, `$2`... replaced by the groups.',
        ' */',
        'function lines(',
        '  pattern: RegExp,',
        '  text: string,',
        '  prefix: string,',
        '  until?: string,',
        '  format?: string,',
        '): string | undefined {',
        '  const items: string[] = [];',
        '  for (const line of text.split(/\\r?\\n/)) {',
        '    if (until !== undefined && line.trim() === until) break;',
        '    const m = pattern.exec(line);',
        '    if (!m?.[1]) continue;',
        "    items.push(prefix + (format === undefined ? m[1] : format.replace(/\\$(\\d)/g, (_, i) => m[Number(i)] ?? '')));",
        '  }',
        "  return items.length ? items.join('\\n') : undefined;",
        '}',
      ].join('\n'),
    );
  }
  if (ctx.helpers.has('bump')) {
    helpers.push(
      [
        '',
        '/** The next semantic version: bumpVersion("1.4.2", "minor") is "1.5.0". */',
        "function bumpVersion(version: string, part: 'patch' | 'minor' | 'major'): string {",
        "  const prefix = version.startsWith('v') ? 'v' : '';",
        "  const [major = 0, minor = 0, patch = 0] = version.replace(/^v/, '').split(/[.-]/).map(Number);",
        "  if (part === 'major') return `${prefix}${major + 1}.0.0`;",
        "  if (part === 'minor') return `${prefix}${major}.${minor + 1}.0`;",
        '  return `${prefix}${major}.${minor}.${patch + 1}`;',
        '}',
      ].join('\n'),
    );
  }

  const imports = params.length ? 'defineReflex, z' : 'defineReflex';
  const lines = [
    `import { ${imports} } from '@aadharsh21/reflex/runtime';`,
    '',
    header(plan),
    'export default defineReflex({',
    `  name: ${quote(plan.name)},`,
    `  description: ${quote(plan.description)},`,
  ];
  if (params.length) {
    lines.push('  params: z.object({');
    for (const b of params) lines.push(`    ${b.name}: ${paramSchema(b)},`);
    lines.push('  }),');
  }
  lines.push(`  effects: [${plan.effects.map(quote).join(', ')}],`);
  lines.push('');
  lines.push(`  async run(${destructure.length ? `{ ${destructure.join(', ')} }` : ''}) {`);
  lines.push(...body);
  lines.push('  },');
  lines.push('});');
  return `${lines.join('\n')}${helpers.join('\n')}\n`;
}
