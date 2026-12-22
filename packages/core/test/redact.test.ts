import { describe, expect, it } from 'vitest';
import { isEnvFile, Redactor, redact, shannonEntropy } from '../src/redact.ts';

// Every token here is fake. They are assembled from pieces so no scanner mistakes the
// source file for a leak, and none of them would pass a provider's checksum.
const j = (...p: string[]) => p.join('');
const FAKE = {
  github: j('gh', 'p_', 'FAKEfakeFAKEfake0123456789abcdefABCD'),
  githubPat: j(
    'github',
    '_pat_',
    '11FAKE0000000000000000_',
    'fakefakefakefakefakefakefakefakefakefakefakefake0000',
  ),
  openai: j('sk-', 'proj-', 'FAKEfakeFAKEfake0123456789FAKEfakeFAKE'),
  anthropic: j('sk-', 'ant-', 'api03-', 'FAKEfakeFAKEfake0123456789-FAKEfake_FAKE'),
  awsId: j('AKIA', 'IOSFODNN7EXAMPLE'),
  awsSecret: j('wJalrXUtnFEMI/K7MDENG/', 'bPxRfiCYEXAMPLEKEY000'),
  stripe: j('sk_', 'test_', 'FAKEfake0123456789FAKEfake'),
  slack: j('xox', 'b-', '000000000000-000000000000-FAKEfakeFAKEfake'),
  slackHook: j('https://hooks.slack.com/services/', 'T00000000/B00000000/', 'FAKEfakeFAKEfake'),
  google: j('AI', 'za', 'SyFAKE_fake-FAKEfake0123456789abcde'),
  npm: j('npm', '_', 'FAKEfakeFAKEfake0123456789FAKEfake01'),
  jwt: j('eyJ', 'hbGciOiJIUzI1NiJ9', '.eyJ', 'zdWIiOiJmYWtlIn0', '.', 'FAKEsignatureFAKE123'),
  bearer: j('Fake', 'BearerToken0123456789abcdef'),
  entropy: j('Zq8vP2mXk9', 'Lr4TbW7nYc3', 'Hd6Js1Fg5Vu0', 'Qe8Ra2', 'Xw5Np7Bk'),
};

