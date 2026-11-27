import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Build the plugin bundles once so end-to-end tests run against real output. */
export default function setup(): void {
  const root = fileURLToPath(new URL('..', import.meta.url));
  execFileSync(process.execPath, ['scripts/build.mjs', '--quiet'], { cwd: root, stdio: 'inherit' });
}
