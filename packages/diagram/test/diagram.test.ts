import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  build,
  checkSvg,
  compile,
  instantiate,
  renderToSvg,
  validate,
  vmRunner,
  withoutCodeGeneration,
  type IssueCode,
} from '../src/index.js';
import { functionRunner } from '../src/runtime.js';
import { DEFAULT_TOKENS, TOKEN_NAMES } from '../src/tokens.js';

const fixture = readFileSync(new URL('./fixtures/studio.jsx', import.meta.url), 'utf8');

/** A valid module with `body` before the return and `jsx` inside the frame. */
function mod({ body = '', jsx = '', top = '' } = {}): string {
  return [
    "import { Frame, Box, Label, Arrow } from '@doc-canvas/diagram/kit';",
    'export const width = 720;',
    top,
    'export default function D({ rows }) {',
    `  ${body}`,
    '  return (',
    '    <Frame height={200}>',
    `      ${jsx}`,
    '    </Frame>',
    '  );',
    '}',
    '',
  ].join('\n');
}

/** The 1-based line of the first line containing `needle`. */
function lineOf(source: string, needle: string): number {
  const i = source.split('\n').findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`"${needle}" is not in the source`);
  return i + 1;
}

function codes(source: string): IssueCode[] {
  return validate(source).issues.map((i) => i.code);
}

/** Expect an issue with this code on the line holding `needle`. */
function expectIssue(source: string, code: IssueCode, needle: string): void {
  const v = validate(source);
  expect(v.ok).toBe(false);
  const line = lineOf(source, needle);
  expect(v.issues.map((i) => `${i.code}@${i.line}`)).toContain(`${code}@${line}`);
}

function expectOk(source: string): void {
  const v = validate(source);
  expect(v.issues).toEqual([]);
  expect(v.ok).toBe(true);
}

