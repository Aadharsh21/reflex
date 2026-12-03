import { isAbsolute, join } from 'node:path';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const KINDS: [string, RegExp][] = [
  ['Images', /\.(?:jpe?g|png|gif|webp|heic|heif|bmp|tiff?|svg|ico|raw|cr2|nef|arw|dng|avif)$/i],
  ['Videos', /\.(?:mp4|mov|avi|mkv|webm|m4v|wmv|flv|mpe?g)$/i],
  ['Audio', /\.(?:mp3|wav|flac|aac|ogg|m4a|wma|aiff?|opus)$/i],
  ['Documents', /\.(?:pdf|docx?|odt|rtf|txt|md|pages|epub|tex)$/i],
  ['Spreadsheets', /\.(?:xlsx?|xlsm|ods|numbers|csv|tsv)$/i],
  ['Presentations', /\.(?:pptx?|odp|key)$/i],
  ['Archives', /\.(?:zip|rar|7z|tar|gz|tgz|bz2|xz|zst|iso)$/i],
  ['Installers', /\.(?:exe|msi|msix|dmg|pkg|deb|rpm|appimage|apk)$/i],
  [
    'Code',
    /\.(?:js|ts|py|java|c|cpp|h|cs|go|rs|rb|php|sh|ps1|json|ya?ml|xml|html?|css|sql|ipynb)$/i,
  ],
  ['Fonts', /\.(?:ttf|otf|woff2?)$/i],
];
const MANIFEST = '.reflex-organize.json';

interface Batch {
  at: string;
  moves: { from: string; to: string }[];
}

export default defineReflex({
  name: 'organize',
  description:
    'Tidy a folder by moving its loose files into subfolders by type (Images, Documents, ...) or by month, with an undo',
  aliases: ['organize-folder', 'tidy-folder', 'sort-files', 'clean-downloads'],
  examples: [
    { prompt: 'organize my downloads folder', params: { dir: '~/Downloads' } },
    { prompt: 'sort the files in this folder by type', params: { by: 'type' } },
    { prompt: 'organize these photos by month', params: { by: 'month' } },
    { prompt: 'tidy up ~/Desktop', params: { dir: '~/Desktop' } },
    'tidy up the folder',
    { prompt: 'undo the last organize', params: { undo: true } },
  ],
  params: z.object({
    dir: z
      .string()
      .default('.')
      .describe('The folder to tidy (only files directly in it are moved)'),
    by: z
      .enum(['type', 'month'])
      .default('type')
      .describe('Subfolders by file type, or by year-month of the file date'),
    undo: z.boolean().default(false).describe('Put back the files the last organize moved'),
  }),
  // A folder outside the working directory (like Downloads) makes the moves unknown effects: they ask first.
  effects: ['read', 'local-write', 'unknown'],
  output: z.object({ moved: z.number(), folders: z.record(z.string(), z.number()) }),

  async run({ params, fs, step, log, abort, env }) {
    const home = env.get('HOME') ?? env.get('USERPROFILE') ?? '';
    const typed = params.dir.replace(/^~(?=$|[\\/])/, home);
    const root = isAbsolute(typed) ? typed : join(env.invokedFrom, typed);
    if (!(await fs.stat(root))?.isDirectory) abort(`No folder at ${params.dir}.`);
    const manifestPath = join(root, MANIFEST);
    const history: Batch[] = (await fs.exists(manifestPath))
      ? JSON.parse(await fs.read(manifestPath))
      : [];

    if (params.undo) {
      const last = history.pop();
      if (!last) return abort('Nothing to undo: no organize was recorded in this folder.');
      const back = await step(`put back ${last.moves.length} files`, async () => {
        let n = 0;
        for (const m of [...last.moves].reverse()) {
          if (!(await fs.exists(join(root, m.to))) || (await fs.exists(join(root, m.from))))
            continue;
          await fs.move(join(root, m.to), join(root, m.from));
          n++;
        }
        for (const d of [...new Set(last.moves.map((m) => m.to.split('/')[0]!))]) {
          const left = await fs.list(join(root, d)).catch(() => null);
          if (left && left.length === 0) await fs.remove(join(root, d));
        }
        if (history.length) await fs.write(manifestPath, `${JSON.stringify(history, null, 2)}\n`);
        else await fs.remove(manifestPath);
        return n;
      });
      log(
        `Put back ${back} of ${last.moves.length} files moved on ${last.at.slice(0, 16).replace('T', ' ')}.`,
      );
      return { moved: back, folders: {} };
    }

    const plan = await step('plan the moves', async () => {
      const entries = await fs.list(root);
      const taken = new Set(entries.map((e) => e.name.toLowerCase()));
      const moves: { from: string; to: string }[] = [];
      for (const e of entries) {
        if (
          e.isDirectory ||
          e.name.startsWith('.') ||
          e.name === MANIFEST ||
          /^(?:desktop\.ini|thumbs\.db)$/i.test(e.name)
        )
          continue;
        let folder: string;
        if (params.by === 'month') {
          const st = await fs.stat(join(root, e.name));
          const d = new Date(st?.mtimeMs ?? Date.now());
          folder = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        } else folder = KINDS.find(([, re]) => re.test(e.name))?.[0] ?? 'Other';
        // Never move a file onto another one: "a.pdf" becomes "a (2).pdf".
        let name = e.name;
        for (
          let k = 2;
          taken.has(`${folder}/${name}`.toLowerCase()) ||
          (await fs.exists(join(root, folder, name)));
          k++
        )
          name = e.name.replace(/(\.[^.]*)?$/, ` (${k})$1`);
        taken.add(`${folder}/${name}`.toLowerCase());
        moves.push({ from: e.name, to: `${folder}/${name}` });
      }
      return moves;
    });
    if (plan.length === 0) {
      log('No loose files to organize.');
      return { moved: 0, folders: {} };
    }
    const folders: Record<string, number> = {};
    for (const m of plan) {
      const f = m.to.split('/')[0]!;
      folders[f] = (folders[f] ?? 0) + 1;
    }
    await step(
      `move ${plan.length} files into ${Object.keys(folders).length} folders`,
      async () => {
        for (const m of plan) await fs.move(join(root, m.from), join(root, m.to));
        history.push({ at: env.now().toISOString(), moves: plan });
        await fs.write(manifestPath, `${JSON.stringify(history, null, 2)}\n`);
      },
    );
    log(
      `Moved ${plan.length} files: ${Object.entries(folders)
        .sort((a, b) => b[1] - a[1])
        .map(([f, n]) => `${f} ${n}`)
        .join(', ')}.`,
    );
    log(`Undo with: rfx organize --dir ${JSON.stringify(params.dir)} --undo`);
    return { moved: plan.length, folders };
  },
});
