import { describe, expect, it } from 'vitest';
import { build, listLabels, setLabel, validate } from '../src/index.js';
import { DATA_LABEL } from '../src/data.js';

const module = (data: string, body = '{r.Name}') =>
  [
    "import { Frame, Label } from '@doc-canvas/diagram/kit';",
    'export const width = 720;',
    `export const data = ${data};`,
    'export default function D({ rows }) {',
    '  return (<Frame height={60}>',
    '    {rows.map((r, i) => (',
    `      <Label key={i} id={\`v-\${i}\`} x={12 + r.Amount} y={20}>${body}</Label>`,
    '    ))}',
    '  </Frame>);',
    '}',
  ].join('\n');

describe('a drawing from rows', () => {
  const source = module('`\nName,Amount\nSales,95\n"Flour, butter",-8\n`');

  it('gets its rows, with numbers as numbers', () => {
    const drawn = build(source);
    expect(drawn.issues).toEqual([]);
    expect(drawn.labels.map((l) => l.text)).toEqual(['Sales', 'Flour, butter']);
    expect(drawn.svg).toContain('x="107"');
    // Their words are not written in the module, so they are changed in the rows.
    expect(listLabels(source)).toEqual([]);
    expect(validate(source).data).toContain('Sales,95');
  });

  it('takes new rows, whatever is in them, and keeps the rest', () => {
    const csv = 'Name,Amount\n`a` ${b} \\n,3';
    const next = setLabel(source, DATA_LABEL, csv);
    expect(validate(next).issues).toEqual([]);
    expect(validate(next)).toMatchObject({ ok: true, data: `\n${csv}\n` });
    expect(build(next).labels[0]!.text).toBe('`a` ${b} \\n');
    expect(next.slice(next.indexOf('export default'))).toBe(
      source.slice(source.indexOf('export default')),
    );
  });

  it('says what is wrong with rows', () => {
    const messages = (s: string) =>
      build(s)
        .issues.map((i) => i.message)
        .join();
    expect(messages(module('`Name,Amount\nA,${1 + 1}`'))).toContain('nothing computed');
    expect(messages(module('"Name,Amount"'))).toContain('at least one row');
    // A word where the drawing needs a number.
    expect(messages(module('"Name,Amount\\nA,many"', '{r.Name}'))).toContain('is not a number');
  });

  it('takes sizes in any unit', () => {
    const dot = '<circle key={9} cx="1rem" cy="1cm" r="2pt" strokeWidth="inherit" /> || <Label';
    expect(build(module('"Name,Amount\\nA,1"').replace('<Label', dot)).issues).toEqual([]);
  });

  it('refuses a path with no number in it, and rows that were changed since', () => {
    const path = module('"Name,Amount\\nA,many"').replace(
      '<Label',
      '<path key={9} d={`M12 ${r.Amount * 2}H9`} /> || <Label',
    );
    expect(build(path).issues[0]!.message).toContain('d="M12 NaNH9"');
    expect(setLabel(source, DATA_LABEL, 'Name,Amount\nA,1', validate(source).data)).toContain(
      'A,1',
    );
    expect(() => setLabel(source, DATA_LABEL, 'Name,Amount\nA,1', 'Name,Amount\nB,2')).toThrow(
      'in the meantime',
    );
  });

  it('leaves a `data` of another kind alone', () => {
    const own = module('[{ Name: "A", Amount: 1 }]')
      .replace('{ rows }', '')
      .replace('rows.map', 'data.map');
    expect(build(own).issues).toEqual([]);
    expect(validate(own).data).toBeUndefined();
    expect(() => setLabel(own, DATA_LABEL, 'a,b\n1,2')).toThrow('no rows');
  });
});
