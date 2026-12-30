import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { build } from '../src/index.js';
import {
  formatPercent,
  formatValue,
  layoutArchitecture,
  layoutFlow,
  layoutFunnel,
  layoutPillars,
  layoutQuadrant,
  layoutRoadmap,
  layoutStrips,
  layoutTimeline,
  layoutTree,
  lineHeight,
  measureText,
  type Weight,
} from '../src/kit/index.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/layouts/', import.meta.url));

interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Read every <text> in rendered SVG and work out the box its lines take, with the same metrics the
 * kit uses. Follows `translate(…)`/`scale(…)` on groups. Also returns the outlined shapes (rects with
 * a stroke inside a named group) with the labels drawn inside them, to check text stays in its box.
 */
function textBoxes(svg: string): {
  texts: Box[];
  shapes: { anchor: string; rect: Box; texts: Box[] }[];
} {
  const texts: Box[] = [];
  const shapes: { anchor: string; rect: Box; texts: Box[] }[] = [];
  type Frame = { tx: number; ty: number; s: number; anchor?: string; shape?: number };
  const stack: Frame[] = [{ tx: 0, ty: 0, s: 1 }];
  const re = /<(\/?)([a-zA-Z]+)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>/g;
  const attr = (s: string, n: string) => new RegExp(`\\s${n}="([^"]*)"`).exec(s)?.[1];
  let m: RegExpExecArray | null;
  while ((m = re.exec(svg))) {
    const [, close, tag, attrs = '', self] = m;
    const top = stack[stack.length - 1]!;
    if (close) {
      if (tag === 'g' || tag === 'svg') stack.pop();
      continue;
    }
    if (tag === 'g' || tag === 'svg') {
      let { tx, ty, s } = top;
      const t = attr(attrs, 'transform') ?? '';
      const tr = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(t);
      if (tr) {
        tx += Number(tr[1]) * s;
        ty += Number(tr[2]) * s;
      }
      const sc = /scale\(([-\d.]+)\)/.exec(t);
      if (sc) s *= Number(sc[1]);
      const anchor = attr(attrs, 'data-anchor');
      if (!self)
        stack.push({
          tx,
          ty,
          s,
          ...(anchor ? { anchor } : {}),
          ...(top.shape !== undefined && !anchor ? { shape: top.shape } : {}),
        });
      continue;
    }
    if (tag === 'rect' && top.anchor && top.shape === undefined && attr(attrs, 'stroke')) {
      const x = Number(attr(attrs, 'x'));
      const y = Number(attr(attrs, 'y'));
      shapes.push({
        anchor: top.anchor,
        rect: {
          id: top.anchor,
          x: top.tx + x * top.s,
          y: top.ty + y * top.s,
          w: Number(attr(attrs, 'width')) * top.s,
          h: Number(attr(attrs, 'height')) * top.s,
        },
        texts: [],
      });
      top.shape = shapes.length - 1;
      continue;
    }
    if (tag === 'text') {
      const end = svg.indexOf('</text>', re.lastIndex);
      const body = svg.slice(re.lastIndex, end);
      re.lastIndex = end + 7;
      const spans = [...body.matchAll(/<tspan\b[^>]*>([\s\S]*?)<\/tspan>/g)].map((t) => t[1]!);
      const lines = (spans.length ? spans : [body]).map(unescape);
      const size = Number(attr(attrs, 'font-size') ?? 13);
      const weight = Number(attr(attrs, 'font-weight') ?? 400) as Weight;
      const anchor = attr(attrs, 'text-anchor') ?? 'start';
      const x = Number(attr(attrs, 'x'));
      const y = Number(attr(attrs, 'y'));
      const lh = lineHeight(size);
      const ascent = size * 0.94 + (lh - size * 1.21) / 2;
      const w = Math.max(...lines.map((l) => measureText(l, size, weight)));
      const left = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
      const box = {
        id: attr(attrs, 'data-label') ?? '',
        x: top.tx + left * top.s,
        y: top.ty + (y - ascent) * top.s,
        w: w * top.s,
        h: lines.length * lh * top.s,
      };
      texts.push(box);
      if (top.shape !== undefined) shapes[top.shape]!.texts.push(box);
    }
  }
  return { texts, shapes };
}

function unescape(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');
}

const hit = (a: Box, b: Box, tol = 0.5) =>
  a.x < b.x + b.w - tol && b.x < a.x + a.w - tol && a.y < b.y + b.h - tol && b.y < a.y + a.h - tol;

