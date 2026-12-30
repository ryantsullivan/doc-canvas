// What the shared UX standard says of a plain look (C10, L8, L10, L12 and X11), as far as the sources can show it.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(import.meta.dirname, '..', 'src');
const read = (endings: string[]) =>
  readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((name) => endings.some((ending) => name.endsWith(ending)))
    .map((name) => ({
      name: name.replaceAll('\\', '/'),
      text: readFileSync(join(src, name), 'utf8'),
    }));
/** The lines in which `pattern` is found, with their file. Comments are left out. */
const found = (files: { name: string; text: string }[], pattern: RegExp) =>
  files.flatMap(({ name, text }) =>
    text
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && pattern.test(line))
      .map((line) => `${name}: ${line.trim()}`),
  );

describe('the plain look', () => {
  const css = read(['.css']);
  const pages = read(['.tsx', '.ts']);

  it('has nothing that goes on moving', () => {
    expect(found(css, /\binfinite\b/)).toEqual([]);
  });

  it('has no words in capitals only, and none spaced out', () => {
    expect(found(css, /text-transform:\s*uppercase|letter-spacing:\s*[\d.]/)).toEqual([]);
  });

  it('has no stripe at the side of a box', () => {
    // A quote has its grey bar, and the outline marks where the person is.
    expect(found(css, /border-(left|inline-start):\s*[2-9]px/).sort()).toEqual([
      'features/navigation/navigation.css: border-left: 2px solid transparent;',
      'styles/page.css: border-inline-start: 3px solid var(--color-border-strong);',
    ]);
  });

  it('has no dots between words', () => {
    // Bullets in text pasted from an office app are read, not shown.
    const dots = found([...pages, ...css], /·/);
    expect(dots.filter((line) => !line.includes('clipboard/office.ts'))).toEqual([]);
  });

  it('has the sparkle only on what asks the AI', () => {
    const commands = found(pages, /'[\w.-]+': Sparkles/).map(
      (line) => /'([\w.-]+)'/.exec(line)![1],
    );
    expect([...new Set(commands)].sort()).toEqual(['claude.ask', 'claude.askHere']);
    const files = new Set(found(pages, /<Sparkles|\(Sparkles\)/).map((line) => line.split(':')[0]));
    expect([...files].sort()).toEqual([
      'features/blocks/BlockBar.tsx',
      'features/contextMenu/pageMenu.ts',
      'features/diagrams/DiagramView.tsx',
      'features/facts/FactCard.tsx',
      'features/firstSteps/FirstSteps.tsx',
      'features/menus/bubble.tsx',
      'features/navigation/outline/Outline.tsx',
    ]);
  });
});
