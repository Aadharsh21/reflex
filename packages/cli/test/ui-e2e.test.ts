import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '@reflex/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DIST = fileURLToPath(new URL('../../plugin/dist', import.meta.url));
let child: ChildProcess;
let url = '';
const home = tempDir();

beforeAll(async () => {
  child = spawn(process.execPath, [join(DIST, 'rfx.mjs'), 'ui', '--no-open'], {
    cwd: home.dir,
    env: { ...process.env, REFLEX_HOME: home.dir, REFLEX_NO_BUILTINS: '1', CI: '1' },
  });
  url = await new Promise<string>((ok, fail) => {
    let out = '';
    child.stdout!.on('data', (c) => {
      out += c;
      const m = /http:\/\/127\.0\.0\.1:\d+\/\?t=[\w-]+/.exec(out);
      if (m) ok(m[0]);
    });
    child.on('exit', (code) => fail(new Error(`rfx ui exited with ${code}`)));
    setTimeout(() => fail(new Error(`no URL in: ${out}`)), 15_000);
  });
});
afterAll(async () => {
  // Windows can't delete a folder that a running process still has as its working directory.
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    await exited;
  }
  home.cleanup();
});

const get = (path: string, cookie?: string) =>
  new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((ok, fail) => {
    const u = new URL(path, url);
    const req = request(u, { headers: cookie ? { Cookie: cookie } : {} }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', fail);
    req.end();
  });

describe('rfx ui from the plugin bundle', () => {
  it('ships the built dashboard next to the CLI', () => {
    expect(existsSync(join(DIST, 'ui', 'index.html'))).toBe(true);
    expect(readdirSync(join(DIST, 'ui', 'assets')).some((f) => /^index-[\w-]+\.js$/.test(f))).toBe(
      true,
    );
  });

  it('serves the app and the API to the link it prints, and nothing to anyone else', async () => {
    expect((await get('/')).status).toBe(401);
    const first = await get(url);
    expect(first.status).toBe(302);
    const cookie = String(first.headers['set-cookie']).split(';')[0]!;
    const page = await get('/', cookie);
    expect(page.status).toBe(200);
    expect(page.body).toMatch(/<meta name="reflex-token" content="[\w-]{32}">/);
    const script = /src="(\/assets\/index-[\w-]+\.js)"/.exec(page.body)![1]!;
    expect((await get(script, cookie)).status).toBe(200);
    const o = await get('/api/overview', cookie);
    expect(JSON.parse(o.body)).toMatchObject({ runs: 0 });
  });
});