/** Build a module and check it renders cleanly: no issues, no text overlaps, all inside. */
function check(source: string) {
  const b = build(source);
  expect(b.issues).toEqual([]);
  expect(b.ok).toBe(true);
  const { texts, shapes } = textBoxes(b.svg);
  const overlaps: string[] = [];
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++)
      if (hit(texts[i]!, texts[j]!)) overlaps.push(`${texts[i]!.id} × ${texts[j]!.id}`);
  expect(overlaps).toEqual([]);
  const outside = texts
    .filter(
      (t) => t.x < -0.5 || t.y < -0.5 || t.x + t.w > b.width + 0.5 || t.y + t.h > b.height + 0.5,
    )
    .map((t) => t.id);
  expect(outside).toEqual([]);
  const spill: string[] = [];
  for (const s of shapes)
    for (const t of s.texts)
      if (
        t.x < s.rect.x - 0.5 ||
        t.y < s.rect.y - 0.5 ||
        t.x + t.w > s.rect.x + s.rect.w + 0.5 ||
        t.y + t.h > s.rect.y + s.rect.h + 0.5
      )
        spill.push(`${t.id} in ${s.anchor}`);
  expect(spill).toEqual([]);
  return { ...b, texts };
}

function moduleFor(component: string, props: Record<string, unknown>, width = 720): string {
  const attrs = Object.entries(props)
    .map(([k, v]) => `${k}={${JSON.stringify(v)}}`)
    .join(' ');
  return `import { ${component} } from '@doc-canvas/diagram/kit';\n\nexport const width = ${width};\n\nexport default function D() {\n  return <${component} ${attrs} />;\n}\n`;
}

const LONG =
  'A deliberately long label that keeps going well past the width of any box it could sit in';
const WORDY = 'Internationalisation-and-localisation-pipeline';

describe('the text checker', () => {
  it('catches text that leaves the frame or overlaps', () => {
    const src = (body: string) =>
      `import { Frame, Label } from '@doc-canvas/diagram/kit';\n\nexport const width = 720;\n\nexport default function D() {\n  return (\n    <Frame height={100}>\n${body}\n    </Frame>\n  );\n}\n`;
    expect(() => check(src('<Label id="a" x={700} y={40}>reads directly</Label>'))).toThrow();
    expect(() =>
      check(
        src(
          '<Label id="a" x={10} y={40}>One label</Label><Label id="b" x={30} y={44}>Another</Label>',
        ),
      ),
    ).toThrow();
    expect(() => check(src('<Label id="a" x={10} y={40}>Fine</Label>'))).not.toThrow();
  });
});

