import { createReadStream } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import {
  type Cluster,
  clip,
  formatNumber,
  type Level,
  LogReader,
  rankClusters,
  reportFiles,
  templateText,
  worstLevel,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const when = (t: number | null) =>
  t === null ? '?' : new Date(t).toISOString().replace('T', ' ').slice(0, 19);

function span(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
}

export default defineReflex({
  name: 'log-summary',
  description:
    'Summarize a log file of any size: group lines into message templates (Drain), with counts, levels and time range, errors first',
  aliases: ['summarize-log', 'analyze-log', 'log-errors'],
  examples: [
    { prompt: 'summarize logs/app.log', params: { file: 'logs/app.log' } },
    { prompt: 'what errors are in server.log', params: { file: 'server.log', level: 'error' } },
    { prompt: 'analyze the log file app.log', params: { file: 'app.log' } },
    {
      prompt: 'group the errors in this log production.log',
      params: { file: 'production.log', level: 'error' },
    },
    { prompt: 'list the errors in app.log', params: { file: 'app.log', level: 'error' } },
  ],
  params: z.object({
    file: z.string().min(1).describe('The log file (plain or .gz)'),
    level: z
      .enum(['all', 'error', 'warn'])
      .default('all')
      .describe('Only show templates seen at this level or worse'),
    top: z.number().int().positive().default(15).describe('How many templates to show'),
  }),
  effects: ['read', 'local-write'],
  output: z.object({ lines: z.number(), templates: z.number(), errors: z.number() }),

  async run({ params, fs, step, log, abort, env }) {
    const path = isAbsolute(params.file) ? params.file : join(env.invokedFrom, params.file);
    const st = await fs.stat(path);
    if (!st || st.isDirectory) abort(`No log file at ${params.file}.`);

    const summary = await step('read and group the lines', async () => {
      const reader = new LogReader();
      const raw = createReadStream(path);
      const input = path.endsWith('.gz') ? raw.pipe(createGunzip()) : raw;
      const rl = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
      for await (const line of rl) reader.push(line);
      const s = reader.finish();
      // Clusters keep Maps and Sets; turn them into plain data for the run journal.
      return {
        ...s,
        clusters: s.clusters.map((c) => ({
          ...c,
          values: [...c.values].map(([i, v]) => [i, [...v]] as [number, string[]]),
        })),
      };
    });

    const clusters: Cluster[] = summary.clusters.map((c) => ({
      ...c,
      values: new Map(c.values.map(([i, v]) => [i, new Set(v)])),
    }));
    const rank: Level[] = ['fatal', 'error', 'warn'];
    const keep = (c: Cluster) =>
      params.level === 'all' ||
      (rank.indexOf(worstLevel(c)) !== -1 &&
        rank.indexOf(worstLevel(c)) <= rank.indexOf(params.level === 'error' ? 'error' : 'warn'));
    const ranked = rankClusters(clusters).filter(keep);
    const errors = (summary.levels.error ?? 0) + (summary.levels.fatal ?? 0);

    const out: string[] = [];
    const range =
      summary.first !== null && summary.last !== null
        ? `, ${when(summary.first)} to ${when(summary.last)} (${span(summary.last - summary.first)})`
        : '';
    out.push(
      `${params.file}: ${formatNumber(summary.lines)} lines, ${formatNumber(summary.entries)} entries${range}`,
    );
    const levels = (['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'unknown'] as Level[])
      .filter((l) => summary.levels[l])
      .map((l) => `${l} ${formatNumber(summary.levels[l]!)}`);
    out.push(
      `Levels: ${levels.join(', ') || 'none found'}. ${formatNumber(clusters.length)} distinct messages.`,
    );
    out.push('');
    for (const c of ranked.slice(0, params.top)) {
      const lv = worstLevel(c);
      out.push(
        `${formatNumber(c.count).padStart(8)}  ${lv === 'unknown' ? '' : `${lv.toUpperCase()} `}${clip(templateText(c), 140)}`,
      );
      const vals = [...c.values]
        .filter(([, v]) => v.size > 1)
        .slice(0, 2)
        .map(([, v]) => [...v].slice(0, 3).join(', '));
      if (vals.length) out.push(`          e.g. ${vals.join(' | ')}`);
      if (c.exampleExtra && (lv === 'error' || lv === 'fatal'))
        out.push(`          ${clip(c.exampleExtra.trim(), 140)}`);
      if (c.first !== null && c.last !== null && c.count > 1)
        out.push(`          ${when(c.first)} to ${when(c.last)}`);
    }
    if (ranked.length > params.top)
      out.push(`… ${ranked.length - params.top} more message templates`);
    log(out.join('\n'));
    if (await fs.exists('.git'))
      for (const f of reportFiles(
        'log-summary',
        `# Log summary\n\n\`\`\`\n${out.join('\n')}\n\`\`\`\n`,
      ))
        await fs.write(f.path, f.content);
    return { lines: summary.lines, templates: clusters.length, errors };
  },
});