describe('validator', () => {
  it('accepts the fixture and reports its width and labels', () => {
    const v = validate(fixture);
    expect(v.issues).toEqual([]);
    expect(v.width).toBe(720);
    expect(v.labels.map((l) => l.id)).toEqual([
      'studio',
      'tools',
      'tools.note',
      'ydoc',
      'ydoc.note',
      'file',
      'edits',
      'writes',
    ]);
  });

  it('accepts the base module used by these tests', () => {
    expectOk(mod());
  });

  describe('imports and exports', () => {
    it('allows react and the kit only', () => {
      expectOk(`import { useMemo } from 'react';\n${mod()}`);
      const s = `import fs from 'node:fs';\n${mod()}`;
      expectIssue(s, 'import', "from 'node:fs'");
      expectIssue(`import 'fs';\n${mod()}`, 'import', "import 'fs'");
      expectIssue(`import x from './other.js';\n${mod()}`, 'import', './other.js');
      expectIssue(`import x from 'react-dom/server';\n${mod()}`, 'import', 'react-dom');
    });

    it('refuses re-exports of every form', () => {
      for (const line of [
        "export * from 'react';",
        "export * as K from '@doc-canvas/diagram/kit';",
        "export { Box } from '@doc-canvas/diagram/kit';",
      ]) {
        expectIssue(mod({ top: line }), 'import', line);
      }
    });

    it('needs a default export that is a function', () => {
      const none = mod().replace('export default function', 'export function');
      expect(codes(none)).toContain('export');
      expectIssue(mod().replace('export default function D', 'function D'), 'export', 'import');
      const obj = 'export const width = 720;\nexport default { a: 1 };\n';
      expectIssue(obj, 'export', 'export default');
      const cls = 'export const width = 720;\nexport default class D {}\n';
      expectIssue(cls, 'export', 'export default');
      expectOk('export const width = 720;\nexport default () => null;\n');
      expectOk('export const width = 720;\nconst D = () => null;\nexport default D;\n');
    });
  });

  describe('width', () => {
    const w = (decl: string) => `${decl}\nexport default function D() { return null; }\n`;

    it('needs a fixed literal width in range', () => {
      expect(validate(w('export const width = 720;')).width).toBe(720);
      expect(validate(w('export const width = 240;')).ok).toBe(true);
      expect(validate(w('export const width = 1600;')).ok).toBe(true);
    });

    it.each([
      ['missing', '// no width', 1],
      ['let', 'export let width = 720;', 1],
      ['an expression', 'export const width = 700 + 20;', 1],
      ['a string', "export const width = '720';", 1],
      ['negative', 'export const width = -720;', 1],
      ['too small', 'export const width = 239;', 1],
      ['too large', 'export const width = 1601;', 1],
      ['fractional', 'export const width = 720.5;', 1],
      ['exported by name only', 'const width = 720;\nexport { width };', 1],
    ])('is refused when %s', (_name, decl, line) => {
      const v = validate(w(decl));
      expect(v.ok).toBe(false);
      const issue = v.issues.find((i) => i.code === 'width');
      expect(issue?.line).toBe(line);
    });

    it('points at the declaration, not the top of the file', () => {
      const s = `// a diagram\n\nexport const width = 'wide';\nexport default () => null;\n`;
      expectIssue(s, 'width', 'export const width');
    });
  });

  describe('code that reaches out', () => {
    it.each<[string, string, IssueCode, string]>([
      ['globalThis', 'const g = globalThis;', 'global', 'globalThis'],
      ['window[fetch]', "window['fetch']('/x');", 'global', 'window'],
      ['fetch', "fetch('/x');", 'network', 'fetch'],
      ['new WebSocket', "new WebSocket('ws://x');", 'network', 'WebSocket'],
      ['XMLHttpRequest', 'const x = new XMLHttpRequest();', 'network', 'XMLHttpRequest'],
      ['new Image', 'const i = new Image();', 'network', 'Image'],
      ['indirect eval', "(0, eval)('1');", 'eval', 'eval'],
      ['eval', "eval('1');", 'eval', 'eval'],
      ['Function', "Function('return this')();", 'eval', 'Function'],
      ['new Function', "new Function('x');", 'eval', 'Function'],
      ['Function.prototype', 'const p = Function.prototype;', 'eval', 'Function.prototype'],
      ['constructor climbing', "[].constructor.constructor('return this')();", 'eval', '[]'],
      ['optional constructor', 'const c = [].constructor?.constructor;', 'eval', '?.'],
      ['computed constructor', "const c = []['constructor'];", 'eval', "['constructor']"],
      ['template constructor', 'const c = [][`constructor`];', 'eval', '`constructor`'],
      ['concatenated constructor', "const c = Box['constr' + 'uctor'];", 'eval', "'constr'"],
      ['destructured constructor', 'const { constructor: F } = Box;', 'eval', 'constructor: F'],
      ['shorthand constructor', 'const { constructor } = Box;', 'eval', '{ constructor }'],
      ['Reflect.get constructor', "Reflect.get(Box, 'constructor');", 'eval', 'Reflect'],
      ['__proto__', 'const p = rows.__proto__;', 'eval', '__proto__'],
      ['arguments.callee', 'function f() { return arguments.callee; }', 'eval', 'callee'],
      ['async constructor', 'const A = (async () => {}).constructor;', 'eval', 'async'],
      ['dynamic import', "import('./x.js');", 'network', "import('./x.js')"],
      ['import.meta', 'const u = import.meta.url;', 'global', 'import.meta'],
      ['process', 'const e = process.env;', 'global', 'process'],
      ['require', "require('fs');", 'global', 'require'],
      ['setTimeout', 'setTimeout(() => 1, 10);', 'global', 'setTimeout'],
      ['document', 'document.title;', 'global', 'document'],
      ['localStorage', "localStorage.getItem('x');", 'global', 'localStorage'],
    ])('refuses %s', (_name, body, code, needle) => {
      const s = mod({ body });
      expectIssue(s, code, needle);
    });

    it.each<[string, string, string]>([
      [
        'url( built by concatenation',
        "const f = 'url(' + 'http://x.example/a)';",
        'http://x.example',
      ],
      ['an http URL', "const u = 'https://x.example/a.png';", 'https://'],
      ['a protocol-relative URL', "const u = '//x.example/a.png';", '//x.example'],
      ['a data: URL', "const u = 'data:image/png;base64,AAAA';", 'data:image'],
      ['a javascript: URL', "const u = 'javascript:alert(1)';", 'javascript:'],
      ['a javascript: URL in mixed case', "const u = 'JaVaScRiPt:alert(1)';", 'JaVaScRiPt'],
      ['a blob: URL', "const u = 'blob:abc';", 'blob:'],
      ['a CSS @import', 'const u = \'@import "x.css"\';', '@import'],
      ['url() in a style', "const s = { filter: 'url(other.svg#f)' };", 'filter'],
      ['a template with a URL', 'const u = `https://x.example/${1}`;', 'https://'],
      ['url( with mismatched quotes', 'const s = { filter: `url("x.svg#a\')` };', 'filter'],
      ['url( left open', "const s = { filter: 'url(x.svg#a' };", 'filter'],
    ])('refuses %s', (_name, body, needle) => {
      expectIssue(mod({ body }), 'network', needle);
    });

    it('allows locals that share a name with a browser global', () => {
      // Layout code names things top, parent, self, history and location all the time.
      expectOk(
        mod({
          body: [
            'const top = 10; const parent = { x: 1 }; let self = 2;',
            'const history = [1, 2]; const location = top + self;',
            'const f = ({ top, location }) => top + location;',
            'function g(frames) { var opener = frames; return opener; }',
            'for (const Image of history) { void Image; }',
            'try { void parent; } catch (navigator) { void navigator; }',
          ].join('\n  '),
          jsx: '<Box id="b" x={top} y={location} w={f(parent)} h={g(1)} label="B" />',
        }),
      );
    });

    it('still refuses the global when a local of that name lives in another scope', () => {
      const s = mod({
        top: 'function helper() { const fetch = () => 1; return fetch(); }',
        body: "fetch('/x');",
      });
      expectIssue(s, 'network', "fetch('/x')");
      const inner = mod({ body: '{ const top = 1; void top; }\n  void top.location;' });
      expectIssue(inner, 'global', 'void top.location');
    });

    it('allows ordinary property names that match a global', () => {
      expectOk(mod({ body: 'const o = { window: 1, fetch: 2 }; void o.window; void o.fetch;' }));
    });
  });

  describe('elements and attributes', () => {
    it.each<[string, string, IssueCode]>([
      ['<image href>', '<image href="a.png" />', 'element'],
      ['<a>', '<a href="#x"><rect /></a>', 'element'],
      ['<foreignObject>', '<foreignObject width="10" height="10" />', 'element'],
      ['<style>', "<style>{'rect { fill: red }'}</style>", 'element'],
      ['<script>', "<script>{'alert(1)'}</script>", 'element'],
      ['<feImage>', '<feImage href="#x" />', 'element'],
      ['<animate>', '<animate attributeName="x" to="1" />', 'element'],
      ['<set>', '<set attributeName="fill" to="x" />', 'element'],
      [
        'dangerouslySetInnerHTML',
        "<g dangerouslySetInnerHTML={{ __html: '<image/>' }} />",
        'element',
      ],
      ['onClick', '<rect onClick={() => 1} />', 'handler'],
      ['onload', '<rect onload="x()" />', 'handler'],
      ['xlinkHref to http', '<use xlinkHref="http://x.example/s.svg#a" />', 'network'],
      ['xlink:href to http', '<use xlink:href="http://x.example/s.svg#a" />', 'network'],
      ['a computed href', "<use href={'ht' + 'tp://x.example'} />", 'network'],
      ['an href in a spread', "<use {...{ href: 'https://x.example/a' }} />", 'network'],
      ['<window.Thing>', '<window.Thing />', 'element'],
    ])('refuses %s', (_name, jsx, code) => {
      const s = mod({ jsx });
      expectIssue(s, code, jsx.slice(0, 12));
    });

    it('allows href and xlinkHref to an id in the diagram', () => {
      expectOk(
        mod({
          jsx: '<defs><path id="p" d="M0 0" /></defs><use href="#p" /><use xlinkHref="#p" />',
        }),
      );
    });
  });

  describe('colours', () => {
    it.each<[string, string]>([
      ['fill="#fff"', '<rect fill="#fff" />'],
      ['fill="#ffffff80"', '<rect fill="#ffffff80" />'],
      ['fill="red"', '<rect fill="red" />'],
      ['fill={"#fff"}', '<rect fill={"#fff"} />'],
      ['fill={`red`}', '<rect fill={`red`} />'],
      ["style fill: 'rgb(0,0,0)'", "<rect style={{ fill: 'rgb(0,0,0)' }} />"],
      ["stroke={'hsl(…)'}", "<rect stroke={'hsl(210, 50%, 40%)'} />"],
      ['stopColor="blue"', '<stop stopColor="blue" />'],
      ['floodColor="rgb(…)"', '<feFlood floodColor="rgb(1, 2, 3)" />'],
      ['color="red"', '<g color="red" />'],
      ['an unknown --dc-diagram- token', '<rect fill="var(--dc-diagram-nope)" />'],
      ['another variable', '<rect fill="var(--brand-blue)" />'],
      ['a token with a raw fallback', '<rect fill="var(--dc-diagram-ink, red)" />'],
      ['a conditional hex', "<rect fill={rows.length ? '#000' : 'none'} />"],
      ['oklch()', "<rect style={{ stroke: 'oklch(0.7 0.1 200)' }} />"],
    ])('refuses %s', (_name, jsx) => {
      expectIssue(mod({ jsx }), 'colour', jsx.slice(0, 10));
    });

    it('refuses a hard-coded colour in a constant', () => {
      expectIssue(mod({ body: "const c = '#1f1e1c';" }), 'colour', '#1f1e1c');
      expectIssue(mod({ body: 'const c = `rgba(0, 0, 0, 0.5)`;' }), 'colour', 'rgba');
      expectIssue(mod({ body: "const s = { 'fill': 'red' };" }), 'colour', "'fill'");
    });

    it('refuses an unknown token anywhere in a string', () => {
      expectIssue(mod({ body: "const c = 'var(--dc-diagram-brand)';" }), 'colour', 'brand');
    });

    it('allows tokens, none, currentColor and url(#id)', () => {
      const jsx = TOKEN_NAMES.map((t) => `<rect fill="var(--dc-diagram-${t})" />`).join('');
      expectOk(mod({ jsx }));
      expectOk(
        mod({
          jsx: [
            '<rect fill="none" stroke="currentColor" />',
            '<rect fill="transparent" stroke="inherit" />',
            '<rect fill="url(#g)" />',
            "<rect style={{ fill: 'var(--dc-diagram-accent)', stroke: 'none' }} />",
            '<stop stopColor="var( --dc-diagram-series-1 )" />',
          ].join(''),
        }),
      );
    });

    it('does not flag #123 or "rgb(" written as prose in a label', () => {
      expectOk(
        mod({
          top: "const items = [{ id: 'i1', label: 'Fix #123', note: 'rgb( is a colour function' }];",
          jsx: [
            '<Box id="a" x={1} y={1} w={90} h={40} label="Issue #123" note="rgb(0, 0, 0) in prose" />',
            '<Box id="b" x={1} y={1} w={90} h={40} label={`PR #456`} />',
            '<Box id="c" x={1} y={1} w={90} h={40} label={\'Colour #fff\'} />',
            '<Label id="t1" x={1} y={1}>Ticket #abc and rgb( stuff</Label>',
            '<Label id="t2" x={1} y={1}>{`See #def`}</Label>',
            '<Label id="t3" x={1} y={1}>{"hsl(…) explained"}</Label>',
          ].join('\n      '),
        }).replace('<Frame height={200}>', '<Frame height={200} title="Colour #fff and rgb(">'),
      );
    });

    it('does not mistake an id reference for a colour', () => {
      expectOk(mod({ jsx: '<defs><path id="add" d="M0 0" /></defs><use href="#add" />' }));
    });
  });

  describe('loops', () => {
    it.each([
      ['while (true)', 'while (true) {}'],
      ['do … while', 'do {} while (rows.length);'],
      ['for (;;)', 'for (;;) {}'],
      ['for (; true; )', 'for (let i = 0; true; i++) {}'],
      ['for (; 1; )', 'for (let i = 0; 1; i++) {}'],
    ])('refuses %s', (_name, body) => {
      expectIssue(mod({ body }), 'loop', body.slice(0, 6));
    });

    it('allows bounded loops and map', () => {
      expectOk(
        mod({
          body: 'for (let i = 0; i < 3; i++) {}\n  for (const r of rows) void r;\n  rows.map((r) => r);',
        }),
      );
    });
  });

  describe('labels', () => {
    it('needs an id on every label', () => {
      expectIssue(mod({ jsx: '<Box x={1} y={1} w={1} h={1} label="Hi" />' }), 'label-id', '<Box x');
      expectIssue(mod({ jsx: '<Label x={1} y={1}>Hi</Label>' }), 'label-id', '<Label x');
      expectIssue(mod({ jsx: '<text x="1" y="1">Hi</text>' }), 'element', '<text x');
      expectIssue(mod({ jsx: '<Arrow points={[]} label="Hi" />' }), 'label-id', '<Arrow');
    });

    it('needs an id on object data with a label', () => {
      const s = mod({
        top: "const steps = [\n  { id: 's1', label: 'One' },\n  { label: 'Two' },\n];",
      });
      expectIssue(s, 'label-id', "{ label: 'Two' }");
    });

    it('refuses badly formed ids', () => {
      for (const id of ['1a', 'a b', '-a', '', 'a/b', 'é']) {
        const s = mod({ jsx: `<Box id="${id}" x={1} y={1} w={1} h={1} label="Hi" />` });
        expectIssue(s, 'label-id', '<Box id=');
      }
      expectOk(mod({ jsx: '<Box id="a.b-c_D9" x={1} y={1} w={1} h={1} label="Hi" />' }));
    });

    it('refuses duplicate ids and points at the second one', () => {
      const s = mod({
        jsx: '<Box id="a" x={1} y={1} w={1} h={1} label="One" />\n      <Box id="a" x={2} y={1} w={1} h={1} label="Two" />',
      });
      expectIssue(s, 'duplicate-id', 'label="Two"');
      expect(validate(s).issues.filter((i) => i.code === 'duplicate-id')).toHaveLength(1);
    });

    it('refuses duplicate ids across JSX and object data', () => {
      const s = mod({
        top: "const rows2 = [{ id: 'a', label: 'From data' }];",
        jsx: '<Box id="a" x={1} y={1} w={1} h={1} label="From JSX" />',
      });
      expectIssue(s, 'duplicate-id', 'From JSX');
    });

    it('refuses a label whose id collides with another label’s note', () => {
      const s = mod({
        jsx: '<Box id="a" x={1} y={1} w={1} h={1} label="x" note="y" />\n      <Box id="a.note" x={1} y={1} w={1} h={1} label="z" />',
      });
      expectIssue(s, 'duplicate-id', 'id="a.note"');
    });

    it('allows computed ids, which are checked after render', () => {
      expectOk(
        mod({
          jsx: '{rows.map((r) => <Box key={r.id} id={r.id} x={1} y={1} w={1} h={1} label={r.label} />)}',
        }),
      );
    });

    it('lists only labels with fixed ids and words', () => {
      const v = validate(
        mod({
          jsx: '<Box id="a" x={1} y={1} w={1} h={1} label="A" />\n      <Box id="b" x={1} y={1} w={1} h={1} label={rows[0].label} />',
        }),
      );
      expect(v.labels).toEqual([{ id: 'a', text: 'A', line: 8 }]);
    });
  });

  describe('input', () => {
    it('reports a syntax error with its line and column', () => {
      const s = 'export const width = 720;\nexport default function D() {\n  return <g>;\n}\n';
      const v = validate(s);
      expect(v.ok).toBe(false);
      expect(v.issues[0]!.code).toBe('parse');
      expect(v.issues[0]!.line).toBe(4);
      expect(v.issues[0]!.message).not.toMatch(/\(\d+:\d+\)$/);
    });

    it('refuses sloppy-mode syntax such as with', () => {
      expect(codes(mod({ body: 'with ({}) {}' }))).toEqual(['parse']);
    });

    it('refuses a module over the size limit', () => {
      const v = validate(`${mod()}\n// ${'x'.repeat(256 * 1024)}`);
      expect(v.issues.map((i) => i.code)).toEqual(['size']);
    });

    it('does not overflow on a deeply nested expression', () => {
      const deep = `const n = ${Array.from({ length: 20000 }, () => '1').join(' + ')};`;
      expect(() => validate(mod({ body: deep }))).not.toThrow();
    });

    it('sorts issues by line', () => {
      const s = mod({ body: "fetch('/a');\n  eval('1');", jsx: '<rect fill="red" />' });
      const lines = validate(s).issues.map((i) => i.line);
      expect(lines).toEqual([...lines].sort((a, b) => a - b));
    });
  });
});