describe('layout fixtures', () => {
  const files = readdirSync(FIXTURES).filter((f) => f.endsWith('.jsx'));
  it('has one fixture per helper', () => {
    expect(files.sort()).toEqual(
      [
        'architecture.jsx',
        'flow.jsx',
        'funnel.jsx',
        'pillars.jsx',
        'quadrant.jsx',
        'roadmap.jsx',
        'strips.jsx',
        'timeline.jsx',
        'tree.jsx',
      ].sort(),
    );
  });
  for (const f of files) {
    it(`${f} builds cleanly with no overlapping text`, () => {
      check(readFileSync(FIXTURES + f, 'utf8'));
    });
  }

  it('flow: boxes and connectors are named parts, labels carry the data ids', () => {
    const b = check(readFileSync(FIXTURES + 'flow.jsx', 'utf8'));
    expect(b.anchors).toEqual(
      expect.arrayContaining(['request', 'auth', 'valid', 'yes', 'no', 'render-cache']),
    );
    expect(b.labels.map((l) => l.id)).toEqual(
      expect.arrayContaining(['request', 'auth', 'auth.note', 'yes', 'no']),
    );
    expect(b.labels.find((l) => l.id === 'auth.note')?.text.replace(/\n/g, ' ')).toBe(
      'Cookie or token',
    );
  });

  it('architecture: tiers, items and links are anchors; tier titles are labels', () => {
    const b = check(readFileSync(FIXTURES + 'architecture.jsx', 'utf8'));
    expect(b.anchors).toEqual(
      expect.arrayContaining(['clients', 'studio', 'browser', 'sync', 'writes', 'ydoc-sidecar']),
    );
    expect(b.labels.map((l) => l.id)).toEqual(
      expect.arrayContaining(['clients', 'browser', 'cli.note', 'sync', 'writes']),
    );
  });

  it('tree: every node is a box and every connector is named parent-child', () => {
    const b = check(readFileSync(FIXTURES + 'tree.jsx', 'utf8'));
    expect(b.anchors).toEqual(
      expect.arrayContaining(['product', 'design', 'product-design', 'data-analytics']),
    );
    expect(b.labels).toHaveLength(11);
  });

  it('quadrant: axes, quadrants and items carry their ids', () => {
    const b = check(readFileSync(FIXTURES + 'quadrant.jsx', 'utf8'));
    expect(b.labels.map((l) => l.id)).toEqual(
      expect.arrayContaining(['effort', 'impact', 'big-bets', 'big-bets.note', 'search']),
    );
    expect(b.anchors).toEqual(expect.arrayContaining(['quick-wins', 'search', 'effort']));
  });

  it('pillars: roof, pillars, items and base', () => {
    const b = check(readFileSync(FIXTURES + 'pillars.jsx', 'utf8'));
    expect(b.anchors).toEqual(expect.arrayContaining(['vision', 'live', 'yjs', 'local']));
    expect(b.labels.map((l) => l.id)).toEqual(expect.arrayContaining(['plain.note', 'git']));
  });

  it('roadmap: lanes, periods and bars', () => {
    const b = check(readFileSync(FIXTURES + 'roadmap.jsx', 'utf8'));
    expect(b.anchors).toEqual(expect.arrayContaining(['editor', 'q1', 'tables', 'export']));
    expect(b.labels.map((l) => l.id)).toEqual(expect.arrayContaining(['q4', 'mermaid']));
  });

  it('timeline: each event has its date, label and note', () => {
    const b = check(readFileSync(FIXTURES + 'timeline.jsx', 'utf8'));
    expect(b.labels.map((l) => l.id)).toEqual(
      expect.arrayContaining(['kickoff', 'kickoff.date', 'schema.note']),
    );
    expect(b.anchors).toEqual(expect.arrayContaining(['launch']));
  });

  it('funnel: each row prints its value and its conversion', () => {
    const b = check(readFileSync(FIXTURES + 'funnel.jsx', 'utf8'));
    const text = (id: string) => b.labels.find((l) => l.id === id)?.text;
    expect(text('visits.value')).toBe('48,200');
    expect(text('visits.conversion')).toBe('↓ 20%');
    expect(text('weekly.conversion')).toBeUndefined();
  });
});

