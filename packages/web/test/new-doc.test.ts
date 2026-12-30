import { describe, expect, it } from 'vitest';
import { pathFor } from '../src/features/workspace/paths';

describe('the file name of a new document', () => {
  it('keeps the letters of every script', () => {
    expect(pathFor('Q3 launch plan', 'docs')).toBe('docs/q3-launch-plan.md');
    expect(pathFor('Été 日本', '')).toBe('ete-日本.md');
    expect(pathFor('?!', '')).toBe('untitled.md');
  });

  it('never cuts a character in half, or makes a name too long for a disk', () => {
    const path = pathFor(`a${'𠮷'.repeat(90)}`, '');
    expect(() => encodeURIComponent(path)).not.toThrow();
    expect(Buffer.byteLength(path)).toBeLessThan(255);
  });
});
