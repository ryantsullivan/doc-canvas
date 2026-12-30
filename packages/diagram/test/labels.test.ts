import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LabelError, build, listLabels, setLabel, validate } from '../src/index.js';

const fixture = readFileSync(new URL('./fixtures/studio.jsx', import.meta.url), 'utf8');

const source = `import { Frame, Box, Label } from '@doc-canvas/diagram/kit';

export const width = 720;

const steps = [
  { id: 'single', label: 'Single quoted', note: 'Its note' },
  { id: "double", label: "Double quoted" },
];

export default function Diagram() {
  return (
    <Frame height={400} title="Labels">
      <Box id="attr" x={10} y={10} w={200} h={40} label="Attribute" note="Attribute note" />
      <Box id="braced" x={10} y={60} w={200} h={40} label={'Braced single'} />
      <Box id="dbraced" x={10} y={110} w={200} h={40} label={"Braced double"} />
      <Box id="tpl" x={10} y={160} w={200} h={40} label={\`Template\`} />
      <Label id="child" x={300} y={20}>Child text</Label>
      <Label id="multi" x={300} y={60}>
        Words written
        over two lines
      </Label>
      <Label id="expr" x={300} y={100}>{'Expression child'}</Label>
      {steps.map((s, i) => (
        <Box key={s.id} id={s.id} x={300} y={140 + 60 * i} w={200} h={40} label={s.label} note={s.note} />
      ))}
    </Frame>
  );
}
`;

/** Each editable label, with the exact source text that holds its words. */
const SITES: Record<string, string> = {
  single: "'Single quoted'",
  'single.note': "'Its note'",
  double: '"Double quoted"',
  attr: '"Attribute"',
  'attr.note': '"Attribute note"',
  braced: "'Braced single'",
  dbraced: '"Braced double"',
  tpl: '`Template`',
  child: 'Child text',
  multi: 'Words written\n        over two lines',
  expr: "{'Expression child'}",
};

const TEXTS = [
  'New words',
  'He said "hi"',
  "it's Claude's",
  'a {b} c',
  'x < y > z',
  'Q&A',
  '&amp; stays literal',
  'line one\nline two',
  'Party 🎉 time',
  '  padded  ',
  'two  spaces',
  'back\\slash',
  '`tick` ${x}',
  '</Label>',
  'mixed "double" and \'single\'',
  '',
];

/** What the picture shows for some words: the kit collapses runs of spaces when it wraps. */
const shown = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('listLabels', () => {
  it('lists every label in the fixture with its line', () => {
    expect(listLabels(fixture)).toEqual([
      { id: 'studio', text: 'Studio', line: 12 },
      { id: 'tools', text: 'MCP tools', line: 13 },
      { id: 'tools.note', text: "Claude's edits", line: 13 },
      { id: 'ydoc', text: 'Live document', line: 14 },
      { id: 'ydoc.note', text: 'Yjs', line: 14 },
      { id: 'file', text: 'Markdown file', line: 15 },
      { id: 'edits', text: 'edits', line: 16 },
      { id: 'writes', text: 'writes', line: 17 },
    ]);
  });

  it('lists every way of writing a label, in source order, and skips computed ones', () => {
    expect(listLabels(source)).toEqual([
      { id: 'single', text: 'Single quoted', line: 6 },
      { id: 'single.note', text: 'Its note', line: 6 },
      { id: 'double', text: 'Double quoted', line: 7 },
      { id: 'attr', text: 'Attribute', line: 13 },
      { id: 'attr.note', text: 'Attribute note', line: 13 },
      { id: 'braced', text: 'Braced single', line: 14 },
      { id: 'dbraced', text: 'Braced double', line: 15 },
      { id: 'tpl', text: 'Template', line: 16 },
      { id: 'child', text: 'Child text', line: 17 },
      { id: 'multi', text: 'Words written over two lines', line: 18 },
      { id: 'expr', text: 'Expression child', line: 22 },
    ]);
  });

  it('decodes JSX entities and escapes', () => {
    const s = `export const width = 720;
export default () => <g><Label id="a" x={0} y={0}>Q&amp;A</Label><Label id="b" x={0} y={0}>{'it\\'s'}</Label><Box id="c" label="x &lt; y" /></g>;`;
    expect(listLabels(s).map((l) => l.text)).toEqual(['Q&A', "it's", 'x < y']);
  });

  it('agrees with validate', () => {
    expect(validate(source).labels).toEqual(listLabels(source));
  });

  it('builds the test source as it is', () => {
    const r = build(source);
    expect(r.issues).toEqual([]);
  });
});