describe('pipeline', () => {
  it('builds the fixture', () => {
    const r = build(fixture);
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.stage).toBe('done');
    expect(r.width).toBe(720);
    expect(r.height).toBe(180);
    expect(r.svg.startsWith('<svg')).toBe(true);
    expect(r.svg).toContain('width="720"');
    expect(r.svg).toContain('viewBox="0 0 720 180"');
    expect(r.labels.map((l) => l.id)).toEqual(
      expect.arrayContaining(['studio', 'tools', 'tools.note', 'ydoc', 'file', 'edits', 'writes']),
    );
    expect(r.labels.find((l) => l.id === 'tools.note')?.text).toBe("Claude's edits");
    expect(r.anchors).toEqual(expect.arrayContaining(['studio', 'tools', 'ydoc', 'file', 'edits']));
    expect(checkSvg(r.svg, 720)).toEqual([]);
  });

  it('stops at validate with the static issues', () => {
    const r = build(mod({ jsx: '<rect fill="red" />' }));
    expect(r.ok).toBe(false);
    expect(r.stage).toBe('validate');
    expect(r.svg).toBe('');
    expect(r.issues.map((i) => i.code)).toEqual(['colour']);
  });

  it('catches a colour computed at run time', () => {
    const s = mod({ body: "const c = ['#', 'fff'].join('');", jsx: '<rect fill={c} />' });
    expect(validate(s).ok).toBe(true);
    const r = build(s);
    expect(r.ok).toBe(false);
    expect(r.stage).toBe('render');
    expect(r.issues).toContainEqual(
      expect.objectContaining({ code: 'colour', message: expect.stringContaining('#fff') }),
    );
  });

  it('catches a named colour and a URL computed at run time', () => {
    const s = mod({
      body: "const c = ['re', 'd'].join(''); const u = ['ur', 'l(x.svg#a)'].join('');",
      jsx: '<rect fill={c} /><rect style={{ filter: u }} />',
    });
    expect(validate(s).ok).toBe(true);
    const codes = build(s).issues.map((i) => i.code);
    expect(codes).toContain('colour');
    expect(codes).toContain('network');
  });

  it('catches label ids that are computed to the same value', () => {
    const s = mod({
      jsx: "{['a', 'a'].map((k, i) => <Label key={i} id={k} x={1} y={20 * i}>Hi</Label>)}",
    });
    expect(validate(s).ok).toBe(true);
    const r = build(s);
    expect(r.stage).toBe('render');
    expect(r.issues).toContainEqual(expect.objectContaining({ code: 'duplicate-id' }));
  });

  it('reports a module that throws at its top level as stage run', () => {
    const r = build(mod({ top: "throw new Error('The rows are missing.');" }));
    expect(r.stage).toBe('run');
    expect(r.issues).toEqual([{ code: 'run', message: 'The rows are missing.' }]);
  });

  it('reports a component that throws as stage render with a readable message', () => {
    const r = build(mod({ body: "if (rows.length === 0) throw new Error('No rows to draw.');" }));
    expect(r.ok).toBe(false);
    expect(r.stage).toBe('render');
    expect(r.issues[0]).toEqual({
      code: 'render',
      message: 'The diagram failed to draw: No rows to draw.',
    });
  });

  it('reports a component that is not a function export as stage run', () => {
    const r = build('export const width = 720;\nconst D = 5;\nexport default D;\n');
    expect(r.stage).toBe('run');
    expect(r.issues[0]!.message).toMatch(/default export/);
  });

  it('reports a module that draws no svg root', () => {
    const r = build('export const width = 720;\nexport default () => <g />;\n');
    expect(r.stage).toBe('render');
    expect(r.issues.map((i) => i.code)).toContain('root');
  });

  it('reports a module that draws two roots', () => {
    const s = mod().replace('<Frame height={200}>', '<>\n<Frame height={200}>');
    const two = s.replace('    </Frame>', '    </Frame>\n<Frame height={10} />\n</>');
    expect(validate(two).ok).toBe(true);
    const r = build(two);
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => i.code)).toContain('root');
  });

  it('reports a width mismatch', () => {
    const r = build(fixture, { width: 800 });
    expect(r.ok).toBe(false);
    expect(r.issues[0]).toEqual(
      expect.objectContaining({ code: 'width', message: expect.stringContaining('720px') }),
    );
    const svgWidth = renderToSvg(instantiate(compile(fixture).code, vmRunner), { width: 640 });
    expect(svgWidth.issues.map((i) => i.code)).toContain('width');
  });

  it('reports a module that draws at a width of its own', () => {
    const s =
      'export const width = 720;\nexport default () => <svg width="700" height="10" viewBox="0 0 700 10" />;\n';
    const r = build(s);
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => i.code)).toEqual(['width', 'width']);
  });

  it('prefixes ids and their url(#…) and href references', () => {
    const s = mod({
      jsx: [
        '<defs><linearGradient id="g" /><path id="p" d="M0 0" /><marker id="m" /></defs>',
        '<rect fill="url(#g)" />',
        '<rect fill="url(\'#g\')" />',
        '<path markerEnd="url(#m)" d="M0 0" />',
        '<use href="#p" />',
        '<use xlinkHref="#p" />',
        '<Box id="box" x={1} y={1} w={90} h={40} label="Box" />',
      ].join(''),
    });
    const r = build(s, { idPrefix: 'd1-' });
    expect(r.issues).toEqual([]);
    expect(r.svg).toContain('id="d1-g"');
    expect(r.svg).toContain('id="d1-p"');
    expect(r.svg).toContain('fill="url(#d1-g)"');
    expect(r.svg).toContain('fill="url(&#x27;#d1-g&#x27;)"');
    expect(r.svg).toContain('marker-end="url(#d1-m)"');
    expect(r.svg).toContain('href="#d1-p"');
    expect(r.svg).toContain('xlink:href="#d1-p"');
    expect(r.svg).not.toMatch(/url\((?:&#x27;)?#(?!d1-)/);
    // Labels and anchors keep the module's ids: that is how edits are written back.
    expect(r.svg).toContain('data-label="box"');
    expect(r.svg).toContain('data-anchor="box"');
    expect(r.labels.map((l) => l.id)).toContain('box');
  });

  it("resolves every token with tokens: 'dark'", () => {
    const r = build(fixture, { tokens: 'dark' });
    expect(r.ok).toBe(true);
    expect(r.svg).not.toContain('var(');
    expect(r.svg).toContain(DEFAULT_TOKENS.dark.ink);
    expect(r.svg).not.toContain(DEFAULT_TOKENS.light.ink);
    const light = build(fixture, { tokens: 'light' });
    expect(light.svg).not.toContain('var(');
    expect(light.svg).toContain(DEFAULT_TOKENS.light.ink);
  });

  it('leaves tokens as CSS variables by default', () => {
    expect(build(fixture).svg).toContain('var(--dc-diagram-');
  });

  it('passes rows to the component', () => {
    const s = mod({
      jsx: '{rows.map((r, i) => <Box key={r.id} id={r.id} x={1} y={50 * i} w={90} h={40} label={String(r.name)} />)}',
    });
    const r = build(s, {
      rows: [
        { id: 'r1', name: 'First' },
        { id: 'r2', name: 'Second' },
      ],
    });
    expect(r.issues).toEqual([]);
    expect(r.labels).toEqual([
      { id: 'r1', text: 'First' },
      { id: 'r2', text: 'Second' },
    ]);
  });

  describe('checkSvg', () => {
    const svg = (inner: string, attrs = 'width="720" height="10" viewBox="0 0 720 10"') =>
      `<svg ${attrs}>${inner}</svg>`;
    const codesOf = (inner: string) => checkSvg(svg(inner), 720).map((i) => i.code);

    it('accepts tokens, url(#id) in any quotes, and internal hrefs', () => {
      expect(
        codesOf(
          '<rect fill="var(--dc-diagram-ink)" stroke="none"/><rect fill="url(&#x27;#g&#x27;)"/>' +
            '<rect fill="url(&quot;#g&quot;)" style="fill:url(#g);stroke:currentColor"/><use href="#g"/>',
        ),
      ).toEqual([]);
    });

    it.each([
      ['a hex fill', '<rect fill="#fff"/>', 'colour'],
      ['a named colour in a style', '<rect style="fill:RED"/>', 'colour'],
      ['stop-color', '<stop stop-color="#000"/>', 'colour'],
      ['an outside href', '<use href="javascript:x"/>', 'network'],
      ['an outside xlink:href', '<use xlink:href="x.svg#a"/>', 'network'],
      ['an outside url()', '<rect filter="url(x.svg#f)"/>', 'network'],
      ['a quoted outside url()', '<rect mask="url( &quot;x.svg#m&quot;)"/>', 'network'],
      ['a url() in a style', '<rect style="filter:url(x.svg#f)"/>', 'network'],
      ['a handler', '<rect onload="x()"/>', 'handler'],
      ['an element', '<image href="#a"/>', 'element'],
      [
        'a duplicate label',
        '<text data-label="a">x</text><text data-label="a">y</text>',
        'duplicate-id',
      ],
      ['a duplicate id', '<g id="a"/><g id="a"/>', 'duplicate-id'],
    ])('flags %s', (_name, inner, code) => {
      expect(codesOf(inner)).toContain(code);
    });

    it('checks the root', () => {
      expect(checkSvg('<g/>', 720).map((i) => i.code)).toEqual(['root']);
      expect(checkSvg(svg('', 'width="700" height="10" viewBox="0 0 720 10"'), 720)[0]!.code).toBe(
        'width',
      );
      expect(checkSvg(svg('', 'width="720" height="10" viewBox="0 0 700 10"'), 720)[0]!.code).toBe(
        'width',
      );
      expect(checkSvg(svg('', 'width="720" height="0" viewBox="0 0 720 0"'), 720).length).toBe(2);
      expect(checkSvg(`${svg('')}<rect/>`, 720).map((i) => i.code)).toContain('root');
      expect(checkSvg(`${svg('<svg width="10"></svg>')}`, 720)).toEqual([]);
    });
  });

  describe('vm runner', () => {
    // Compiled code run directly, as if a module had slipped past the static check.
    const run = (top: string) =>
      instantiate(
        compile(
          `import { Box } from '@doc-canvas/diagram/kit';\nexport const width = 720;\n${top}\nexport default () => null;\n`,
        ).code,
        vmRunner,
      );

    it.each([
      ["Function('return this')()", "export const g = Function('return this')();"],
      ['eval', "export const g = eval('1 + 1');"],
      ['indirect eval', "export const g = (0, eval)('1 + 1');"],
      [
        '[].constructor.constructor',
        "export const g = [].constructor.constructor('return this')();",
      ],
      ['a host function’s constructor', "export const g = Box.constructor('return process')();"],
      [
        'a host object’s constructor',
        "export const g = module.constructor.constructor('return process')();",
      ],
      ['an async constructor', "export const g = (async () => {}).constructor('return 1');"],
    ])('blocks %s at run time', (_name, top) => {
      expect(() => run(top)).toThrow(/Code generation from strings disallowed/);
    });

    it('has no host globals', () => {
      const code = compile(
        "export const width = 720;\nexport default () => null;\nexport const kinds = [typeof process, typeof fetch, typeof setTimeout, typeof Buffer].join(',');",
      ).code;
      const scope = { exports: {} as Record<string, unknown> };
      vmRunner(code, { require: () => ({}), exports: scope.exports, module: scope });
      expect(scope.exports.kinds).toBe('undefined,undefined,undefined,undefined');
    });

    it('blocks code generation when a component renders, even past the static check', () => {
      // The static check cannot see through join(); the runner has to stop it.
      const s = mod({
        body: "const k = ['constr', 'uctor'].join(''); const p = Box[k]('return process.version')();",
        jsx: '<Box id="b" x={1} y={1} w={90} h={40} label={String(p)} />',
      });
      expect(validate(s).ok).toBe(true);
      const r = build(s);
      expect(r.ok).toBe(false);
      expect(r.stage).toBe('render');
      expect(r.issues[0]!.message).toMatch(/Code generation from strings disallowed/);
      expect(r.svg).not.toContain(process.version);
    });

    it('blocks code generation in promise jobs the module queues', () => {
      const g = globalThis as { __dcLeak?: number };
      g.__dcLeak = 0;
      run(
        "Promise.resolve().then(() => Box.constructor('globalThis.__dcLeak = 1')()).catch(() => {});",
      );
      return new Promise<void>((done) =>
        setTimeout(() => {
          expect(g.__dcLeak).toBe(0);
          delete g.__dcLeak;
          done();
        }, 10),
      );
    });

    it('puts the host constructors back afterwards', () => {
      run('export const x = 1;');
      expect(Function.prototype.constructor).toBe(Function);
      expect(withoutCodeGeneration(() => 2)).toBe(2);
      expect(Function.prototype.constructor).toBe(Function);
      expect(() => withoutCodeGeneration(() => (() => 1).constructor('return 1'))).toThrow(
        EvalError,
      );
      expect(Function.prototype.constructor).toBe(Function);
      expect(new Function('return 3')()).toBe(3);
    });

    it('stops a top level that never finishes', () => {
      const t = Date.now();
      expect(() => run('let n = 0; for (let i = 0; i >= 0; i++) n++;')).toThrow(/timed out/);
      expect(Date.now() - t).toBeLessThan(5000);
    });

    it('only resolves react and the kit', () => {
      const code = compile(
        "import fs from 'node:fs';\nexport const width = 720;\nexport default () => fs;\n",
      ).code;
      expect(() => instantiate(code, vmRunner)).toThrow(/cannot import "node:fs"/);
      expect(() => instantiate(code, functionRunner)).toThrow(/cannot import "node:fs"/);
    });
  });
});
