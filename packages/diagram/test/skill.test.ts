import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { build } from '../src/index.js';
import * as kit from '../src/kit/index.js';

const guide = readFileSync(
  new URL('../../../skills/doc-canvas/visuals.md', import.meta.url),
  'utf8',
);

describe('what Claude reads about drawing', () => {
  const examples = [...guide.matchAll(/```jsx\n([\s\S]*?)```/g)].map((m) => m[1]!);

  it('has examples that draw as they are', async () => {
    expect(examples.length).toBeGreaterThan(1);
    for (const example of examples) {
      const drawing = await build(example);
      expect(drawing.issues).toEqual([]);
      expect(drawing.ok).toBe(true);
    }
  });

  it('names only parts that the kit has', () => {
    const names = [...guide.matchAll(/^- `([A-Z]\w+)`:/gm)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) expect(kit).toHaveProperty(name);
  });
});