describe('setLabel', () => {
  for (const [id, literal] of Object.entries(SITES)) {
    describe(`label "${id}"`, () => {
      const at = source.indexOf(literal);
      const before = source.slice(0, at);
      const after = source.slice(at + literal.length);

      it('is found once at its literal', () => {
        expect(at).toBeGreaterThan(0);
        expect(source.indexOf(literal, at + 1)).toBe(-1);
      });

      it.each(TEXTS.map((t) => [JSON.stringify(t), t] as const))(
        'takes %s and changes nothing else',
        (_name, text) => {
          const out = setLabel(source, id, text);
          expect(out.startsWith(before)).toBe(true);
          expect(out.endsWith(after)).toBe(true);
          expect(out.length).toBeGreaterThanOrEqual(before.length + after.length);

          // The words read back exactly, and every other label is untouched.
          const labels = listLabels(out);
          expect(labels.find((l) => l.id === id)?.text).toBe(text);
          // (Lines may shift when a multi-line child becomes one line.)
          const others = (ls: { id: string; text: string }[]) =>
            ls.filter((l) => l.id !== id).map((l) => [l.id, l.text]);
          expect(others(labels)).toEqual(others(listLabels(source)));

          // The module still validates and builds, and the picture shows the new words.
          expect(validate(out).issues).toEqual([]);
          const r = build(out);
          expect(r.issues).toEqual([]);
          const drawn = r.labels.find((l) => l.id === id);
          if (id.startsWith('single') || id === 'double') return; // drawn from data, below
          if (shown(text) === '' && id !== 'child' && id !== 'expr' && id !== 'multi') {
            expect(drawn).toBeUndefined(); // a Box with no words draws no label
          } else {
            expect(shown(drawn?.text ?? '')).toBe(shown(text));
          }
        },
      );
    });
  }

  it('writes words to object data that the picture then draws', () => {
    const s = `import { Frame, Box } from '@doc-canvas/diagram/kit';
export const width = 720;
const steps = [{ id: 'a', label: 'Old', note: 'Old note' }];
export default () => (
  <Frame height={100}>
    {steps.map((s) => <Box key={s.id} id={s.id} x={1} y={1} w={300} h={60} label={s.label} note={s.note} />)}
  </Frame>
);
`;
    const out = setLabel(setLabel(s, 'a', 'He said "it\'s" {fine}'), 'a.note', 'x < y & z');
    const r = build(out);
    expect(r.issues).toEqual([]);
    expect(r.labels).toEqual([
      { id: 'a', text: 'He said "it\'s" {fine}' },
      { id: 'a.note', text: 'x < y & z' },
    ]);
  });

  it('keeps the quote style of the original where it can', () => {
    expect(setLabel(source, 'single', 'New')).toContain("label: 'New'");
    expect(setLabel(source, 'double', 'New')).toContain('label: "New"');
    expect(setLabel(source, 'attr', 'New')).toContain('label="New"');
    expect(setLabel(source, 'braced', 'New')).toContain("label={'New'}");
    expect(setLabel(source, 'dbraced', 'New')).toContain('label={"New"}');
    expect(setLabel(source, 'child', 'New')).toContain(
      '<Label id="child" x={300} y={20}>New</Label>',
    );
  });

  it('moves awkward words in a JSX attribute into an expression', () => {
    expect(setLabel(source, 'attr', 'He said "hi"')).toContain('label={"He said \\"hi\\""}');
    expect(setLabel(source, 'attr', 'Q&A')).toContain('label={"Q&A"}');
  });

  it('rewrites a multi-line child as one expression when the words need it', () => {
    const out = setLabel(source, 'multi', 'line one\nline two');
    expect(out).toContain(
      '<Label id="multi" x={300} y={60}>\n        {"line one\\nline two"}\n      </Label>',
    );
  });

  it('edits the fixture in place', () => {
    const out = setLabel(fixture, 'tools.note', 'Claude’s “edits”');
    expect(out).toBe(fixture.replace(`note="Claude's edits"`, 'note="Claude’s “edits”"'));
    expect(build(out).labels.find((l) => l.id === 'tools.note')?.text).toBe('Claude’s “edits”');
  });

  it('refuses an unknown id', () => {
    expect(() => setLabel(source, 'nope', 'x')).toThrow(LabelError);
    expect(() => setLabel(source, 'nope', 'x')).toThrow(
      expect.objectContaining({ code: 'not-found' }),
    );
  });

  it('refuses a label whose words are computed', () => {
    const s = `const rows = [{ id: 'a', label: 'A'.toUpperCase() }];\nconst el = <Box id="b" label={rows[0].label} />;`;
    for (const id of ['a', 'b']) {
      expect(() => setLabel(s, id, 'x')).toThrow(expect.objectContaining({ code: 'computed' }));
    }
    const kids = `const el = <Label id="c" x={0} y={0}>Hello {name}</Label>;`;
    expect(() => setLabel(kids, 'c', 'x')).toThrow(expect.objectContaining({ code: 'computed' }));
  });

  it('refuses an id used by more than one label', () => {
    const s = `const a = [{ id: 'x', label: 'One' }, { id: 'x', label: 'Two' }];`;
    expect(() => setLabel(s, 'x', 'y')).toThrow(expect.objectContaining({ code: 'ambiguous' }));
    const note = `const a = [{ id: 'x', label: 'One', note: 'N' }, { id: 'x.note', label: 'Two' }];`;
    expect(() => setLabel(note, 'x.note', 'y')).toThrow(
      expect.objectContaining({ code: 'ambiguous' }),
    );
  });

  it('refuses a module that does not parse', () => {
    expect(() => setLabel('const = ;', 'x', 'y')).toThrow(
      expect.objectContaining({ code: 'parse' }),
    );
  });

  it('round-trips every label of the fixture', () => {
    let out = fixture;
    for (const { id } of listLabels(fixture)) out = setLabel(out, id, `${id} {renamed} "now"`);
    const r = build(out);
    expect(r.issues).toEqual([]);
    for (const { id } of listLabels(fixture)) {
      expect(shown(r.labels.find((l) => l.id === id)?.text ?? '')).toBe(`${id} {renamed} "now"`);
    }
    let back = out;
    for (const { id, text } of listLabels(fixture)) back = setLabel(back, id, text);
    expect(listLabels(back)).toEqual(listLabels(fixture));
  });
});

describe('the words after a strip', () => {
  const strips = readFileSync(new URL('./fixtures/layouts/strips.jsx', import.meta.url), 'utf8');

  it('can be changed in place, as the other words can', () => {
    expect(listLabels(strips).map((l) => l.id)).toContain('now.end');
    expect(setLabel(strips, 'now.end', '15 days')).toBe(strips.replace("'14 days'", "'15 days'"));
    // The end of a period is a place on the scale, and no label.
    const roadmap = readFileSync(
      new URL('./fixtures/layouts/roadmap.jsx', import.meta.url),
      'utf8',
    );
    expect(listLabels(roadmap).some((l) => l.id.endsWith('.end'))).toBe(false);
  });
});
