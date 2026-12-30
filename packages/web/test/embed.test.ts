import { describe, expect, it } from 'vitest';
import { embedTarget } from '../src/features/blocks/EmbedView';

describe('embedTarget', () => {
  it('resolves repo pages relative to the doc', () => {
    expect(embedTarget('docs/plan.md', 'pages/a.html')).toEqual({
      kind: 'repo',
      path: 'docs/pages/a.html',
    });
    expect(embedTarget('docs/plan.md', '../site/a.html')).toEqual({
      kind: 'repo',
      path: 'site/a.html',
    });
    // A plain path, encoded once where it is used.
    expect(embedTarget('docs/plan.md', 'pages/my%20chart.html')).toEqual({
      kind: 'repo',
      path: 'docs/pages/my chart.html',
    });
    expect(embedTarget('docs/plan.md', 'pages/my chart.html')).toEqual({
      kind: 'repo',
      path: 'docs/pages/my chart.html',
    });
  });

  it('finds a file of another canvas, whatever its folder is called', () => {
    expect(embedTarget('docs/plan.md', '../100%25 %23 costs.sheet')).toEqual({
      kind: 'repo',
      path: '100% # costs.sheet',
    });
  });

  it('treats https addresses as web pages and refuses other schemes', () => {
    expect(embedTarget('a.md', 'https://example.com/x')).toMatchObject({ kind: 'web' });
    for (const src of [
      'http://example.com',
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///etc',
    ])
      expect(embedTarget('a.md', src)).toEqual({ kind: 'none' });
  });

  it('has no target without a src', () => {
    expect(embedTarget('a.md', '')).toEqual({ kind: 'none' });
  });
});
