import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { build, buildIsolated, checkSvg, renderMermaid, validate, vmRunner } from '../src/index.js';

const fixture = readFileSync(new URL('./fixtures/studio.jsx', import.meta.url), 'utf8');
const mod = (body: string, head = '') =>
  `import { Frame, Box } from '@doc-canvas/diagram/kit';\n${head}\nexport const width = 720;\nexport default function D() {\n${body}\n}\n`;

describe('isolated builds', () => {
  test('a module builds in a worker', async () => {
    const b = await buildIsolated(fixture);
    expect(b.issues).toEqual([]);
    expect(b.ok).toBe(true);
    expect(b.labels.map((l) => l.id)).toContain('tools');
  }, 20_000);

  test('a component that never finishes is stopped at the time limit', async () => {
    const hang = mod('for (let i = 0; i < 1e12; i++) {}\nreturn <Frame height={40} />;');
    expect(validate(hang).ok).toBe(true);
    const b = await buildIsolated(hang, {}, { timeoutMs: 1500 });
    expect(b.ok).toBe(false);
    expect(b.issues[0]).toMatchObject({ code: 'timeout' });
  }, 20_000);

  test('a getter planted on a shared prototype dies with the worker', async () => {
    const plant = mod(
      `const k = ['constr', 'uctor'].join('');
Object.defineProperty(Object.getPrototypeOf(Object.getPrototypeOf(Box)), 'dcProbe', {
  configurable: true,
  get() { return Reflect.get(Box, k)('return typeof process')(); },
});
return <Frame height={40} />;`,
    );
    await buildIsolated(plant);
    expect(({} as Record<string, unknown>).dcProbe).toBeUndefined();
  }, 20_000);
});

describe('raw markup', () => {
  const inject = `const k = ['dangerously', 'SetInnerHTML'].join('');
const p = { [k]: { __html: ['<im', 'age href=ht', 'tp:', '/', '/x.example/p.png onload=alert(1) />'].join('') } };
return <Frame height={40}><g {...p} /></Frame>;`;

  test('a computed dangerouslySetInnerHTML is refused when the element is created', () => {
    const b = build(mod(inject));
    expect(b.ok).toBe(false);
    expect(JSON.stringify(b.issues)).toMatch(/dangerouslySetInnerHTML/);
  });

  test('a literal dangerouslySetInnerHTML key in an object is refused statically', () => {
    const v = validate(
      mod(
        `const p = { dangerouslySetInnerHTML: { __html: '' } };\nreturn <Frame height={40}><g {...p} /></Frame>;`,
      ),
    );
    expect(v.issues.map((i) => i.code)).toContain('element');
  });

  test('checkSvg refuses markup React did not write', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="40" viewBox="0 0 720 40"><g><image href=http://x.example/p.png /></g></svg>';
    expect(checkSvg(svg, 720).map((i) => i.code)).toContain('element');
  });
});

describe('review fixes', () => {
  test('a colour set through style at run time is caught', () => {
    const b = build(
      mod(
        `const c = ['#', 'ff0000'].join('');\nreturn <Frame height={40}><g style={{ backgroundColor: c }} /></Frame>;`,
      ),
    );
    expect(b.issues.map((i) => i.code)).toContain('colour');
  });

  test('a label may mention a link', () => {
    const v = validate(
      mod(
        'return <Frame height={60}><Box id="a" x={0} y={0} w={300} h={40} label="See https://x.example" /></Frame>;',
      ),
    );
    expect(v.issues).toEqual([]);
    const m = renderMermaid('flowchart TD\n A[See https://x.example] --> B', vmRunner);
    expect(m.ok).toBe(true);
  });

  test('an out-of-range Mermaid entity is kept as text instead of throwing', () => {
    const m = renderMermaid('flowchart TD\n A["x #99999999; y"] --> B', vmRunner);
    expect(m.ok).toBe(true);
    expect(m.source).toContain('#99999999;');
  });

  test('a link to load a resource is still refused outside prose', () => {
    const v = validate(
      mod('return <Frame height={40}><rect fill="url(http://x.example/a.svg#p)" /></Frame>;'),
    );
    expect(v.ok).toBe(false);
  });
});

