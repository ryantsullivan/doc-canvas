import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR, safeColor } from '../src/lib/user';

describe('safeColor', () => {
  it('keeps hex colours and design tokens', () => {
    expect(safeColor('#2b5a87')).toBe('#2b5a87');
    expect(safeColor('#fff')).toBe('#fff');
    expect(safeColor('var(--color-claude)')).toBe('var(--color-claude)');
  });

  it('drops anything that could inject CSS', () => {
    expect(safeColor('red; background: url(http://x)')).toBe(DEFAULT_COLOR);
    expect(safeColor('var(--color-a); color: red')).toBe(DEFAULT_COLOR);
    expect(safeColor(undefined)).toBe(DEFAULT_COLOR);
    expect(safeColor(42)).toBe(DEFAULT_COLOR);
  });
});

describe('withFeatures', async () => {
  const { withFeatures } = await import('../src/editor/extensions');
  const { Extension } = await import('@tiptap/core');
  const a = Extension.create({ name: 'a' });
  const b = Extension.create({ name: 'b' });

  it('replaces an extension of the same name in place and appends the rest', () => {
    const a2 = Extension.create({ name: 'a' });
    const c = Extension.create({ name: 'c' });
    expect(withFeatures([a, b], [c, a2])).toEqual([a2, b, c]);
  });

  it('refuses two features with one name', () => {
    expect(() => withFeatures([a], [b, Extension.create({ name: 'b' })])).toThrow(/named "b"/);
  });
});
