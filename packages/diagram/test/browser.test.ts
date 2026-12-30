// The browser build locks host constructors for good (the frame origin draws nothing else), so it
// runs in a test file of its own.
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { build } from '../src/index.js';
import { build as browserBuild } from '../src/browser.js';

const fixture = readFileSync(new URL('./fixtures/studio.jsx', import.meta.url), 'utf8');
const mod = (body: string) =>
  `import { Frame, Box } from '@doc-canvas/diagram/kit';\nexport const width = 720;\nexport default function D() {\n${body}\n}\n`;

test('builds the fixture in the browser entry with functionRunner', () => {
  const expected = build(fixture).svg;
  const r = browserBuild(fixture);
  expect(r.issues).toEqual([]);
  expect(r.stage).toBe('done');
  expect(r.svg).toBe(expected);
});

test('the browser build keeps host constructors out of reach, for good', () => {
  const b = browserBuild(
    mod(
      `const k = ['constr', 'uctor'].join('');\nconst F = Box[k];\nF('return 1')();\nreturn <Frame height={40} />;`,
    ),
  );
  expect(b.ok).toBe(false);
  expect(JSON.stringify(b.issues)).toMatch(/Code generation/);
  expect(() => (() => 1).constructor('return 1')).toThrow(EvalError);
});
