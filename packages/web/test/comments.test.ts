import { describe, expect, it } from 'vitest';
import { asksAi } from '@doc-canvas/core';
import { parseCommentMarkdown, parseInline, safeHref } from '../src/features/comments/markdown';

describe('comment Markdown', () => {
  it('renders bold, italic, code and links', () => {
    expect(parseInline('a **b** *c* _d_ `e` [f](https://x.test/a)')).toEqual([
      { t: 'text', v: 'a ' },
      { t: 'strong', c: [{ t: 'text', v: 'b' }] },
      { t: 'text', v: ' ' },
      { t: 'em', c: [{ t: 'text', v: 'c' }] },
      { t: 'text', v: ' ' },
      { t: 'em', c: [{ t: 'text', v: 'd' }] },
      { t: 'text', v: ' ' },
      { t: 'code', v: 'e' },
      { t: 'text', v: ' ' },
      { t: 'link', href: 'https://x.test/a', c: [{ t: 'text', v: 'f' }] },
    ]);
  });

  it('keeps raw HTML as text', () => {
    expect(parseInline('<img src=x onerror=alert(1)>')).toEqual([
      { t: 'text', v: '<img src=x onerror=alert(1)>' },
    ]);
  });

  it('refuses script and data links', () => {
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref(' JavaScript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,x')).toBeNull();
    expect(safeHref('//evil.test')).toBeNull();
    expect(safeHref('/\\evil.test')).toBeNull();
    expect(safeHref('\\\\evil.test')).toBeNull();
    expect(safeHref('mailto:a@b.test')).toBe('mailto:a@b.test');
    expect(safeHref('../other.md')).toBe('../other.md');
    expect(parseInline('[x](javascript:alert(1))')).toEqual([
      { t: 'text', v: '[x](javascript:alert(1))' },
    ]);
  });

  it('links bare URLs without trailing punctuation', () => {
    expect(parseInline('see https://x.test/a.')).toEqual([
      { t: 'text', v: 'see ' },
      { t: 'link', href: 'https://x.test/a', c: [{ t: 'text', v: 'https://x.test/a' }] },
      { t: 'text', v: '.' },
    ]);
  });

  it('leaves snake_case words alone', () => {
    expect(parseInline('a snake_case_name')).toEqual([{ t: 'text', v: 'a snake_case_name' }]);
  });

  it('splits paragraphs and keeps line breaks', () => {
    expect(parseCommentMarkdown('one\ntwo\n\nthree')).toEqual([
      [{ t: 'text', v: 'one' }, { t: 'br' }, { t: 'text', v: 'two' }],
      [{ t: 'text', v: 'three' }],
    ]);
  });

  it('marks @ai, and @Claude as it was before', () => {
    expect(asksAi('Hi @AI, look')).toBe(true);
    expect(asksAi('mail me@ai.test about @ai/kit')).toBe(false);
    expect(parseInline('@ai ok')[0]).toEqual({ t: 'mention', v: '@ai' });
    expect(parseInline('@ai/kit ok')).toEqual([{ t: 'text', v: '@ai/kit ok' }]);
    expect(asksAi('Hi @Claude, look')).toBe(true);
    expect(asksAi('@claude')).toBe(true);
    expect(asksAi('mail me@claude.test')).toBe(false);
    expect(asksAi('@Claudette')).toBe(false);
    expect(parseInline('@Claude ok')[0]).toEqual({ t: 'mention', v: '@Claude' });
  });
});