const SECRET_CASES: [string, string, string][] = [
  [
    'github token in a command',
    `git remote set-url origin https://x:${FAKE.github}@github.com/a/b`,
    FAKE.github,
  ],
  ['github token bare', `export TOKEN_VALUE ${FAKE.github}`, FAKE.github],
  ['github fine-grained pat', `gh auth login --with-token ${FAKE.githubPat}`, FAKE.githubPat],
  ['openai key', `OPENAI_KEY_IS ${FAKE.openai}`, FAKE.openai],
  [
    'anthropic key',
    `curl -H "x-api-key: ${FAKE.anthropic}" https://api.example.com`,
    FAKE.anthropic,
  ],
  ['aws access key id', `aws configure set aws_access_key_id ${FAKE.awsId}`, FAKE.awsId],
  ['aws secret in ini', `aws_secret_access_key = ${FAKE.awsSecret}`, FAKE.awsSecret],
  ['stripe key', `stripe login --api-key ${FAKE.stripe}`, FAKE.stripe],
  ['slack token', `slack-cli --token ${FAKE.slack}`, FAKE.slack],
  ['slack webhook', `curl -X POST ${FAKE.slackHook} -d '{}'`, FAKE.slackHook],
  ['google api key', `const url = "https://maps.example.com/?key=${FAKE.google}"`, FAKE.google],
  ['npm token', `//registry.npmjs.org/:_authToken=${FAKE.npm}`, FAKE.npm],
  ['jwt', `cookie: session=${FAKE.jwt}`, FAKE.jwt],
  [
    'authorization header',
    `curl -H "Authorization: Bearer ${FAKE.bearer}" https://api.example.com`,
    FAKE.bearer,
  ],
  [
    'basic auth header',
    'Authorization: Basic ZmFrZXVzZXI6ZmFrZXBhc3M=',
    'ZmFrZXVzZXI6ZmFrZXBhc3M=',
  ],
  ['url password', 'postgres://admin:fakePassw0rd!@db.internal:5432/app', 'fakePassw0rd!'],
  ['env assignment', 'DATABASE_PASSWORD=fakeHunter22 npm run migrate', 'fakeHunter22'],
  ['quoted env assignment', 'export MY_API_KEY="fake-key-value-123"', 'fake-key-value-123'],
  ['yaml secret', 'STRIPE_SECRET: fakeyamlsecret99', 'fakeyamlsecret99'],
  ['json password field', '{"username": "dev", "password": "fakePass!word"}', 'fakePass!word'],
  [
    'code api key literal',
    "const client = new Client({ apiKey: 'fake-0123456789' });",
    'fake-0123456789',
  ],
  ['gitlab token', `git clone https://x/ glpat-${'fAkE0'.repeat(5)}`, `glpat-${'fAkE0'.repeat(5)}`],
  ['hugging face token', `login hf_${'fAkE0'.repeat(7)}`, `hf_${'fAkE0'.repeat(7)}`],
  ['digitalocean token', `dop_v1_${'fa0e'.repeat(16)}`, `dop_v1_${'fa0e'.repeat(16)}`],
  [
    'sendgrid key',
    `SG.${'fAkE'.repeat(5)}.${'fAkE'.repeat(10)}xyz`,
    `SG.${'fAkE'.repeat(5)}.${'fAkE'.repeat(10)}xyz`,
  ],
  ['password flag', 'mysql -h db --password fakeHunter22 app', 'fakeHunter22'],
  ['api key flag', 'deploy --api-key=fakeKey1234 --prod', 'fakeKey1234'],
  ['curl basic auth', 'curl -s -u dev:fakeHunter22 https://x.test', 'fakeHunter22'],
  ['yaml password line', 'db:\n  user: dev\n  password: fakeHunter22\n', 'fakeHunter22'],
  ['high entropy string', `token blob ${FAKE.entropy} end`, FAKE.entropy],
  [
    'private key block',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIfakefakefake\nfakefake==\n-----END RSA PRIVATE KEY-----',
    'MIIfakefakefake',
  ],
];

const NORMAL_CORPUS = [
  'git status --porcelain',
  'git log --oneline -n 20',
  'commit 3f2a9c1b7d8e4f6a0b1c2d3e4f5a6b7c8d9e0f1a',
  'Author: Jane Dev <jane@example.com>',
  'npm install --save-dev typescript@5.9.3',
  '"integrity": "sha512-Zq8vP2mXk9Lr4TbW7nYc3Hd6Js1Fg5Vu0Qe8Ra2Lr4TbW7nYc3Hd6Js1Fg5Vu0Qe8Ra2Lr4Tb=="',
  'const tokenCount = usage.input_tokens + usage.output_tokens;',
  'function getPasswordStrength(password: string): number { return password.length; }',
  'const passwordInput = document.getElementById("password");',
  'export const API_KEY_HEADER = "x-api-key";',
  'interface Login {\n  user: string;\n  password: string\n}',
  '  token: required',
  'gh secret set --password-stdin < file',
  'rfx login --token $TOKEN',
  'curl -u "$USER:$PASS" https://x.test',
  'if (!process.env.GITHUB_TOKEN) throw new Error("missing token");',
  'GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}',
  'export AUTH_TOKEN=$AUTH_TOKEN_FROM_VAULT',
  'id: 550e8400-e29b-41d4-a716-446655440000',
  'src/components/very/deeply/nested/folder/structure/Component.test.tsx',
  'https://github.com/Aadharsh21/Reflex/pull/42/files#diff-3f2a9c1b7d8e4f6a0b1c2d3e',
  'Tests: 128 passed, 0 failed (3.42s)',
  'error TS2345: Argument of type "string" is not assignable to parameter of type "number".',
  ' M packages/core/src/redact.ts\n?? packages/core/test/redact.test.ts',
  'thisIsAVeryLongButPerfectlyOrdinaryFunctionNameForTesting1 = () => 1',
  'docker run --rm -p 3000:3000 node:24-alpine',
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'The secret to good tests is small fixtures.',
  'max_tokens: 1024',
  'tokenizer: "cl100k_base"',
  'session_id: 7c1f8a5e-0b2d-4c3e-9f1a-2b3c4d5e6f70',
  'Bearer authentication is described in RFC 6750.',
  'postgres://localhost:5432/app',
  'KEY_COLUMN = "id"',
  'const secretSauce = compute(input);',
  '-rw-r--r--  1 dev  staff  4096 Nov 27 04:03 package.json',
];

