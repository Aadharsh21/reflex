import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CollapseBar, Segmented } from '../src/components.tsx';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

describe('dashboard components', () => {
  it('styles the picked option of a segmented control by the state it really has', () => {
    const html = renderToStaticMarkup(
      <Segmented
        label="Show"
        value="usd"
        options={[
          ['usd', 'Dollars'],
          ['tokens', 'Tokens'],
        ]}
        onChange={() => {}}
      />,
    );
    const state = /(aria-\w+)="true"[^>]*>Dollars/.exec(html)?.[1];
    expect(state).toBeDefined();
    expect(css).toContain(`.segmented button[${state}="true"]`);
  });

  it('draws nothing spent for a run that spent nothing, and a sliver for a tiny spend', () => {
    const baseline = { tokens: 1_000_000, usd: 1 };
    const bar = (tokens: number) =>
      renderToStaticMarkup(<CollapseBar baseline={baseline} spent={{ tokens, usd: 0 }} />);
    expect(bar(0)).toContain('--w:0%');
    expect(bar(1)).toContain('--w:max(3px, 0.00%)');
  });
});