describe('second review round', () => {
  test('a thrown object with a getter is reported without running the getter', async () => {
    const src = mod(`let ran = false;
throw { get message() { ran = true; return 'boom'; } };`);
    const b = build(src);
    expect(b.ok).toBe(false);
    expect(b.issues[0]!.message).toMatch(/not an error/);
    const iso = await buildIsolated(src);
    expect(iso.ok).toBe(false);
    expect(iso.issues[0]!.message).toMatch(/not an error/);
  }, 20_000);

  test('only plain data globals are allowed', () => {
    for (const g of [
      'FontFace',
      'open',
      'Reflect',
      'Proxy',
      'BroadcastChannel',
      'CSS',
      'Notification',
    ]) {
      const v = validate(mod(`const x = ${g};\nreturn <Frame height={40} />;`));
      expect(v.ok, g).toBe(false);
    }
    const ok = validate(
      mod('const x = Math.max(1, Number("2"), JSON.parse("3"));\nreturn <Frame height={40} />;'),
    );
    expect(ok.issues).toEqual([]);
  });

  test('a local that shadows a global name is fine', () => {
    const v = validate(mod('const open = 1;\nreturn <Frame height={40 + open} />;'));
    expect(v.issues).toEqual([]);
  });

  test('raw <text> is refused in favour of <Label>', () => {
    const v = validate(
      mod('return <Frame height={40}><text id="t" x="1" y="1">Hi</text></Frame>;'),
    );
    expect(v.issues.map((i) => i.code)).toContain('element');
  });

  test('a url() in a braced non-prose attribute is refused statically', () => {
    const v = validate(
      mod('return <Frame height={40}><rect filter={"url(https://x.example/f)"} /></Frame>;'),
    );
    expect(v.issues.map((i) => i.code)).toContain('network');
  });
});

describe('third review round', () => {
  test('async functions, await and generators are refused', () => {
    for (const body of [
      '(async () => {})();',
      'function* g() { yield 1; }',
      'const f = async function () { await 0; };',
    ]) {
      expect(
        validate(mod(`${body}\nreturn <Frame height={40} />;`)).issues.map((i) => i.code),
        body,
      ).toContain('loop');
    }
  });

  test('a JSX name must be declared or imported', () => {
    const v = validate(mod('return <Frame height={40}><Reflect.ownKeys /><Proxy /></Frame>;'));
    expect(v.issues.filter((i) => i.code === 'global')).toHaveLength(2);
    const local = validate(
      mod('return <Frame height={40}><Part /></Frame>;', 'function Part() { return <g />; }'),
    );
    expect(local.issues).toEqual([]);
  });

  test('props cannot be changed after the element is checked', () => {
    const b = build(
      mod(
        `const el = <rect x={1} />;\nconst k = ['dangerously', 'SetInnerHTML'].join('');\nel.props[k] = { __html: '' };\nreturn <Frame height={40}>{el}</Frame>;`,
      ),
    );
    expect(b.ok).toBe(false);
  });

  test('a namespaced href or an extra xmlns is refused', () => {
    const b = build(
      mod(
        `const p = { [['xmlns', 'xl'].join(':')]: 'x', [['xl', 'href'].join(':')]: 'y' };\nreturn <Frame height={40}><use {...p} /></Frame>;`,
      ),
    );
    expect(b.ok).toBe(false);
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="40" viewBox="0 0 720 40"><use xmlns:xl="http://www.w3.org/1999/xlink" xl:href="https://x.example/a.svg#a"></use></svg>';
    const codes = checkSvg(svg, 720).map((i) => i.code);
    expect(codes).toContain('network');
    expect(codes).toContain('element');
  });

  test('repeated CSV headers never collide', async () => {
    const { readCsv } = await import('../src/index.js');
    expect(readCsv('a,a,a 2\n1,2,3').columns).toEqual(['a', 'a 3', 'a 2']);
  });

  test('an invisible Mermaid link keeps its node but draws no arrow', async () => {
    const { mermaidToModule } = await import('../src/index.js');
    const m = mermaidToModule('graph TD\nA ==> B\nA ~~~ E');
    expect(m.source).toMatch(/id="E"/);
    expect((m.source.match(/<Arrow/g) ?? []).length).toBe(1);
  });

  test('a box with only a note centres the note', () => {
    const b = build(
      mod(
        'return <Frame height={60}><Box id="a" x={0} y={0} w={120} h={40} note="Yjs" /></Frame>;',
      ),
    );
    expect(b.ok).toBe(true);
    const y = Number(/data-label="a.note"[^>]*\sy="([\d.]+)"/.exec(b.svg)?.[1]);
    expect(y).toBeGreaterThan(20);
    expect(y).toBeLessThan(30);
  });
});

