import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answerImportOffer, importOffer, sessionOffer } from '../src/offer.ts';

let home: ReturnType<typeof tempDir>;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  home = tempDir();
  env = { REFLEX_HOME: join(home.dir, 'reflex') };
});
afterEach(() => home.cleanup());

const startup = { source: 'startup' };

describe('the offer to look for past repeats', () => {
  it('opens the first three sessions, then stops; doctor can still show it', () => {
    for (let i = 0; i < 3; i++) expect(sessionOffer(startup, env)).toContain('rfx import');
    expect(sessionOffer(startup, env)).toBeNull();
    expect(importOffer(env)).toContain('rfx import --never');
  });

  it('is not made, or counted, when nobody is there to read it', () => {
    for (const source of ['resume', 'clear', 'compact', undefined])
      expect(sessionOffer({ source }, env)).toBeNull();
    expect(sessionOffer(startup, { ...env, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).toBeNull();
    for (let i = 0; i < 3; i++) expect(sessionOffer(startup, env)).not.toBeNull();
  });

  it('ends with an answer, the off switch or a pause', () => {
    expect(importOffer({ ...env, REFLEX_IMPORT_OFFER: 'off' })).toBeNull();
    expect(importOffer(env)).not.toBeNull();
    mkdirSync(env.REFLEX_HOME!, { recursive: true });
    writeFileSync(join(env.REFLEX_HOME!, 'paused'), '');
    expect(importOffer(env)).toBeNull();
  });

  it.each(['imported', 'declined'] as const)('is not made again once %s', (answer) => {
    sessionOffer(startup, env);
    answerImportOffer(answer, env);
    expect(sessionOffer(startup, env)).toBeNull();
    expect(importOffer(env)).toBeNull();
  });

  it('leaves people who already use Reflex alone', () => {
    const journal = join(env.REFLEX_HOME!, 'journal');
    mkdirSync(journal, { recursive: true });
    for (let i = 0; i < 4; i++) writeFileSync(join(journal, `s${i}.jsonl`), '');
    expect(sessionOffer(startup, env)).toBeNull();
    expect(importOffer({ REFLEX_HOME: env.REFLEX_HOME! })).toBeNull();
  });
});
