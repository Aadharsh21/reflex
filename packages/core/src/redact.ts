import { basename } from 'node:path';
import { shortHash } from './hash.ts';

/**
 * Secret redaction, applied by the capture hook before anything touches disk.
 *
 * Secrets become typed placeholders such as `<secret:github_token:1a2b3c4d>`. The hash is of
 * the secret itself, so the compiler can still see "the same secret was used in both places"
 * without ever seeing the value. This module must stay dependency-free: it runs in the hook.
 */

interface Rule {
  id: string;
  re: RegExp;
  /** Capture group holding the secret; 0 means the whole match. */
  group: number;
}

const SECRET_NAME = String.raw`[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH)(?:_?\d+)?`;
const QUOTED_KEY =
  'password|passwd|secret|client[_-]?secret|token|access[_-]?token|auth[_-]?token|refresh[_-]?token|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key';

const RULES: Rule[] = [
  {
    id: 'private_key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    group: 0,
  },
  { id: 'anthropic_key', re: /\bsk-ant-[a-z]{2,8}\d{2}-[A-Za-z0-9_-]{20,}/g, group: 0 },
  { id: 'openai_key', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g, group: 0 },
  { id: 'github_token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g, group: 0 },
  { id: 'github_token', re: /\bgithub_pat_[A-Za-z0-9_]{50,}\b/g, group: 0 },
  { id: 'aws_access_key', re: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g, group: 0 },
  {
    id: 'aws_secret_key',
    re: /(aws_secret_access_key|aws_secret_key|secretaccesskey)(["']?\s*[:=]\s*["']?)([A-Za-z0-9/+=]{40})/gi,
    group: 3,
  },
  { id: 'stripe_key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, group: 0 },
  { id: 'stripe_webhook_secret', re: /\bwhsec_[A-Za-z0-9]{24,}\b/g, group: 0 },
  { id: 'slack_token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, group: 0 },
  {
    id: 'slack_webhook',
    re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+/g,
    group: 0,
  },
  { id: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g, group: 0 },
  { id: 'google_oauth_token', re: /\bya29\.[0-9A-Za-z_-]{20,}/g, group: 0 },
  { id: 'google_client_secret', re: /\bGOCSPX-[0-9A-Za-z_-]{20,}/g, group: 0 },
  { id: 'gitlab_token', re: /\bgl(?:pat|dt|rt|cbt|ptt)-[A-Za-z0-9_-]{20,}/g, group: 0 },
  { id: 'huggingface_token', re: /\bhf_[A-Za-z0-9]{30,}\b/g, group: 0 },
  { id: 'digitalocean_token', re: /\bdo[opr]_v1_[a-f0-9]{64}\b/g, group: 0 },
  { id: 'sendgrid_key', re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{32,}/g, group: 0 },
  { id: 'npm_token', re: /\bnpm_[A-Za-z0-9]{36}\b/g, group: 0 },
  {
    id: 'jwt',
    re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
    group: 0,
  },
  {
    id: 'auth_header',
    re: /\b((?:proxy-)?authorization)(["']?\s*[:=]\s*["']?)((?:Bearer|Basic|Token|token|Digest)\s+)([A-Za-z0-9._~+/=-]{8,})/gi,
    group: 4,
  },
  { id: 'bearer_token', re: /\b(Bearer\s+)([A-Za-z0-9._~+/-]{16,}=*)/g, group: 2 },
  {
    id: 'url_password',
    re: /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@'"]+):([^\s@/'"]{3,})@/gi,
    group: 3,
  },
  {
    id: 'env_assignment',
    re: new RegExp(
      String.raw`(?<![A-Za-z0-9_])(${SECRET_NAME})(\s*[:=]\s*)(["']?)([^\s"'\`;&|$<>][^\s"'\`;&|]{3,})\3`,
      'g',
    ),
    group: 4,
  },
  {
    id: 'quoted_secret',
    re: new RegExp(
      String.raw`(?<![A-Za-z0-9_])(["']?)(${QUOTED_KEY})\1(\s*[:=]\s*)(["'])([^"'\n]{4,})\4`,
      'gi',
    ),
    group: 5,
  },
  {
    // `--password hunter2`, `--api-key=abc`: the value of a secret-named flag.
    id: 'flag_secret',
    re: new RegExp(
      String.raw`(?<![\w-])(--(?:[a-z]+-)?(?:${QUOTED_KEY}))(=|\s+)(["']?)([^\s"'\`;&|$<>-][^\s"'\`;&|]{3,})\3`,
      'gi',
    ),
    group: 4,
  },
  {
    // `curl -u name:password`.
    id: 'basic_auth',
    re: /\b(curl\b[^\n|;&]*?\s(?:-u|--user)[= ]?\s*["']?)([^\s:"'$]+):([^\s"'$]{3,})/g,
    group: 3,
  },
  {
    // A YAML or config line that is only `password: value`. Types (`password: string`) are code.
    id: 'config_secret',
    re: new RegExp(
      String.raw`^([ \t]*(?:- )?)(${QUOTED_KEY})(:[ \t]+)(?!(?:string|number|boolean|any|unknown|null|undefined|true|false|none|required|optional)\b)([^\s"'\`$<>{}()[\],;]{6,})[ \t]*$`,
      'gim',
    ),
    group: 4,
  },
];

const PLACEHOLDER = /<secret:[a-z_]+:[0-9a-f]{8}>/;
const STRUCTURAL_KEY =
  /^(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?token|accesstoken|refresh[_-]?token|client[_-]?secret|private[_-]?key|[a-z0-9_]*_(?:token|secret|password|api_key|access_key))$/i;
const ENV_SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;
const ENV_FILE = /^\.env(?:\..+)?$/;
const ENV_FILE_TEMPLATE = /\.(?:example|sample|template|dist|defaults)$/;

/** Bits of Shannon entropy per character. */
export function shannonEntropy(s: string): number {
  if (s.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function placeholder(kind: string, secret: string): string {
  return `<secret:${kind}:${shortHash(secret)}>`;
}

function looksLikeSecretToken(tok: string, before: string): boolean {
  if (PLACEHOLDER.test(tok)) return false;
  if (/^[0-9a-f]+$/i.test(tok)) return false; // hashes, commit ids
  if (/^sha(?:1|256|384|512)-/i.test(tok)) return false;
  if (/sha(?:1|256|384|512)-$|sha(?:1|256|512):$/i.test(before)) return false; // integrity hashes
  if (/data:[^\s]*$/.test(before)) return false; // data URIs
  if ((tok.match(/\//g) ?? []).length > 2) return false; // path-like
  if (tok.includes('--') || tok.startsWith('-')) return false;
  if (!(/[a-z]/.test(tok) && /[A-Z]/.test(tok) && /[0-9]/.test(tok))) return false;
  return shannonEntropy(tok) >= 4.6;
}

export interface RedactorOptions {
  /** Environment to scan for secret-named variables whose values must never be written. */
  env?: NodeJS.ProcessEnv;
}

export class Redactor {
  /** Number of secrets replaced so far. */
  count = 0;
  private readonly envSecrets: { name: string; value: string }[];

  constructor(opts: RedactorOptions = {}) {
    const env = opts.env ?? {};
    this.envSecrets = Object.entries(env)
      .filter(([name, value]) => {
        if (!value || value.length < 8 || !ENV_SECRET_NAME.test(name)) return false;
        if (/^(?:[A-Za-z]:)?[\\/]/.test(value) || /^(?:true|false|\d+)$/i.test(value)) return false;
        return true;
      })
      .map(([name, value]) => ({ name: name.toLowerCase(), value: value as string }))
      .sort((a, b) => b.value.length - a.value.length);
  }

  /** Redact secrets inside free text. `filePath` enables `.env`-file handling. */
  redactString(input: string, filePath?: string): string {
    let s = input;
    for (const { name, value } of this.envSecrets) {
      if (s.includes(value)) {
        const parts = s.split(value);
        this.count += parts.length - 1;
        s = parts.join(placeholder(`env_${name}`.replace(/[^a-z_]/g, '_').slice(0, 40), value));
      }
    }
    if (filePath && isEnvFile(filePath)) s = this.redactEnvFile(s);
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      s = s.replace(rule.re, (...m: unknown[]) => {
        const whole = m[0] as string;
        const secret = (rule.group === 0 ? whole : (m[rule.group] as string | undefined)) ?? '';
        if (secret === '' || PLACEHOLDER.test(secret)) return whole;
        this.count++;
        if (rule.group === 0) return placeholder(rule.id, secret);
        const idx = whole.lastIndexOf(secret);
        return (
          whole.slice(0, idx) + placeholder(rule.id, secret) + whole.slice(idx + secret.length)
        );
      });
    }
    s = s.replace(/[A-Za-z0-9+/_=-]{40,}/g, (tok, offset: number, all: string) => {
      const prev = offset > 0 ? all[offset - 1]! : '';
      if (/[A-Za-z0-9]/.test(prev)) return tok;
      const before = all.slice(Math.max(0, offset - 12), offset);
      if (!looksLikeSecretToken(tok, before)) return tok;
      this.count++;
      return placeholder('high_entropy', tok);
    });
    return s;
  }

  private redactEnvFile(s: string): string {
    return s.replace(
      /^(\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(["']?)(.+?)\2\s*$/gm,
      (whole, lhs: string, q: string, value: string) => {
        if (value.trim() === '' || PLACEHOLDER.test(value)) return whole;
        this.count++;
        return `${lhs}${q}${placeholder('env_file_value', value)}${q}`;
      },
    );
  }

  /** Deep-redact any JSON-like value. Values under secret-named keys are always redacted. */
  redactValue(value: unknown, filePath?: string): unknown {
    if (typeof value === 'string') return this.redactString(value, filePath);
    if (Array.isArray(value)) return value.map((v) => this.redactValue(v, filePath));
    if (value !== null && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      const path = filePath ?? pickPath(obj);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string' && v !== '' && STRUCTURAL_KEY.test(k) && !PLACEHOLDER.test(v)) {
          this.count++;
          out[k] = placeholder('field_secret', v);
        } else {
          out[k] = this.redactValue(v, path);
        }
      }
      return out;
    }
    return value;
  }
}

function pickPath(obj: Record<string, unknown>): string | undefined {
  for (const k of ['file_path', 'filePath', 'path', 'notebook_path']) {
    const v = obj[k];
    if (typeof v === 'string') return v;
  }
  return undefined;
}

/** True for `.env`, `.env.local`, ... but not committed templates like `.env.example`. */
export function isEnvFile(filePath: string): boolean {
  const base = basename(filePath.replace(/\\/g, '/'));
  return ENV_FILE.test(base) && !ENV_FILE_TEMPLATE.test(base);
}

/** Convenience: redact one string with a fresh redactor. */
export function redact(input: string, opts?: RedactorOptions): string {
  return new Redactor(opts).redactString(input);
}
