import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Ctx } from '../env.ts';
import { startUi } from './server.ts';

/** The built dashboard: next to the CLI bundle in the plugin, or in the plugin package from sources. */
export function uiDir(env: NodeJS.ProcessEnv): string | null {
  if (env.REFLEX_UI_DIR) return existsSync(env.REFLEX_UI_DIR) ? env.REFLEX_UI_DIR : null;
  for (const rel of ['./ui', '../../../plugin/dist/ui'])
    try {
      const p = fileURLToPath(new URL(rel, import.meta.url));
      if (existsSync(p)) return p;
    } catch {}
  return null;
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd, args as string[], { detached: true, stdio: 'ignore', windowsHide: true })
      .on('error', () => {})
      .unref();
  } catch {}
}

/** `rfx ui`: serve the dashboard until Ctrl+C. */
export async function uiCommand(ctx: Ctx, o: { port?: number; open?: boolean }): Promise<number> {
  const dir = uiDir(ctx.env);
  if (!dir) {
    ctx.err(
      'The dashboard files are missing from this install. Reinstall the plugin, or run `pnpm bundle` in the Reflex repo.',
    );
    return 1;
  }
  const ui = await startUi(ctx, { staticDir: dir, ...(o.port ? { port: o.port } : {}) });
  ctx.out(
    ctx.json
      ? JSON.stringify({ url: ui.url, port: ui.port })
      : `Reflex dashboard: ${ui.url}\nOnly this link opens it (it carries a one-time key). Ctrl+C stops it.`,
  );
  if (o.open !== false && !ctx.env.CI) openBrowser(ui.url);
  await new Promise<void>((done) => {
    const stop = () => done();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  await ui.close();
  return 0;
}
