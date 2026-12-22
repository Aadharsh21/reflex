/**
 * Reads the numbers the page shows out of docs/benchmarks.md, which `pnpm eval:report` writes.
 * The page never holds a typed-in result: rerun the eval, rebuild, and it shows the new run.
 */
export interface TaskResult {
  name: string;
  claudeTokens: number;
  /** Tokens Reflex spent, or null when it did not save a script and Claude still does the task. */
  reflexTokens: number | null;
  judgment: boolean;
}

export interface Bench {
  /** ISO date of the run. */
  date: string;
  claudeVersion: string;
  claudeTokens: number;
  reflexTokens: number;
  right: number;
  compiled: number;
  /** Median tokens spent once to compile a script. */
  compileTokens: number;
  tasks: TaskResult[];
}

const num = (s: string) => Number(s.replaceAll(',', ''));

function need(found: RegExpExecArray | null, what: string): string[] {
  if (!found) throw new Error(`docs/benchmarks.md: could not find ${what}`);
  return found.slice(1) as string[];
}

export function parseBenchmarks(md: string): Bench {
  const [date] = need(/^Measured (\d{4}-\d{2}-\d{2})/m.exec(md), 'the date');
  const [claudeVersion] = need(/Claude Code (\d[\d.]*)/.exec(md), 'the Claude Code version');
  const [reflex, claude] = need(
    /([\d,]+) with Reflex vs ([\d,]+) with Claude alone/.exec(md),
    'the suite totals',
  );
  const [right, compiled] = need(
    /Held-out runs done right, of compiled tasks \| (\d+)\/(\d+)/.exec(md),
    'the held-out result',
  );
  const tasks: TaskResult[] = [];
  const compile: number[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = /^\| `([^`]+)`( \(judgment\))? \| ([\d,]+) [^|]*\| ([^|]+)\|/.exec(line);
    if (!m) continue;
    const reflexCell = /^([\d,]+)/.exec(m[4]!.trim());
    tasks.push({
      name: m[1]!,
      judgment: Boolean(m[2]),
      claudeTokens: num(m[3]!),
      reflexTokens: reflexCell ? num(reflexCell[1]!) : null,
    });
    const cost = /\| ([\d,]+), \d+ \| \d+ runs? \|$/.exec(line);
    if (cost) compile.push(num(cost[1]!));
  }
  if (tasks.length === 0) throw new Error('docs/benchmarks.md: could not find the task table');
  compile.sort((a, b) => a - b);
  const mid = compile.length / 2;
  const median = compile.length
    ? (compile[Math.floor(mid - 0.5)]! + compile[Math.ceil(mid - 0.5)]!) / 2
    : 0;
  return {
    date: date!,
    claudeVersion: claudeVersion!,
    claudeTokens: num(claude!),
    reflexTokens: num(reflex!),
    right: Number(right),
    compiled: Number(compiled),
    compileTokens: Math.round(median),
    tasks,
  };
}

/** Percent fewer tokens: whole percents, rounded down from the first decimal (89.9 shows as 89). */
export const percentFewer = (b: Pick<Bench, 'claudeTokens' | 'reflexTokens'>) =>
  Math.floor(Math.round((1 - b.reflexTokens / b.claudeTokens) * 1000) / 10);
