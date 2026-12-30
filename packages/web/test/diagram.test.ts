import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { docSchema, parseMarkdown, type Anchor, type CommentThread } from '@doc-canvas/core';
import { DEFAULT_TOKENS } from '../../diagram/src/tokens';
import { diagramFile } from '../src/features/diagrams/api';
import { partOf, partRanges } from '../src/features/comments/parts';

describe('diagramFile', () => {
  it('names the module behind a diagram block', () => {
    expect(diagramFile('plan.canvas/diagrams/flow.svg')).toBe('flow');
    expect(diagramFile('./plan.canvas/diagrams/flow.1a2b3c4d.svg')).toBe('flow.1a2b3c4d');
    expect(diagramFile('my%20plan.canvas/diagrams/flow.svg')).toBe('flow');
  });

  it('is null for any other picture', () => {
    expect(diagramFile('img/flow.svg')).toBeNull();
    expect(diagramFile('plan.canvas/diagrams/flow.png')).toBeNull();
    expect(diagramFile('../plan.canvas/diagrams/flow.svg')).toBeNull();
    expect(diagramFile('plan.canvas/diagrams/../x.svg')).toBeNull();
    expect(diagramFile('plan.canvas/diagrams/Flow.svg')).toBeNull();
    expect(diagramFile('')).toBeNull();
  });
});

describe('diagram tokens', () => {
  const css = readFileSync(
    new URL('../src/features/diagrams/diagrams.css', import.meta.url),
    'utf8',
  );
  const block = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return css.slice(at, css.indexOf('}', at));
  };
  const value = (text: string, name: string) =>
    new RegExp(`--dc-diagram-${name}:\\s*([^;]+);`).exec(text)?.[1]?.trim();

  it('defines every token the diagram package names', () => {
    for (const name of Object.keys(DEFAULT_TOKENS.light))
      expect(value(css, name), name).toBeTruthy();
  });

  it('keeps the series and fills in step with the validated palette, in both themes', () => {
    const light = block(':root');
    const dark = block(":root[data-theme='dark']");
    const media = block(":root:not([data-theme='light'])");
    for (const name of Object.keys(DEFAULT_TOKENS.light).filter((n) => /^(series|fill)-/.test(n))) {
      const key = name as keyof typeof DEFAULT_TOKENS.light;
      expect(value(light, name), name).toBe(DEFAULT_TOKENS.light[key]);
      expect(value(dark, name), name).toBe(DEFAULT_TOKENS.dark[key]);
      expect(value(media, name), name).toBe(DEFAULT_TOKENS.dark[key]);
    }
  });
});

describe('threads on a part of a diagram', () => {
  const doc = docSchema().nodeFromJSON(
    parseMarkdown(
      [
        '# Plan',
        '',
        'Before.',
        '',
        ':::diagram{id=flow}',
        '![Flow](plan.canvas/diagrams/flow.svg)',
        ':::',
        '',
        'After.',
      ].join('\n'),
    ).doc,
  );
  const thread = (id: string, anchor: Anchor): CommentThread => ({
    id,
    anchor,
    status: 'open',
    comments: [],
  });

  it('are placed on the diagram they name', () => {
    const t = thread('c1', {
      quote: '',
      prefix: 'Before.',
      suffix: 'After.',
      part: { diagram: 'flow', name: 'tools', text: 'MCP tools' },
    });
    const ranges = partRanges(doc, [t]);
    const r = ranges.get('c1')!;
    expect(doc.nodeAt(r.from)?.type.name).toBe('diagram');
    expect(r.to - r.from).toBe(doc.nodeAt(r.from)!.nodeSize);
    expect(partOf(t)).toEqual({ diagram: 'flow', name: 'tools', text: 'MCP tools' });
  });

  it('are left out when the diagram is gone, and plain threads are not parts', () => {
    const gone = thread('c2', {
      quote: '',
      prefix: '',
      suffix: '',
      part: { diagram: 'x', name: 'a' },
    });
    const plain = thread('c3', { quote: 'Before', prefix: '', suffix: '' });
    expect(partRanges(doc, [gone, plain]).size).toBe(0);
    expect(partOf(plain)).toBeNull();
  });
});
