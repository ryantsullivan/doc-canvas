import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { nameOf } from '../src/features/comments/threads';

const src = fileURLToPath(new URL('../src/', import.meta.url));

/** The lines of a file without its comments, which may call Claude by its name. */
const code = (text: string): string[] =>
  text
    .replaceAll(/\/\*[\s\S]*?\*\//g, (comment) => comment.replaceAll(/[^\n]/g, ''))
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ''));

it('says AI on the page, except where it means the app Claude Code', () => {
  const found = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file))
    .flatMap((file) =>
      code(readFileSync(src + file, 'utf8'))
        .map((line, i) => ({ line, at: `${file}:${i + 1}` }))
        .filter(({ line }) => /\bClaude\b(?! Code)|@claude\b(?!\\b)/.test(line)),
    );
  expect(found).toEqual([]);
});

it('shows AI for what was saved under the older name', () => {
  expect(nameOf({ kind: 'claude', name: 'Claude' })).toBe('AI');
  expect(nameOf({ kind: 'person', name: 'Ana' })).toBe('Ana');
});
