import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Built-in scripts import the published names; tests resolve them to the sources.
      '@aadharsh21/reflex/runtime': fileURLToPath(
        new URL('./packages/runtime/src/index.ts', import.meta.url),
      ),
      '@aadharsh21/reflex/kit': fileURLToPath(
        new URL('./packages/kit/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'eval/test/**/*.test.ts',
      'apps/*/test/**/*.test.{ts,tsx}',
    ],
    globalSetup: ['./test/global-setup.ts'],
    // End-to-end tests start many processes, which Windows CI runners do several times slower.
    testTimeout: process.platform === 'win32' ? 90_000 : 30_000,
    hookTimeout: process.platform === 'win32' ? 60_000 : 20_000,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      reporter: ['text-summary', 'json-summary'],
    },
  },
});
