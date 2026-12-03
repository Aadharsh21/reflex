import { createReadStream } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { CsvProfiler, formatProfile, reportFiles } from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: 'csv-profile',
  description:
    'Profile a CSV or TSV file of any size: column types, empty values, distinct counts, ranges, top values, duplicates and bad rows',
  aliases: ['profile-csv', 'describe-csv', 'csv-summary', 'inspect-csv'],
  examples: [
    { prompt: 'profile data/sales.csv', params: { file: 'data/sales.csv' } },
    { prompt: 'what columns are in users.csv', params: { file: 'users.csv' } },
    { prompt: 'summarize the csv export.csv', params: { file: 'export.csv' } },
    { prompt: 'check data quality of orders.tsv', params: { file: 'orders.tsv' } },
  ],
  params: z.object({
    file: z.string().min(1).describe('The CSV or TSV file'),
    delimiter: z.string().max(1).optional().describe('Field separator (detected when left out)'),
    header: z
      .boolean()
      .optional()
      .describe('Whether the first row is a header (detected when left out)'),
  }),
  effects: ['read', 'local-write'],
  output: z.object({ rows: z.number(), columns: z.number() }),

  async run({ params, fs, step, log, abort, env }) {
    const path = isAbsolute(params.file) ? params.file : join(env.invokedFrom, params.file);
    const st = await fs.stat(path);
    if (!st || st.isDirectory) abort(`No file at ${params.file}.`);
    if (/\.(?:xlsx?|ods|numbers|parquet)$/i.test(path))
      abort('This reads CSV and TSV only; export the sheet as CSV first.');

    const report = await step('read and profile the file', async () => {
      const p = new CsvProfiler({
        ...(params.delimiter
          ? { delimiter: params.delimiter }
          : path.toLowerCase().endsWith('.tsv')
            ? { delimiter: '\t' }
            : {}),
        ...(params.header !== undefined ? { header: params.header } : {}),
      });
      for await (const chunk of createReadStream(path, {
        encoding: 'utf8',
        highWaterMark: 1 << 20,
      }))
        p.push(chunk as string);
      const profile = p.finish();
      return {
        text: formatProfile(profile, basename(path)),
        rows: profile.rows,
        columns: profile.columns.length,
      };
    });
    log(report.text);
    if (await fs.exists('.git'))
      for (const f of reportFiles('csv-profile', report.text)) await fs.write(f.path, f.content);
    return { rows: report.rows, columns: report.columns };
  },
});
