// `rfx ui`: the local dashboard. Bound to 127.0.0.1 on a random port. Every request needs the
// per-launch token (once in the URL, then an HttpOnly cookie named for the port), a Host header
// naming this server (blocks DNS rebinding), and for writes an Origin naming it too plus the token
// in a header (blocks other local pages). The UI is static files; the API is JSON and read-mostly.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { builtinSettings, writeBuiltinSettings } from '@reflex/core/builtins';
import { homePaths } from '@reflex/core/home';
import { Store } from '@reflex/store';
import type { Ctx } from '../env.ts';
import * as data from './data.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export interface UiServer {
  url: string;
  port: number;
  token: string;
  server: Server;
  close: () => Promise<void>;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function send(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  type = 'text/plain; charset=utf-8',
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    ...extra,
  });
  res.end(body);
}

const json = (res: ServerResponse, status: number, value: unknown) =>
  send(res, status, JSON.stringify(value), 'application/json; charset=utf-8', {
    'Cache-Control': 'no-store',
  });

async function body(req: IncomingMessage, limit = 16_384): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('too large');
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

const NOT_SIGNED_IN = `<!doctype html><meta charset="utf-8"><title>Reflex</title><body style="font:15px system-ui;margin:4rem auto;max-width:32rem;color:#14303f">
<h1 style="font-size:1.25rem">Open the dashboard from its link</h1><p>For your privacy the dashboard only opens from the link <code>rfx ui</code> prints, which carries a one-time key. Run <code>rfx ui</code> again to get a new link.</p></body>`;

/**
 * Start the dashboard server. `staticDir` holds the built UI; `ctx` gives the library, the index
 * and the environment. Resolves once listening.
 */
