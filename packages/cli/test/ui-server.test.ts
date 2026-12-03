import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeCtx } from '../src/env.ts';
import { startUi, type UiServer } from '../src/ui/server.ts';

let home: { dir: string; cleanup: () => void };
let site: { dir: string; cleanup: () => void };
let ui: UiServer;

beforeEach(async () => {
  home = tempDir();
  site = tempDir();
  writeFileSync(
    join(site.dir, 'index.html'),
    '<!doctype html><meta name="reflex-token" content=""><div id="root"></div>',
  );
  mkdirSync(join(site.dir, 'assets'));
  writeFileSync(join(site.dir, 'assets', 'app-1a2b.js'), 'console.log(1)');
  writeFileSync(join(home.dir, 'secret.txt'), 'top secret');
  const ctx = makeCtx({
    env: { ...process.env, REFLEX_HOME: home.dir, REFLEX_NO_BUILTINS: '1' },
    cwd: home.dir,
    out: () => {},
    err: () => {},
  });
  ui = await startUi(ctx, { staticDir: site.dir });
});
afterEach(async () => {
  await ui.close();
  home.cleanup();
  site.cleanup();
});

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}
function call(
  path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; host?: string } = {},
): Promise<Res> {
  return new Promise((ok, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: ui.port,
        path,
        method: opts.method ?? 'GET',
        headers: { Host: opts.host ?? `127.0.0.1:${ui.port}`, ...opts.headers },
        setHost: false,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', fail);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
const cookie = () => `reflex_ui_${ui.port}=${ui.token}`;
const origin = () => `http://127.0.0.1:${ui.port}`;

describe('rfx ui server', () => {
  it('listens on loopback with a long random key in the link', () => {
    expect(ui.url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${ui.port}/\\?t=[\\w-]{32}$`));
    const addr = ui.server.address();
    expect(typeof addr === 'object' && addr?.address).toBe('127.0.0.1');
  });

  it('refuses requests without the key, and a wrong key', async () => {
    expect((await call('/api/overview')).status).toBe(401);
    expect((await call('/')).status).toBe(401);
    expect((await call('/?t=nope')).status).toBe(401);
    expect(
      (
        await call('/api/overview', {
          headers: { Cookie: `reflex_ui_${ui.port}=${'x'.repeat(32)}` },
        })
      ).status,
    ).toBe(401);
    // A cookie for another port's dashboard is not this one's.
    expect(
      (await call('/api/overview', { headers: { Cookie: `reflex_ui_1=${ui.token}` } })).status,
    ).toBe(401);
  });

  it('trades the key in the link for an HttpOnly cookie and a clean URL', async () => {
    const r = await call(`/runs?t=${ui.token}&x=1`);
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe('/runs?x=1');
    expect(String(r.headers['set-cookie'])).toMatch(
      new RegExp(`^reflex_ui_${ui.port}=${ui.token}; HttpOnly; SameSite=Strict; Path=/`),
    );
  });

  it('refuses a foreign Host header (DNS rebinding), even with the key', async () => {
    for (const host of ['evil.example:80', `evil.example:${ui.port}`, '127.0.0.1:1', ''])
      expect(
        (await call('/api/overview', { host, headers: { Cookie: cookie() } })).status,
        host,
      ).toBe(403);
    expect(
      (await call('/api/overview', { host: `localhost:${ui.port}`, headers: { Cookie: cookie() } }))
        .status,
    ).toBe(200);
  });

  it('serves the app with the key for writes, strict headers, and no path traversal', async () => {
    const page = await call('/library', { headers: { Cookie: cookie() } });
    expect(page.status).toBe(200);
    expect(page.body).toContain(`<meta name="reflex-token" content="${ui.token}">`);
    expect(page.headers['content-security-policy']).toContain("default-src 'self'");
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['cache-control']).toBe('no-store');
    const asset = await call('/assets/app-1a2b.js', { headers: { Cookie: cookie() } });
    expect(asset.headers['cache-control']).toContain('immutable');
    expect((await call('/assets/missing.js', { headers: { Cookie: cookie() } })).status).toBe(404);
    for (const p of [
      '/../secret.txt',
      '/%2e%2e/secret.txt',
      '/..%2fsecret.txt',
      '/assets/..%2f..%2fsecret.txt',
      '/%00',
    ])
      expect((await call(p, { headers: { Cookie: cookie() } })).body, p).not.toContain(
        'top secret',
      );
  });

  it('answers the API with JSON that is never cached', async () => {
    const r = await call('/api/overview', { headers: { Cookie: cookie() } });
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(r.body)).toMatchObject({
      runs: 0,
      saved: { tokens: 0, usd: 0 },
      days: expect.any(Array),
    });
    for (const p of [
      '/api/library',
      '/api/runs',
      '/api/holes',
      '/api/suggestions',
      '/api/settings',
    ])
      expect((await call(p, { headers: { Cookie: cookie() } })).status, p).toBe(200);
    expect((await call('/api/runs/nope', { headers: { Cookie: cookie() } })).status).toBe(404);
    expect((await call('/api/nothing', { headers: { Cookie: cookie() } })).status).toBe(404);
  });

  it('accepts writes only from its own page: same origin and the key in a header', async () => {
    const paused = JSON.stringify({ paused: true });
    const base = { method: 'POST', body: paused };
    expect(
      (
        await call('/api/capture', {
          ...base,
          headers: { Cookie: cookie(), 'X-Reflex-Token': ui.token },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call('/api/capture', {
          ...base,
          headers: { Cookie: cookie(), Origin: 'http://evil.example', 'X-Reflex-Token': ui.token },
        })
      ).status,
    ).toBe(403);
    expect(
      (await call('/api/capture', { ...base, headers: { Cookie: cookie(), Origin: origin() } }))
        .status,
    ).toBe(403);
    expect(existsSync(join(home.dir, 'paused'))).toBe(false);
    const ok = await call('/api/capture', {
      ...base,
      headers: { Cookie: cookie(), Origin: origin(), 'X-Reflex-Token': ui.token },
    });
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body).capturePaused).toBe(true);
    expect(existsSync(join(home.dir, 'paused'))).toBe(true);
    const off = await call('/api/capture', {
      method: 'POST',
      body: '{"paused":false}',
      headers: { Cookie: cookie(), Origin: origin(), 'X-Reflex-Token': ui.token },
    });
    expect(JSON.parse(off.body).capturePaused).toBe(false);
  });

  it('validates write bodies and refuses other methods', async () => {
    const h = { Cookie: cookie(), Origin: origin(), 'X-Reflex-Token': ui.token };
    expect(
      (await call('/api/capture', { method: 'POST', body: '{"paused":"yes"}', headers: h })).status,
    ).toBe(400);
    expect((await call('/api/capture', { method: 'POST', body: '{bad', headers: h })).status).toBe(
      400,
    );
    expect(
      (await call('/api/capture', { method: 'POST', body: 'x'.repeat(20_000), headers: h })).status,
    ).toBe(400);
    expect(
      (
        await call('/api/builtins', {
          method: 'POST',
          body: '{"name":"../x","on":false}',
          headers: h,
        })
      ).status,
    ).toBe(400);
    expect((await call('/api/overview', { method: 'DELETE', headers: h })).status).toBe(405);
    expect(
      (await call('/api/suggestions/nope/dismiss', { method: 'POST', body: '{}', headers: h }))
        .status,
    ).toBe(404);
  });
});
