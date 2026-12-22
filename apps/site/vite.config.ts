import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { parseBenchmarks } from './src/bench.ts';
import { compactRecording } from './src/recording.ts';

const benchmarks = fileURLToPath(new URL('../../docs/benchmarks.md', import.meta.url));
const fixtures = fileURLToPath(
  new URL('../../packages/compiler/test/fixtures/live-eval-5/', import.meta.url),
);

/** Only the timing and kind of each call reaches the page, never what a recording contains. */
function recordings() {
  const read = (file: string) =>
    compactRecording(JSON.parse(readFileSync(`${fixtures}${file}`, 'utf8')));
  return readdirSync(fixtures)
    .filter((f) => f.endsWith('-0.json'))
    .sort()
    .map((f) => [read(f), read(f.replace('-0.json', '-1.json'))]);
}

// Vercel gives the production host at build time; link previews need absolute addresses.
const host = process.env.SITE_URL ?? process.env.VERCEL_PROJECT_PRODUCTION_URL ?? '';
const site = host && !host.startsWith('http') ? `https://${host}` : host;

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'reflex-site-address',
      transformIndexHtml: (html) =>
        site
          ? html
              .replaceAll('content="/og.png"', `content="${site}/og.png"`)
              .replace(
                '</head>',
                `  <link rel="canonical" href="${site}/" />\n    <meta property="og:url" content="${site}/" />\n  </head>`,
              )
          : html,
    },
  ],
  define: {
    __BENCH__: JSON.stringify(parseBenchmarks(readFileSync(benchmarks, 'utf8'))),
    __RECORDINGS__: JSON.stringify(recordings()),
  },
  ssr: { noExternal: ['gsap', '@gsap/react', 'lenis'] },
  build: { sourcemap: false, reportCompressedSize: true },
});
