import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { parseBenchmarks } from './src/bench.ts';

const benchmarks = fileURLToPath(new URL('../../docs/benchmarks.md', import.meta.url));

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
  },
  ssr: { noExternal: ['gsap', '@gsap/react', 'lenis'] },
  build: { sourcemap: false, reportCompressedSize: true },
});