describe('redaction', () => {
  it.each(SECRET_CASES)('redacts %s', (_label, input, secret) => {
    const out = redact(input);
    expect(out).not.toContain(secret);
    expect(out).toMatch(/<secret:[a-z_]+:[0-9a-f]{8}>/);
  });

  it.each(NORMAL_CORPUS)('leaves normal text alone: %s', (input) => {
    expect(redact(input)).toBe(input);
  });

  it('gives the same secret the same placeholder', () => {
    const out = redact(`a ${FAKE.github} b ${FAKE.github}`);
    const ids = out.match(/<secret:[^>]+>/g)!;
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it('redacts values of secret-named environment variables wherever they appear', () => {
    const r = new Redactor({ env: { MY_SERVICE_TOKEN: 'plainlookingvalue', HOME: '/home/dev' } });
    const out = r.redactString('echo plainlookingvalue and /home/dev');
    expect(out).not.toContain('plainlookingvalue');
    expect(out).toContain('/home/dev');
    expect(r.count).toBe(1);
  });

  it('ignores path-like and boolean env values', () => {
    const r = new Redactor({ env: { SSH_AUTH_SOCK: '/tmp/ssh-agent.sock', USE_AUTH: 'true' } });
    expect(r.redactString('/tmp/ssh-agent.sock true')).toBe('/tmp/ssh-agent.sock true');
  });

  it('redacts every value in .env files but not in templates', () => {
    const body = 'PORT=3000\nexport DB_URL="postgres://localhost/app"\n\nNAME=\n';
    const r = new Redactor();
    const out = r.redactString(body, '/repo/.env.local');
    expect(out).not.toContain('3000');
    expect(out).not.toContain('postgres://localhost/app');
    expect(out).toContain('NAME=\n');
    expect(r.redactString(body, '/repo/.env.example')).toBe(body);
    expect(isEnvFile('C:\\repo\\.env')).toBe(true);
    expect(isEnvFile('environment.ts')).toBe(false);
  });

  it('deep-redacts objects, including secret-named keys and file contents', () => {
    const r = new Redactor();
    const out = r.redactValue({
      tool_input: { file_path: '/repo/.env', content: 'SECRET_THING=abc' },
      nested: [{ token: 'opaque', count: 3 }, `x ${FAKE.npm}`],
    }) as Record<string, unknown>;
    const text = JSON.stringify(out);
    expect(text).not.toContain('abc');
    expect(text).not.toContain('opaque');
    expect(text).not.toContain(FAKE.npm);
    expect(text).toContain('"count":3');
  });

  it('does not re-redact placeholders', () => {
    const once = redact(`k ${FAKE.github}`);
    expect(redact(once)).toBe(once);
  });

  it('computes entropy', () => {
    expect(shannonEntropy('')).toBe(0);
    expect(shannonEntropy('aaaa')).toBe(0);
    expect(shannonEntropy('ab')).toBeCloseTo(1);
  });
});