describe('parts of a picture', () => {
  it('strips: words go in their part, or under it, and every strip has one scale', () => {
    const b = check(readFileSync(FIXTURES + 'strips.jsx', 'utf8'));
    expect(b.labels.map((l) => l.id)).toEqual(
      expect.arrayContaining(['heading.note', 'now', 'now.end', 'wait', 'wait.note', 'report-2']),
    );
    const l = layoutStrips(
      [
        { id: 'a', label: 'Now', parts: [{ id: 'x', value: 10 }], end: '10' },
        { id: 'b', label: 'Later', parts: [{ id: 'y', label: 'Too long for it', value: 0.5 }] },
      ],
      600,
    );
    const [x, y] = [l.rows[0]!.parts[0]!, l.rows[1]!.parts[0]!];
    expect(x.inside).toBe('10');
    expect(y.inside).toBeUndefined();
    expect(l.rows[1]!.words[0]!.text).toBe('Too long for it');
    expect((x.w + 2) / (y.w + 2)).toBeCloseTo(20, 1);
  });

  it('strips have room for their words, whatever they are', () => {
    let seed = 11;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const words = ['Load', 'Waiting for one small part', 'Inspection by the city', '8', LONG];
    const tones = ['back', 'light', 'mid', 'gap'];
    for (let round = 0; round < 60; round++) {
      const rows = Array.from({ length: 1 + next(3) }, (_v, r) => ({
        id: `r${r}`,
        ...(next(4) ? { label: words[next(5)] } : {}),
        ...(next(2) ? { note: words[next(3)] } : {}),
        ...(next(2)
          ? { end: ['40 min', '8 working days, or 11 when the part comes from abroad'][next(2)] }
          : {}),
        parts: Array.from({ length: 1 + next(7) }, (_w, i) => ({
          id: `r${r}p${i}`,
          value: next(20) + next(3) / 2,
          tone: tones[next(4)],
          ...(next(3) ? { label: words[next(5)] } : {}),
          ...(next(3) === 0 ? { note: words[next(5)] } : {}),
        })),
      }));
      const { svg, texts } = check(moduleFor('Strips', { rows }, next(2) ? 720 : 480));
      // No line runs through words.
      for (const [, x, y1, y2] of svg.matchAll(
        /<line x1="([\d.]+)" x2="[\d.]+" y1="([\d.]+)" y2="([\d.]+)"/g,
      )) {
        const [cx, top, end] = [Number(x) + 12, Number(y1) + 12, Number(y2) + 12];
        const struck = texts.filter(
          (t) => t.x < cx && t.x + t.w > cx && t.y + 1 < end && t.y + t.h - 1 > top,
        );
        expect(struck).toEqual([]);
      }
    }
  });

  it('a box can be seen in a group of its tone, and too many marks are refused', () => {
    for (const tone of ['neutral', 'accent']) {
      const { svg } = check(
        moduleFor('Architecture', {
          tiers: [{ id: 'a', label: 'Core', tone, items: [{ id: 'x', label: 'API', tone }] }],
        }),
      );
      const fill = (id: string) =>
        new RegExp(`data-anchor="${id}"><rect[^>]*fill="([^"]*)"`).exec(svg)![1];
      expect(fill('a')).not.toBe(fill('x'));
    }
    const b = build(moduleFor('Marks', { x: 0, y: 0, counts: [[3000, 'back']] }));
    expect(b.ok).toBe(false);
    expect(b.issues[0]!.message).toContain('at most 2000');
  });

  it('names of places and stretches stay in the frame', () => {
    const b = check(
      [
        "import { Frame, Heading, Marks, Pin, Span } from '@doc-canvas/diagram/kit';",
        'export const width = 400;',
        'export default () => (<Frame height={230}>',
        `<Heading id="h" label="${LONG}" note="To scale" />`,
        '<Pin id="a" x={2} y={120} to={150} label="The door of the shop" note="0 m" />',
        '<Pin id="b" x={398} y={180} to={150} label="The end of the road" width={80} />',
        '<Marks id="m" x={10} y={130} perRow={20} counts={[[26, "light"], [14, "accent"]]} />',
        '<Span id="s" from={10} to={200} y={160} label="First" note="26 people" />',
        '</Frame>);',
      ].join('\n'),
    );
    expect(b.anchors).toEqual(expect.arrayContaining(['h', 'a', 'b', 'm', 's']));
    expect(b.svg.match(/<rect[^>]*rx=/g)).toHaveLength(40);
  });
});

describe('colours that stand for something', () => {
  it.each(['accent', 'warm', 'cold', 'green', 'red'])(
    'draws parts, marks, arrows and words in %s',
    (hue) => {
      const { svg } = check(
        [
          "import { Arrow, Frame, Label, Marks, Strips } from '@doc-canvas/diagram/kit';",
          'export const width = 720;',
          'export default function D() {',
          '  return (',
          '    <Frame height={300}>',
          `      <Strips x={12} y={12} width={690} rows={[{ id: 'a', label: 'Heat', parts: [{ id: 'b', label: 'Roof', value: 60, tone: 'mid', hue: '${hue}' }, { id: 'c', label: 'Walls', value: 40, tone: 'light', hue: '${hue}' }] }]} />`,
          `      <Marks id="m" x={12} y={150} hue="${hue}" counts={[[6, 'light'], [4, 'accent'], [2, 'back']]} />`,
          `      <Arrow points={[[12, 220], [200, 220]]} tone="${hue}" thick={8} />`,
          `      <Label id="w" x={12} y={270} ink="${hue}">Warm air</Label>`,
          '    </Frame>',
          '  );',
          '}',
        ].join('\n'),
      );
      for (const shade of [hue, `${hue}-light`, `${hue}-mid`, `${hue}-ink`, 'back'])
        expect(svg, shade).toContain(`var(--dc-diagram-${shade})`);
    },
  );
});

describe('an arrow with a tone it does not know', () => {
  it('is a plain line', () => {
    const b = build(
      'import { Arrow, Frame } from \'@doc-canvas/diagram/kit\';\n\nexport const width = 720;\n\nexport default function D() {\n  return (\n    <Frame height={60}>\n      <Arrow points={[[12, 20], [200, 20]]} tone="strong" />\n    </Frame>\n  );\n}\n',
    );
    expect(b.issues).toEqual([]);
    expect(b.svg).toContain('var(--dc-diagram-line-strong)');
  });
});

