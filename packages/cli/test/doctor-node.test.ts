import { describe, expect, it } from 'vitest';
import { checkNode } from '../src/commands/doctor.ts';

describe('rfx doctor: Node.js version', () => {
  it.each(['22.18.0', '22.24.0', '24.0.0', '26.13.1'])('accepts %s', (v) => {
    expect(checkNode(v).status).toBe('pass');
  });

  it.each(['20.19.0', '22.17.1', '23.11.0'])('rejects %s and says what to install', (v) => {
    const check = checkNode(v);
    expect(check.status).toBe('fail');
    expect(check.fix).toContain('24 LTS');
  });
});