describe('fourth review round', () => {
  test('a worker cannot vouch for its own output', async () => {
    const src = mod(`return <Frame height={40}><g /></Frame>;`);
    const fake = new URL(
      'data:text/javascript,' +
        encodeURIComponent(
          `import { parentPort } from 'node:worker_threads';
parentPort.postMessage({ ok: true, svg: '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="40" viewBox="0 0 720 40"><foreignObject></foreignObject></svg>', issues: [], stage: 'done' });`,
        ),
    );
    const b = await buildIsolated(src, {}, { workerUrl: fake });
    expect(b.ok).toBe(false);
    expect(b.issues.map((i) => i.code)).toContain('element');
  }, 20_000);

  test('globals reached through parameter defaults or a switch are refused', () => {
    for (const body of [
      'function g(a = globalThis) { let globalThis; return a; }',
      'let g; switch (g = globalThis) { case 0: { break; } default: let globalThis; }',
    ]) {
      const v = validate(mod(`${body}\nreturn <Frame height={40} />;`));
      expect(
        v.issues.map((i) => i.code),
        body,
      ).toContain('global');
    }
  });

  test('a JSX name declared only inside a function is not enough', () => {
    const v = validate(
      mod(
        'function f(Reflect) { return Reflect; }\nreturn <Frame height={40}><Reflect.get /></Frame>;',
      ),
    );
    expect(v.issues.map((i) => i.code)).toContain('global');
  });

  test('the frame width is the one the source declares', () => {
    const src = `import { Frame } from '@doc-canvas/diagram/kit';\nexport const width = 720;\nexport default function D() { return <Frame height={40} />; }\n`;
    expect(
      validate(
        src.replace('export default', 'arguments[1].width = 5000;\nexport default'),
      ).issues.map((i) => i.code),
    ).toContain('global');
    expect(build(src).width).toBe(720);
  });

  test('a note-only box has an editable note', async () => {
    const { listLabels, setLabel } = await import('../src/index.js');
    const src = mod(
      'return <Frame height={60}><Box id="a" x={0} y={0} w={120} h={40} note="hi" /></Frame>;',
    );
    expect(listLabels(src)).toEqual([{ id: 'a.note', text: 'hi', line: 5 }]);
    expect(build(setLabel(src, 'a.note', 'there')).labels).toEqual([
      { id: 'a.note', text: 'there' },
    ]);
  });
});