describe('tricky inputs stay tidy', () => {
  const manyNodes = Array.from({ length: 14 }, (_v, i) => ({
    id: `n${i}`,
    label: i % 3 === 0 ? LONG : `Step ${i + 1}`,
    ...(i % 4 === 1 ? { note: 'With a note that wraps onto lines' } : {}),
  }));
  const manyEdges = manyNodes.slice(1).map((n, i) => ({
    from: `n${Math.floor(i / 2)}`,
    to: n.id,
    ...(i % 3 === 0 ? { id: `e${i}`, label: 'when it is ready' } : {}),
  }));

  it('flow with many nodes, long labels and a cycle, both directions', () => {
    for (const direction of ['right', 'down']) {
      check(
        moduleFor('Flow', {
          nodes: manyNodes,
          edges: [...manyEdges, { from: 'n13', to: 'n0', id: 'back', label: 'retry' }],
          direction,
        }),
      );
    }
  });

  it('flow with words longer than any box', () => {
    check(
      moduleFor('Flow', {
        nodes: [
          { id: 'a', label: WORDY, shape: 'diamond' },
          { id: 'b', label: WORDY, shape: 'circle' },
          { id: 'c', label: WORDY, shape: 'pill' },
          { id: 'd', label: WORDY, shape: 'cylinder' },
        ],
        edges: [
          { from: 'a', to: 'b', id: 'ab', label: WORDY },
          { from: 'b', to: 'c' },
          { from: 'c', to: 'd' },
        ],
      }),
    );
  });

  it('flow on a narrow frame scales down rather than spilling', () => {
    const b = check(
      moduleFor(
        'Flow',
        {
          nodes: Array.from({ length: 10 }, (_v, i) => ({ id: `s${i}`, label: `Stage ${i}` })),
          edges: [...Array.from({ length: 9 }, (_v, i) => ({ from: 's0', to: `s${i + 1}` }))],
          direction: 'down',
        },
        320,
      ),
    );
    expect(b.width).toBe(320);
  });

  it('architecture in rows with many items and links that skip tiers', () => {
    const tiers = ['edge', 'app', 'data'].map((t) => ({
      id: t,
      label: `${t} tier with a longer title than usual`,
      items: Array.from({ length: t === 'app' ? 9 : 4 }, (_v, i) => ({
        id: `${t}${i}`,
        label: i === 2 ? LONG : `${t} service ${i}`,
      })),
    }));
    for (const direction of ['rows', 'columns']) {
      check(
        moduleFor('Architecture', {
          tiers,
          links: [
            { from: 'edge0', to: 'app0', id: 'l1', label: 'calls' },
            { from: 'edge1', to: 'data3', id: 'l2', label: 'reads directly' },
            { from: 'app4', to: 'data0' },
            { from: 'app8', to: 'edge3', dashed: true },
            { from: 'app1', to: 'app2' },
          ],
          direction,
        }),
      );
    }
  });

  it('tree that is too wide for top-down falls back to left-right', () => {
    const root = {
      id: 'root',
      label: 'Root',
      children: Array.from({ length: 6 }, (_v, i) => ({
        id: `c${i}`,
        label: i === 1 ? LONG : `Child ${i}`,
        children: Array.from({ length: 4 }, (_w, k) => ({ id: `c${i}-${k}`, label: `Leaf ${k}` })),
      })),
    };
    check(moduleFor('Tree', { root }));
    check(moduleFor('Tree', { root, direction: 'right' }));
    const l = layoutTree(root, { width: 688 });
    expect(l.direction).toBe('right');
  });

  it('quadrant with a cluster of items', () => {
    check(
      moduleFor('Quadrant', {
        xAxis: { id: 'x', label: 'Cost' },
        yAxis: { id: 'y', label: 'Value' },
        quadrants: [
          { id: 'q1', label: LONG },
          { id: 'q2', label: 'Two', note: LONG },
          { id: 'q3', label: 'Three' },
          { id: 'q4', label: 'Four' },
        ],
        items: Array.from({ length: 16 }, (_v, i) => ({
          id: `i${i}`,
          label: i % 5 === 0 ? 'An item with a longer name' : `Item ${i}`,
          x: 0.55 + (i % 4) * 0.04,
          y: 0.5 + Math.floor(i / 4) * 0.05,
        })),
      }),
    );
  });

  it('pillars: many pillars with long titles', () => {
    check(
      moduleFor('Pillars', {
        roof: { id: 'roof', label: LONG, note: 'A note under the roof' },
        pillars: Array.from({ length: 7 }, (_v, i) => ({
          id: `p${i}`,
          label: i === 2 ? WORDY : `Pillar ${i}`,
          note: i === 3 ? LONG : undefined,
          items: Array.from({ length: i % 3 }, (_w, k) => ({ id: `p${i}i${k}`, label: LONG })),
        })),
        base: { id: 'base', label: LONG },
      }),
    );
  });

  it('roadmap: overlapping bars stack, long labels wrap, ids and indexes both work', () => {
    check(
      moduleFor('Roadmap', {
        lanes: [
          { id: 'a', label: 'A lane with a long name' },
          { id: 'b', label: 'B' },
        ],
        periods: Array.from({ length: 8 }, (_v, i) => ({ id: `m${i}`, label: `Month ${i + 1}` })),
        items: [
          { id: 'x1', label: LONG, lane: 'a', start: 0, end: 3 },
          { id: 'x2', label: 'Overlaps', lane: 'a', start: 'm2', end: 'm5' },
          { id: 'x3', label: WORDY, lane: 'a', start: 3 },
          { id: 'x4', label: 'Lane b', lane: 'b', start: 6, end: 7 },
        ],
      }),
    );
  });

  it('timeline: many events and clustered dates on a time scale', () => {
    const events = Array.from({ length: 16 }, (_v, i) => ({
      id: `t${i}`,
      label: i % 4 === 0 ? LONG : `Event ${i}`,
      date: `2026-${String(1 + Math.floor(i / 3)).padStart(2, '0')}-${String(1 + (i % 3)).padStart(2, '0')}`,
      ...(i % 5 === 0 ? { note: 'A note' } : {}),
    }));
    check(moduleFor('Timeline', { events }));
    check(moduleFor('Timeline', { events, scale: 'time' }));
  });

  it('funnel: zero values and long labels', () => {
    check(
      moduleFor('Funnel', {
        stages: [
          { id: 'a', label: LONG, value: 1000000 },
          { id: 'b', label: 'Second', value: 0 },
          { id: 'c', label: 'Third', value: 12.5, note: LONG },
        ],
      }),
    );
  });

  it('every helper draws nothing, cleanly, from empty data', () => {
    check(moduleFor('Flow', { nodes: [], edges: [] }));
    check(moduleFor('Architecture', { tiers: [] }));
    check(moduleFor('Tree', {}));
    check(moduleFor('Quadrant', {}));
    check(moduleFor('Pillars', { pillars: [] }));
    check(moduleFor('Roadmap', { lanes: [], periods: [], items: [] }));
    check(moduleFor('Timeline', { events: [] }));
    check(moduleFor('Funnel', { stages: [] }));
  });

  it('helpers can sit side by side in one frame with offsets', () => {
    const src = `import { Frame, Funnel, Timeline } from '@doc-canvas/diagram/kit';

export const width = 720;

const stages = [
  { id: 'a', label: 'Seen', value: 100 },
  { id: 'b', label: 'Tried', value: 40 },
];
const events = [
  { id: 'e1', label: 'Start', date: 'May' },
  { id: 'e2', label: 'End', date: 'June' },
];

export default function Both() {
  return (
    <Frame height={200}>
      <Funnel stages={stages} x={16} y={16} width={330} />
      <Timeline events={events} x={374} y={16} width={330} />
    </Frame>
  );
}
`;
    const b = check(src);
    expect(b.height).toBe(200);
  });
});