export async function startUi(
  ctx: Ctx,
  opts: { staticDir: string; port?: number; token?: string; host?: string },
): Promise<UiServer> {
  const token = opts.token ?? randomBytes(24).toString('base64url');
  const staticDir = resolve(opts.staticDir);
  const paths = homePaths(ctx.env);
  let store: Store | null = null;
  let ingestedAt = 0;
  // One index for the server's life, topped up with new journal lines at most every 3 seconds.
  const uiCtx: Ctx = {
    ...ctx,
    store: () => {
      if (!store) store = new Store(paths.db);
      if (Date.now() - ingestedAt > 3000) {
        store.ingestAll(paths.journal);
        ingestedAt = Date.now();
      }
      return store;
    },
    done: () => {},
  };

  let port = 0;
  const hosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const cookieName = () => `reflex_ui_${port}`;

  const server = createServer(async (req, res) => {
    try {
      // 1. The Host header must name this server (a rebound DNS name would not).
      if (!hosts().has(String(req.headers.host ?? '').toLowerCase()))
        return send(res, 403, 'Forbidden host');
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const method = req.method ?? 'GET';
      if (method !== 'GET' && method !== 'HEAD' && method !== 'POST')
        return send(res, 405, 'Method not allowed', undefined, { Allow: 'GET, HEAD, POST' });

      // 2. The token: in the URL once (then a cookie and a clean URL), or the cookie.
      const given = url.searchParams.get('t');
      if (given !== null) {
        if (!same(given, token)) return send(res, 401, NOT_SIGNED_IN, TYPES['.html']);
        url.searchParams.delete('t');
        return send(res, 302, '', undefined, {
          Location: `${url.pathname}${url.search}`,
          'Set-Cookie': `${cookieName()}=${token}; HttpOnly; SameSite=Strict; Path=/`,
          'Cache-Control': 'no-store',
        });
      }
      const cookie = cookies(req)[cookieName()];
      if (!cookie || !same(cookie, token)) {
        return url.pathname.startsWith('/api/')
          ? json(res, 401, { error: 'Open the dashboard from the link rfx ui prints.' })
          : send(res, 401, NOT_SIGNED_IN, TYPES['.html']);
      }

      // 3. Writes: same-origin only, and the token in a header (a cross-site form cannot set it).
      if (method === 'POST') {
        const origin = String(req.headers.origin ?? '');
        if (!origin || !hosts().has(origin.replace(/^http:\/\//, '').toLowerCase()))
          return json(res, 403, { error: 'Cross-origin write refused.' });
        if (!same(String(req.headers['x-reflex-token'] ?? ''), token))
          return json(res, 403, { error: 'Missing token header.' });
      }

      if (url.pathname.startsWith('/api/')) return await api(uiCtx, req, res, url, method);
      if (method === 'POST') return json(res, 404, { error: 'Not found' });
      return serveStatic(res, staticDir, url.pathname, token, method);
    } catch (e) {
      json(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  });

  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => ok());
  });
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/?t=${token}`,
    port,
    token,
    server,
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections?.();
        server.close(() => {
          store?.close();
          ok();
        });
      }),
  };
}

function serveStatic(
  res: ServerResponse,
  dir: string,
  pathname: string,
  token: string,
  method: string,
): void {
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, 'Bad path');
  }
  if (rel.includes('\0')) return send(res, 400, 'Bad path');
  const file = normalize(join(dir, rel));
  if (file !== dir && !file.startsWith(dir + sep)) return send(res, 403, 'Forbidden');
  let target = file;
  if (!existsSync(target) || statSync(target).isDirectory()) {
    // Client-side routes (/library, /runs/x) get the app; missing assets get a 404.
    if (extname(rel)) return send(res, 404, 'Not found');
    target = join(dir, 'index.html');
  }
  if (!existsSync(target)) return send(res, 503, 'The dashboard is not built. Run `pnpm bundle`.');
  let content: Buffer = readFileSync(target);
  const type = TYPES[extname(target)] ?? 'application/octet-stream';
  // The page needs the token for writes (sent in a header, never in a URL).
  if (target.endsWith('index.html'))
    content = Buffer.from(
      content
        .toString('utf8')
        .replace(
          '<meta name="reflex-token" content="">',
          `<meta name="reflex-token" content="${token}">`,
        ),
    );
  // Built assets have content hashes in their names, so they never change.
  const cache = target.endsWith('index.html')
    ? 'no-store'
    : target.includes(`${sep}assets${sep}`)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
  send(res, 200, method === 'HEAD' ? Buffer.alloc(0) : content, type, { 'Cache-Control': cache });
}

async function api(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
): Promise<void> {
  const p = url.pathname;
  const paths = homePaths(ctx.env);
  if (method === 'GET' || method === 'HEAD') {
    if (p === '/api/overview') return json(res, 200, data.overview(ctx));
    if (p === '/api/library') return json(res, 200, data.library(ctx));
    if (p === '/api/runs') {
      const limit = Number(url.searchParams.get('limit') ?? 100);
      const script = url.searchParams.get('script') ?? undefined;
      return json(
        res,
        200,
        data.runs(ctx, {
          ...(script ? { script } : {}),
          limit: Number.isFinite(limit) && limit > 0 ? limit : 100,
        }),
      );
    }
    const m = /^\/api\/runs\/([\w-]{1,80})$/.exec(p);
    if (m) {
      const r = data.run(ctx, m[1]!);
      return r ? json(res, 200, r) : json(res, 404, { error: 'No such run' });
    }
    if (p === '/api/holes') return json(res, 200, data.holes(ctx));
    if (p === '/api/suggestions') return json(res, 200, data.suggestions(ctx));
    if (p === '/api/settings') return json(res, 200, data.settings(ctx));
    return json(res, 404, { error: 'Not found' });
  }

  let input: Record<string, unknown>;
  try {
    input = (await body(req)) as Record<string, unknown>;
  } catch {
    return json(res, 400, { error: 'Bad request body' });
  }
  if (p === '/api/capture') {
    if (typeof input.paused !== 'boolean')
      return json(res, 400, { error: 'paused must be true or false' });
    if (input.paused) {
      mkdirSync(paths.root, { recursive: true });
      writeFileSync(paths.pausedFlag, `${new Date().toISOString()}\n`);
    } else rmSync(paths.pausedFlag, { force: true });
    return json(res, 200, data.settings(ctx));
  }
  if (p === '/api/builtins') {
    const name = input.name;
    if (
      typeof input.on !== 'boolean' ||
      (name !== undefined && (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(name)))
    )
      return json(res, 400, { error: 'name must be a script name and on true or false' });
    const s = builtinSettings(ctx.env);
    if (name === undefined) s.off = !input.on;
    else s.disabled = input.on ? s.disabled.filter((x) => x !== name) : [...s.disabled, name];
    writeBuiltinSettings(s, ctx.env);
    return json(res, 200, data.settings(ctx));
  }
  const dm = /^\/api\/suggestions\/([\w-]{1,80})\/dismiss$/.exec(p);
  if (dm) {
    const store = ctx.store();
    const s = store.findSuggestion(dm[1]!);
    if (!s) return json(res, 404, { error: 'No such suggestion' });
    store.setSuggestionStatus(s.id, 'dismissed');
    return json(res, 200, data.suggestions(ctx));
  }
  return json(res, 404, { error: 'Not found' });
}
