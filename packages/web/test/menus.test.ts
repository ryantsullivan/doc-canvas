import { describe, expect, it } from 'vitest';
import { filterItems, scoreItem } from '../src/features/menus/filter';
import { normalizeHref } from '../src/features/menus/links';

describe('filterItems', () => {
  const items = [
    { title: 'Text', keywords: ['paragraph'] },
    { title: 'Heading 1', keywords: ['h1', 'title'] },
    { title: 'Heading 2', keywords: ['h2'] },
    { title: 'Bulleted list', keywords: ['ul'] },
    { title: 'Numbered list', keywords: ['ol'] },
    { title: 'Divider', keywords: ['horizontal rule', 'hr'] },
  ];
  it('keeps everything in order with no query', () => {
    expect(filterItems(items, '  ')).toEqual(items);
  });
  it('ranks a title prefix over a word and a keyword', () => {
    expect(filterItems(items, 'list').map((i) => i.title)).toEqual([
      'Bulleted list',
      'Numbered list',
    ]);
    expect(filterItems(items, 'h1')[0]!.title).toBe('Heading 1');
    expect(filterItems(items, 'rule')[0]!.title).toBe('Divider');
  });
  it('matches letters in order as a last resort', () => {
    expect(filterItems(items, 'hdg2').map((i) => i.title)).toEqual(['Heading 2']);
    expect(scoreItem(items[0]!, 'zz')).toBe(0);
  });
});

describe('normalizeHref', () => {
  it('adds https to a bare domain and mailto to an address', () => {
    expect(normalizeHref('example.com/a')).toBe('https://example.com/a');
    expect(normalizeHref('example.com:8080/docs')).toBe('https://example.com:8080/docs');
    expect(normalizeHref('localhost:3000')).toBe('https://localhost:3000');
    expect(normalizeHref('tel:+15550100')).toBe('tel:+15550100');
    expect(normalizeHref(' ada@example.com ')).toBe('mailto:ada@example.com');
  });
  it('keeps schemes and in-site links', () => {
    expect(normalizeHref('http://x.test')).toBe('http://x.test');
    expect(normalizeHref('#notes')).toBe('#notes');
    expect(normalizeHref('./other.md')).toBe('./other.md');
    expect(normalizeHref('api.md')).toBe('api.md');
    expect(normalizeHref('specs/api.md#auth')).toBe('specs/api.md#auth');
    expect(normalizeHref('git.example/a/README.md')).toBe('https://git.example/a/README.md');
    expect(normalizeHref('ada@company.md')).toBe('mailto:ada@company.md');
  });
  it('refuses empty input and script schemes', () => {
    expect(normalizeHref('   ')).toBeNull();
    expect(normalizeHref('javascript:alert(1)')).toBeNull();
  });
});

describe('filterItems with several words', () => {
  it('matches when every word starts a word of the title or keywords', () => {
    const items = [
      { title: 'Theme: Dark', keywords: ['theme', 'mode'] },
      { title: 'Undo', keywords: ['back'] },
      { title: 'Bulleted list', keywords: ['unordered'] },
    ];
    expect(filterItems(items, 'theme dark').map((i) => i.title)).toEqual(['Theme: Dark']);
    expect(filterItems(items, 'undo')[0]!.title).toBe('Undo');
  });
});