describe('fifth review round', () => {
  test('a CSS escape cannot spell url(', () => {
    const src = mod(
      `const f = ['u', String.fromCharCode(92), '72l(//x.example/f.svg#a)'].join('');\nreturn <Frame height={40}><rect style={{ filter: f }} /></Frame>;`,
    );
    expect(build(src).issues.map((i) => i.code)).toContain('network');
    expect(
      validate(mod("return <Frame height={40}><rect style={{ filter: 'u\\\\72l(x)' }} /></Frame>;"))
        .ok,
    ).toBe(false);
  });

  test('xlinkHref renders as XML with its namespace', () => {
    const b = build(
      mod(
        'return <Frame height={40}><defs><path id="p" d="M0 0 L10 10" /></defs><use xlinkHref="#p" /></Frame>;',
      ),
    );
    expect(b.issues).toEqual([]);
    expect(b.svg).toMatch(/<svg[^>]* xmlns:xlink="[^"]+"[^]*<use xlink:href="#p"/);
  });

  test('words that mention url( in titles and chart data are fine', async () => {
    const { chartFromBlock } = await import('../src/index.js');
    expect(chartFromBlock({ kind: 'bar', data: 'page,views\nurl(home),10\nabout,5\n' }).ok).toBe(
      true,
    );
    expect(build(mod('return <Frame height={40} title="See url(x)" />;')).ok).toBe(true);
  });

  test('an &amp; entity in Mermaid link text does not split the statement', async () => {
    const { parseMermaidFlowchart } = await import('../src/index.js');
    const c = parseMermaidFlowchart('flowchart LR\nA -- Tom &amp; Jerry --> B');
    expect(c.nodes.map((n) => n.id)).toEqual(['A', 'B']);
    expect(c.edges[0]!.label).toBe('Tom & Jerry');
  });

  test('edges and references follow renamed ids', async () => {
    const { layoutFlow, layoutRoadmap } = await import('../src/kit/index.js');
    const f = layoutFlow(
      [
        { id: '1', label: 'One' },
        { id: '2', label: 'Two' },
      ],
      [{ from: '1', to: '2' }],
    );
    expect(f.edges).toHaveLength(1);
    const r = layoutRoadmap(
      [{ id: 'lane 1', label: 'Lane' }],
      [
        { id: 'q1', label: 'Q1' },
        { id: 'q2', label: 'Q2' },
      ],
      [{ id: 'x', label: 'X', lane: 'lane 1', start: 'q1', end: 'q2' }],
    );
    expect(r.bars).toHaveLength(1);
  });

  test('timeline dates mix years and months, and tolerate blanks', async () => {
    const { layoutTimeline } = await import('../src/kit/index.js');
    const t = layoutTimeline(
      [
        { id: 'a', label: 'A', date: '2023' },
        { id: 'b', label: 'B', date: '2024-06' },
        { id: 'c', label: 'C', date: '2025' },
      ],
      { scale: 'time' },
    );
    expect(t.events.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    const xs = t.events.map((e) => e.x);
    expect(xs[0]! < xs[1]! && xs[1]! < xs[2]!).toBe(true);
    expect(() =>
      layoutTimeline(
        [
          { id: 'a', label: 'A', date: null as unknown as string },
          { id: 'b', label: 'B', date: '2024' },
        ],
        { scale: 'time' },
      ),
    ).not.toThrow();
  });
});

describe('sixth review round', () => {
  test('image-set and URLs built at run time are refused in styles', () => {
    const src = mod(
      `const u = [String.fromCharCode(104,116,116,112,115,58,47,47), 'x.example/p.png'].join('');\nreturn <Frame height={40}><rect style={{ maskImage: ["image-set('", u, "' 1x)"].join('') }} /></Frame>;`,
    );
    expect(build(src).issues.map((i) => i.code)).toContain('network');
  });

  test('many diagrams at once all draw', async () => {
    const src = mod('return <Frame height={40} />;');
    const all = await Promise.all(Array.from({ length: 12 }, () => buildIsolated(src)));
    expect(all.every((b) => b.ok)).toBe(true);
  }, 60_000);

  test('words in data that contain colour syntax are fine', () => {
    const v = validate(
      mod(
        `const rows = [{ team: 'Vision lab (Paris)', n: 4 }, { team: 'PR #128', n: 2 }];\nreturn <Frame height={40 + rows.length} />;`,
      ),
    );
    expect(v.issues).toEqual([]);
    expect(validate(mod("const c = '#fff';\nreturn <Frame height={40} />;")).ok).toBe(false);
  });

  test('two charts share one frame when each has an id', async () => {
    const src = `import { Frame, BarChart } from '@doc-canvas/diagram/kit';
export const width = 720;
const rows = [{ m: 'Jan', v: 3 }, { m: 'Feb', v: 5 }];
export default function D() {
  return (
    <Frame height={300}>
      <BarChart id="north" rows={rows} x="m" y="v" title="North" width={340} height={280} />
      <BarChart id="south" rows={rows} x="m" y="v" title="South" width={340} height={280} left={360} />
    </Frame>
  );
}
`;
    const b = build(src);
    expect(b.issues).toEqual([]);
    expect(b.labels.map((l) => l.id)).toContain('south.title');
  });

  test('stack traces cannot be redirected', () => {
    expect(
      validate(mod('Error.prepareStackTrace = () => 1;\nreturn <Frame height={40} />;')).ok,
    ).toBe(false);
    const b = build(
      mod(
        `const k = ['prepare', 'StackTrace'].join('');\nError[k] = () => 'x';\nreturn <Frame height={40} />;`,
      ),
    );
    expect(b.ok).toBe(false);
  });
});

describe('seventh review round', () => {
  test('ticks finish for huge values that sit close together', async () => {
    const { niceTicks } = await import('../src/kit/index.js');
    const t = niceTicks(1e17, 1e17 + 16);
    expect(t.ticks.length).toBeLessThanOrEqual(51);
  });

  test('suffixed ids never collide, within or across collections', async () => {
    const { layoutFlow, layoutRoadmap } = await import('../src/kit/index.js');
    const f = layoutFlow(
      [
        { id: 'a', label: 'A' },
        { id: 'a', label: 'A again' },
        { id: 'a-2', label: 'A two' },
      ],
      [],
    );
    expect(new Set(f.nodes.map((n) => n.id)).size).toBe(3);
    const r = layoutRoadmap(
      [{ id: 'q1', label: 'Lane' }],
      [
        { id: 'q1', label: 'Q1' },
        { id: 'q2', label: 'Q2' },
      ],
      [],
    );
    expect(r.lanes[0]!.id).not.toBe(r.periods[0]!.id);
  });

  test('a numeric period id is an id before it is an index', async () => {
    const { layoutRoadmap } = await import('../src/kit/index.js');
    const r = layoutRoadmap(
      [{ id: 'core', label: 'Core' }],
      [
        { id: 2024 as unknown as string, label: '2024' },
        { id: 2025 as unknown as string, label: '2025' },
      ],
      [{ id: 'x', label: 'X', lane: 'core', start: 2024 }],
    );
    expect(r.bars[0]!.x).toBeLessThan(r.periods[1]!.x);
  });

  test('too many asked-for columns still fit the frame', async () => {
    const { layoutArchitecture } = await import('../src/kit/index.js');
    const tiers = Array.from({ length: 10 }, (_v, i) => ({
      id: `t${i}`,
      label: `Tier ${i}`,
      items: [{ id: `i${i}`, label: 'Item' }],
    }));
    const l = layoutArchitecture(tiers, [], { width: 720, direction: 'columns' });
    for (const t of l.tiers) expect(t.x + t.w).toBeLessThanOrEqual(720.5);
    for (let i = 1; i < l.tiers.length; i++)
      expect(l.tiers[i]!.x).toBeGreaterThanOrEqual(l.tiers[i - 1]!.x + l.tiers[i - 1]!.w);
  });
});

describe('eighth review round', () => {
  const svgOf = (inner: string, root = '') =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="40" viewBox="0 0 720 40"${root}>${inner}</svg>`;

  test('the host stack-trace hook cannot be set while a module runs', async () => {
    const { withoutCodeGeneration } = await import('../src/index.js');
    const E = Error as unknown as Record<string, unknown>;
    const before = E.prepareStackTrace;
    withoutCodeGeneration(() => {
      expect(() => {
        'use strict';
        E.prepareStackTrace = () => 'planted';
      }).toThrow(TypeError);
      E.stackTraceLimit = 20; // React sets this one while rendering.
    });
    expect(E.prepareStackTrace).toBe(before);
    E.prepareStackTrace = before;
  });

  test('numeric character references in markup are refused', () => {
    const codes = checkSvg(svgOf('<rect fill="&#117;rl(#x)" width="1" height="1"/>'), 720).map(
      (i) => i.code,
    );
    expect(codes).toContain('network');
    expect(checkSvg(svgOf('<rect width="1" height="1"/>'), 720)).toEqual([]);
  });

  test('a style on the root svg is refused', () => {
    const codes = checkSvg(svgOf('', ' style="background:red"'), 720).map((i) => i.code);
    expect(codes).toContain('root');
  });

  test('Mermaid labels decode hex entities', async () => {
    const { decodeLabel } = await import('../src/mermaid.js');
    expect(decodeLabel('A&#x41;B')).toBe('AAB');
    expect(decodeLabel('#x41;')).toBe('A');
  });

  test('other font weights measure with the nearest metrics', async () => {
    const { measureText } = await import('../src/kit/index.js');
    type W = Parameters<typeof measureText>[2];
    expect(measureText('Hello', 13, 700 as W)).toBe(measureText('Hello', 13, 600));
    expect(measureText('Hello', 13, 300 as W)).toBe(measureText('Hello', 13, 400));
  });
});

describe('ninth review round', () => {
  const name = (s: string) =>
    `String.fromCharCode(${[...s].map((c) => c.charCodeAt(0)).join(', ')})`;
  const attack = (key: string, desc: string) =>
    mod(
      `let host = null;
try { measureText(null); } catch (e) {
  host = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Object.getPrototypeOf(e)), ${name('constructor')}).value;
}
try { Object.defineProperty(host, ${name(key)}, ${desc}); } catch (e) {}
return <Frame height={40} />;`,
      "import { measureText } from '@doc-canvas/diagram/kit';",
    );

  test('a module cannot leave its own stack-trace hook on the host', () => {
    const E = Error as unknown as Record<string, unknown>;
    const before = E.prepareStackTrace;
    const b = build(attack('prepareStackTrace', '{ value: () => "planted", configurable: false }'));
    expect(b.issues).toEqual([]);
    expect(E.prepareStackTrace).toBe(before);
    expect(new Error('x').stack).not.toBe('planted');
  });

  test('a module cannot turn the stack-trace limit into a getter', () => {
    build(attack('stackTraceLimit', '{ get() { return 1; }, configurable: false }'));
    const d = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')!;
    expect('value' in d).toBe(true);
  });

  test('constructor gates outlast a module that tries to redefine them', () => {
    const b = build(
      mod(
        `try { Object.defineProperty(Object.getPrototypeOf(Box), ${name('constructor')}, { value: 1, configurable: false }); } catch (e) {}
return <Frame height={40} />;`,
      ),
    );
    expect(b.issues).toEqual([]);
    expect((() => {}).constructor).toBe(Function);
    const f = function named() {};
    f.prototype.constructor = 1 as never;
    expect(f.prototype.constructor).toBe(1);
  });

  test("an id that looks like another item's note never collides with it", async () => {
    const { uniqueIds } = await import('../src/kit/layouts/common.js');
    const ids = uniqueIds([{ id: 'a', note: 'first' }, { id: 'a.note' }]).map((i) => i.id);
    expect(ids[1]).not.toBe('a.note');
    const later = uniqueIds([{ id: 'b.value' }, { id: 'b' }]).map((i) => i.id);
    expect(later[0]).not.toBe('b.value');
    const b = build(
      mod(
        `const stages = [{ id: 'a', label: 'A', value: 10, note: 'first' }, { id: ['a', 'note'].join('.'), label: 'B', value: 5 }];
return <Frame height={240}><Funnel stages={stages} x={16} y={16} width={330} /></Frame>;`,
        "import { Funnel } from '@doc-canvas/diagram/kit';",
      ),
    );
    expect(b.issues).toEqual([]);
  });
});

describe('tenth review round', () => {
  test('a numeric edge id still lays out', async () => {
    const { layoutFlow } = await import('../src/kit/index.js');
    const l = layoutFlow(
      [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
      [{ id: 7 as unknown as string, from: 'a', to: 'b' }],
    );
    expect(l.edges).toHaveLength(1);
  });

  test('assigning a constructor on a host function still works inside a run', async () => {
    const { withoutCodeGeneration } = await import('../src/index.js');
    const f = function named() {} as unknown as { constructor: unknown };
    withoutCodeGeneration(() => {
      f.constructor = 1;
    });
    expect(f.constructor).toBe(1);
    expect(() =>
      withoutCodeGeneration(() => {
        (Function.prototype as unknown as { constructor: unknown }).constructor = 1;
      }),
    ).toThrow(TypeError);
    expect((() => {}).constructor).toBe(Function);
  });

  test('a hook set on an Error subclass stays on the subclass', () => {
    class MyErr extends Error {}
    const before = (Error as unknown as Record<string, unknown>).prepareStackTrace;
    const fmt = () => 'mine';
    (MyErr as unknown as Record<string, unknown>).prepareStackTrace = fmt;
    expect((Error as unknown as Record<string, unknown>).prepareStackTrace).toBe(before);
    expect(Object.getOwnPropertyDescriptor(MyErr, 'prepareStackTrace')?.value).toBe(fmt);
  });

  test('a hook set through a proxy over Error reaches Error', () => {
    const E = Error as unknown as Record<string, unknown>;
    const before = E.prepareStackTrace;
    const fmt = () => 'proxied';
    (new Proxy(Error, {}) as unknown as Record<string, unknown>).prepareStackTrace = fmt;
    expect(E.prepareStackTrace).toBe(fmt);
    E.prepareStackTrace = before;
  });

  test('a hook set on a frozen subclass changes nothing', () => {
    const E = Error as unknown as Record<string, unknown>;
    const before = E.prepareStackTrace;
    class Frozen extends Error {}
    Object.freeze(Frozen);
    try {
      (Frozen as unknown as Record<string, unknown>).prepareStackTrace = () => 'frozen';
    } catch {
      // A strict-mode assignment may throw; either way Error keeps its hook.
    }
    expect(E.prepareStackTrace).toBe(before);
  });
});
