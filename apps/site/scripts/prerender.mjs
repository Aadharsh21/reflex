// Writes the rendered page into dist/index.html, so it reads without JavaScript and paints at once.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => new URL(`../${p}`, import.meta.url);
const { render } = await import(at('dist-ssr/entry-server.js').href);
const file = fileURLToPath(at('dist/index.html'));
const html = readFileSync(file, 'utf8');
if (!html.includes('<!--app-->')) throw new Error('dist/index.html has no <!--app--> mark');
writeFileSync(
  file,
  html.replace('<!--app-->', () => render()),
);
rmSync(at('dist-ssr'), { recursive: true, force: true });