describe('pure layout functions', () => {
  it('layoutFlow places boxes without overlap and routes right-angled connectors', () => {
    const l = layoutFlow(
      [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
        { id: 'c', label: 'C' },
      ],
      [
        { from: 'a', to: 'b' },
        { from: 'a', to: 'c', id: 'ac', label: 'maybe' },
        { from: 'x', to: 'a' },
      ],
      { width: 720 },
    );
    expect(l.direction).toBe('right');
    expect(l.scale).toBe(1);
    expect(l.edges).toHaveLength(2);
    for (const e of l.edges)
      for (let i = 1; i < e.points.length; i++) {
        const [p, q] = [e.points[i - 1]!, e.points[i]!];
        expect(Math.abs(p[0] - q[0]) < 0.01 || Math.abs(p[1] - q[1]) < 0.01).toBe(true);
      }
    for (const a of l.nodes) for (const b of l.nodes) if (a !== b) expect(hit(a, b)).toBe(false);
    const ac = l.edges.find((e) => e.id === 'ac')!;
    expect(ac.label?.text).toBe('maybe');
    // Left to right: every edge ends left of where... its target's left side.
    const c = l.nodes.find((n) => n.id === 'c')!;
    expect(ac.points[ac.points.length - 1]![0]).toBe(c.x);
  });

  it('layoutFlow switches direction when the asked one cannot fit', () => {
    const nodes = Array.from({ length: 12 }, (_v, i) => ({ id: `n${i}`, label: `Step ${i}` }));
    const edges = nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id }));
    expect(layoutFlow(nodes, edges, { width: 600 }).direction).toBe('down');
  });

  it('layoutTree centres parents over their children', () => {
    const l = layoutTree({
      id: 'r',
      label: 'Root',
      children: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
        { id: 'c', label: 'C' },
      ],
    });
    const r = l.nodes.find((n) => n.id === 'r')!;
    const a = l.nodes.find((n) => n.id === 'a')!;
    const c = l.nodes.find((n) => n.id === 'c')!;
    expect(r.x + r.w / 2).toBeCloseTo((a.x + a.w / 2 + c.x + c.w / 2) / 2, 0);
    expect(a.y).toBeGreaterThan(r.y + r.h);
    expect(l.links.map((k) => k.id)).toEqual(['r-a', 'r-b', 'r-c']);
  });

  it('layoutArchitecture stacks items in tiers and routes every link', () => {
    const l = layoutArchitecture(
      [
        { id: 't1', label: 'One', items: [{ id: 'a', label: 'A' }] },
        {
          id: 't2',
          label: 'Two',
          items: [
            { id: 'b', label: 'B' },
            { id: 'c', label: 'C' },
          ],
        },
      ],
      [
        { from: 'a', to: 'b' },
        { from: 'a', to: 'c' },
        { from: 'a', to: 'missing' },
      ],
      { width: 600 },
    );
    expect(l.direction).toBe('columns');
    expect(l.links).toHaveLength(2);
    for (const it of l.items) {
      const t = l.tiers.find((x) => x.id === it.tier)!;
      expect(it.x).toBeGreaterThanOrEqual(t.x);
      expect(it.x + it.w).toBeLessThanOrEqual(t.x + t.w);
    }
  });

  it('layoutQuadrant keeps item labels apart and inside the plot', () => {
    const l = layoutQuadrant(
      { id: 'x', label: 'X' },
      { id: 'y', label: 'Y' },
      [],
      Array.from({ length: 8 }, (_v, i) => ({ id: `i${i}`, label: `Item ${i}`, x: 0.5, y: 0.5 })),
      { width: 600 },
    );
    const items = l.texts.filter((t) => t.id.startsWith('i'));
    expect(items).toHaveLength(8);
    for (const t of items) {
      expect(t.rect.x).toBeGreaterThanOrEqual(l.plot.x);
      expect(t.rect.x + t.rect.w).toBeLessThanOrEqual(l.plot.x + l.plot.w);
    }
  });

  it('layoutPillars makes every pillar the same height', () => {
    const l = layoutPillars(
      { id: 'r', label: 'Roof' },
      [
        { id: 'a', label: 'A', items: [{ id: 'a1', label: 'One' }] },
        { id: 'b', label: 'B' },
      ],
      undefined,
      { width: 400 },
    );
    expect(l.pillars[0]!.h).toBe(l.pillars[1]!.h);
    expect(l.base).toBeUndefined();
    expect(l.pillars[0]!.y).toBeGreaterThan(l.roof!.y + l.roof!.h);
  });

  it('layoutRoadmap spans periods by index or id and stacks overlaps', () => {
    const l = layoutRoadmap(
      [{ id: 'l', label: 'Lane' }],
      [
        { id: 'p0', label: 'P0' },
        { id: 'p1', label: 'P1' },
        { id: 'p2', label: 'P2' },
      ],
      [
        { id: 'a', label: 'A', lane: 'l', start: 0, end: 'p1' },
        { id: 'b', label: 'B', lane: 'l', start: 'p1', end: 2 },
        { id: 'c', label: 'C', lane: 'l', start: 2 },
      ],
      { width: 600 },
    );
    const [a, b, c] = ['a', 'b', 'c'].map((id) => l.bars.find((x) => x.id === id)!);
    expect(b!.y).toBeGreaterThan(a!.y);
    expect(c!.y).toBe(a!.y);
    expect(a!.w).toBeGreaterThan(c!.w * 1.9);
  });

  it('layoutTimeline alternates sides and never overlaps blocks', () => {
    const l = layoutTimeline(
      Array.from({ length: 10 }, (_v, i) => ({ id: `e${i}`, label: LONG, date: i })),
      { width: 600, scale: 'time' },
    );
    expect(l.events[0]!.side).toBe('above');
    expect(l.events[1]!.side).toBe('below');
    for (const a of l.events)
      for (const b of l.events)
        if (a !== b) expect(hit({ id: '', ...a.block }, { id: '', ...b.block })).toBe(false);
  });

  it('layoutFunnel scales bars to the largest value and works out conversion', () => {
    const l = layoutFunnel(
      [
        { id: 'a', label: 'A', value: 200 },
        { id: 'b', label: 'B', value: 50 },
      ],
      { width: 600 },
    );
    expect(l.stages[1]!.bar.w).toBeCloseTo(l.stages[0]!.bar.w / 4, 0);
    expect(l.stages[0]!.conversion).toBe('25%');
    expect(l.joins).toHaveLength(1);
  });

  it('formats values and shares', () => {
    expect(formatValue(1234567)).toBe('1,234,567');
    expect(formatValue(12.25)).toBe('12.3');
    expect(formatPercent(0.0525)).toBe('5.3%');
    expect(formatPercent(0.5)).toBe('50%');
  });
});

describe('an arrow that bends', () => {
  it('goes round to the right of its way, and its head follows the curve', async () => {
    const arrow = (bend: number) =>
      build(
        `import { Arrow, Frame } from '@doc-canvas/diagram/kit';\n\nexport const width = 720;\n\nexport default function D() {\n  return (\n    <Frame height={200}>\n      <Arrow id="way" label="Van" points={[[100, 100], [300, 100]]} bend={${bend}} />\n    </Frame>\n  );\n}\n`,
      );
    const down = await arrow(40);
    expect(down.issues).toEqual([]);
    // From left to right, the right-hand side is below.
    expect(down.svg).toMatch(/d="M100 100Q200 180 /);
    expect((await arrow(-40)).svg).toMatch(/d="M100 100Q200 20 /);
    expect((await arrow(0)).svg).toMatch(/d="M100 100 ?L/);
    const [tip, ...sides] = /points="([^"]*)"/
      .exec(down.svg)![1]!
      .split(' ')
      .map((p) => p.split(',').map(Number));
    expect(tip).toEqual([300, 100]);
    for (const [, y] of sides) expect(y).toBeGreaterThan(100);
  });
});

describe('a thick arrow', () => {
  const arrow = async (points: string, thick: number, head = 'end') => {
    const { svg, issues } = await build(
      `import { Arrow, Frame } from '@doc-canvas/diagram/kit';\n\nexport const width = 720;\n\nexport default function D() {\n  return (\n    <Frame height={200}>\n      <Arrow points={${points}} thick={${thick}} head="${head}" />\n    </Frame>\n  );\n}\n`,
    );
    expect(issues).toEqual([]);
    const heads = [...svg!.matchAll(/points="([^"]*)"/g)].map((m) =>
      m[1]!.split(' ').map((p) => p.split(',').map(Number) as [number, number]),
    );
    const ends = / d="M([\d.]+) [^"]*?([\d.]+) ([\d.]+)"/.exec(svg!)!;
    return {
      stroke: Number(/stroke-width="([\d.]+)"/.exec(svg!)![1]),
      start: Number(ends[1]),
      end: [Number(ends[2]), Number(ends[3])] as const,
      heads,
    };
  };
  const width = ([, a, b]: [number, number][]) => Math.hypot(a![0] - b![0], a![1] - b![1]);

  it('has a head wider than its line, and no gap between them', async () => {
    for (const thick of [5, 12, 40]) {
      const { stroke, end, heads } = await arrow('[[100, 60], [500, 60]]', thick);
      expect(stroke).toBe(thick);
      expect(width(heads[0]!)).toBeGreaterThan(1.5 * stroke);
      expect(end[0]).toBeGreaterThan(heads[0]![1]![0]);
    }
  });

  it('gets thinner where its last stretch is too short for its head', async () => {
    for (const y of [68, 76]) {
      const { stroke, end, heads } = await arrow(`[[100, 60], [300, 60], [300, ${y}]]`, 12);
      expect(end[1]).toBeGreaterThanOrEqual(60);
      expect(width(heads[0]!)).toBeGreaterThan(1.5 * stroke);
    }
  });

  it('keeps two heads on one short stretch apart', async () => {
    const { start, end, heads } = await arrow('[[100, 60], [140, 60]]', 12, 'both');
    expect(heads).toHaveLength(2);
    expect(end[0]).toBeGreaterThan(start);
    expect(Math.min(...heads[0]!.map(([x]) => x))).toBeGreaterThan(
      Math.max(...heads[1]!.map(([x]) => x)),
    );
  });
});
