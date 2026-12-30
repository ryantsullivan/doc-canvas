import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  build,
  layoutMermaid,
  listLabels,
  mermaidToModule,
  MermaidError,
  parseMermaidFlowchart,
  renderMermaid,
  setLabel,
  validate,
  vmRunner,
  type MermaidLayout,
} from '../src/index.js';
import { measureText, lineHeight } from '../src/kit/text.js';
import { segHitsRect } from '../src/mermaid.js';

const dir = new URL('./fixtures/mermaid/', import.meta.url);
const fixtures = readdirSync(dir)
  .filter((f) => f.endsWith('.mmd'))
  .map((f) => ({ name: f, text: readFileSync(new URL(f, dir), 'utf8') }));

const edge = (src: string) => parseMermaidFlowchart(`graph TD\n${src}`).edges[0]!;

describe('parseMermaidFlowchart', () => {
  it('reads the header and its direction', () => {
    expect(parseMermaidFlowchart('graph TD\nA').direction).toBe('TB');
    expect(parseMermaidFlowchart('graph TB\nA').direction).toBe('TB');
    expect(parseMermaidFlowchart('flowchart LR\nA').direction).toBe('LR');
    expect(parseMermaidFlowchart('flowchart RL\nA').direction).toBe('RL');
    expect(parseMermaidFlowchart('flowchart BT\nA').direction).toBe('BT');
    expect(parseMermaidFlowchart('flowchart\nA').direction).toBe('TB');
  });

  it('reads every node shape', () => {
    const c = parseMermaidFlowchart(`flowchart TD
      a[rect]
      b(round)
      c([stadium])
      d[[subroutine]]
      e[(cylinder)]
      f((circle))
      g{rhombus}
      h{{hexagon}}
      i>asymmetric]
      j[/parallelogram/]
      k[\\alt\\]
      l[/trapezoid\\]
      m(((double)))`);
    expect(c.nodes.map((n) => [n.id, n.shape, n.label])).toEqual([
      ['a', 'rect', 'rect'],
      ['b', 'round', 'round'],
      ['c', 'stadium', 'stadium'],
      ['d', 'subroutine', 'subroutine'],
      ['e', 'cylinder', 'cylinder'],
      ['f', 'circle', 'circle'],
      ['g', 'rhombus', 'rhombus'],
      ['h', 'hexagon', 'hexagon'],
      ['i', 'asymmetric', 'asymmetric'],
      ['j', 'parallelogram', 'parallelogram'],
      ['k', 'parallelogram-alt', 'alt'],
      ['l', 'trapezoid', 'trapezoid'],
      ['m', 'doublecircle', 'double'],
    ]);
  });

  it('decodes quoted labels, line breaks and entity codes', () => {
    const c = parseMermaidFlowchart(`graph LR
      A["Say #quot;hi#quot; (now)"] --> B["One<br>Two<br/>Three"]
      C[Fish #amp; chips #35;1] --> D["a; b"]`);
    expect(c.nodes.map((n) => n.label)).toEqual([
      'Say "hi" (now)',
      'One\nTwo\nThree',
      'Fish & chips #1',
      'a; b',
    ]);
  });

  it('reads every link kind', () => {
    expect(edge('A --> B')).toMatchObject({
      line: 'solid',
      start: 'none',
      end: 'arrow',
      length: 1,
    });
    expect(edge('A --- B')).toMatchObject({ line: 'solid', end: 'none', length: 1 });
    expect(edge('A -.-> B')).toMatchObject({ line: 'dotted', end: 'arrow' });
    expect(edge('A -.- B')).toMatchObject({ line: 'dotted', end: 'none' });
    expect(edge('A ==> B')).toMatchObject({ line: 'thick', end: 'arrow' });
    expect(edge('A === B')).toMatchObject({ line: 'thick', end: 'none' });
    expect(edge('A --o B')).toMatchObject({ end: 'circle' });
    expect(edge('A --x B')).toMatchObject({ end: 'cross' });
    expect(edge('A <--> B')).toMatchObject({ start: 'arrow', end: 'arrow' });
    expect(edge('A ---> B')).toMatchObject({ end: 'arrow', length: 2 });
    expect(edge('A ----> B')).toMatchObject({ length: 3 });
    expect(edge('A-->B')).toMatchObject({ from: 'A', to: 'B' });
    expect(parseMermaidFlowchart('graph TD\nA --o B').warnings.join()).toMatch(/arrowheads/);
  });

  it('reads link labels in both spellings', () => {
    expect(edge('A -->|yes| B').label).toBe('yes');
    expect(edge('A -->|"a | b"| B').label).toBe('a | b');
    expect(edge('A -- not yet --> B')).toMatchObject({ label: 'not yet', end: 'arrow' });
    expect(edge('A -- plain --- B')).toMatchObject({ label: 'plain', end: 'none' });
    expect(edge('A -. maybe .-> B')).toMatchObject({ label: 'maybe', line: 'dotted' });
    expect(edge('A == must ==> B')).toMatchObject({ label: 'must', line: 'thick' });
    expect(edge('A -->|one<br>two| B').label).toBe('one\ntwo');
  });

  it('reads chains and & groups', () => {
    const c = parseMermaidFlowchart('graph TD\nA --> B --> C\nD & E --> F & G');
    expect(c.edges.map((e) => `${e.from}${e.to}`)).toEqual(['AB', 'BC', 'DF', 'DG', 'EF', 'EG']);
  });

  it('reads nested subgraphs with titles', () => {
    const c = parseMermaidFlowchart(`flowchart TB
      subgraph outer [Outer box]
        a --> b
        subgraph inner["Inner box"]
          c
        end
      end
      subgraph Plain title
        d
      end
      x --> a`);
    expect(c.subgraphs).toEqual([
      { id: 'outer', title: 'Outer box', nodes: ['a', 'b'] },
      { id: 'inner', title: 'Inner box', parent: 'outer', nodes: ['c'] },
      { id: 'Plain title', title: 'Plain title', nodes: ['d'] },
    ]);
    expect(c.nodes.find((n) => n.id === 'x')!.parent).toBeUndefined();
  });

  it('treats a link to a subgraph id as a link to the subgraph', () => {
    const c = parseMermaidFlowchart('flowchart LR\nsubgraph s [S]\na\nend\nb --> s');
    expect(c.nodes.map((n) => n.id)).toEqual(['a', 'b']);
    expect(c.edges[0]).toMatchObject({ from: 'b', to: 's' });
  });

  it('skips comments, splits on semicolons and ignores styles with a warning', () => {
    const c = parseMermaidFlowchart(`graph TD;
      %% a comment
      A --> B; B --> C
      classDef hot fill:#f00
      class A hot
      style B fill:#0f0
      linkStyle 0 stroke:#00f
      click A callback
      C:::hot --> D`);
    expect(c.edges).toHaveLength(3);
    expect(c.nodes.map((n) => n.id)).toEqual(['A', 'B', 'C', 'D']);
    expect(c.warnings).toHaveLength(6);
    expect(c.warnings[0]).toMatch(/^Line 4: the classDef line is ignored/);
    expect(c.warnings.join('\n')).not.toMatch(/!/);
  });

  it('reads the title from front matter', () => {
    const c = parseMermaidFlowchart('---\ntitle: Release flow\n---\nflowchart LR\nA --> B');
    expect(c.title).toBe('Release flow');
  });

  it('throws MermaidError for other diagram types and for text that is not a flowchart', () => {
    expect(() => parseMermaidFlowchart('sequenceDiagram\nA->>B: hi')).toThrow(MermaidError);
    expect(() => parseMermaidFlowchart('gantt\ntitle x')).toThrow(/only mermaid flowcharts/i);
    expect(() => parseMermaidFlowchart('pie\n"a": 1')).toThrow(/this is a pie/);
    expect(() => parseMermaidFlowchart('hello')).toThrow(MermaidError);
    expect(() => parseMermaidFlowchart('  \n%% nothing')).toThrow(/empty/);
  });

  it('warns about lines it cannot read and keeps the rest', () => {
    const c = parseMermaidFlowchart('graph TD\nA --> B\nA -->\nC');
    expect(c.nodes.map((n) => n.id)).toEqual(['A', 'B', 'C']);
    expect(c.warnings[0]).toMatch(/^Line 3:/);
  });
});

/** The rectangle a label's text covers, from the rendered SVG. */
function textBoxes(svg: string): Map<string, { x0: number; x1: number; y0: number; y1: number }> {
  const out = new Map<string, { x0: number; x1: number; y0: number; y1: number }>();
  const re = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  for (const m of svg.matchAll(re)) {
    const a = m[1]!;
    const id = /data-label="([^"]*)"/.exec(a)?.[1];
    if (!id) continue;
    const x = Number(/\sx="([\d.-]+)"/.exec(a)![1]);
    const y = Number(/\sy="([\d.-]+)"/.exec(a)![1]);
    const size = Number(/font-size="([\d.]+)"/.exec(a)![1]);
    const weight = Number(/font-weight="(\d+)"/.exec(a)?.[1] ?? 400) as 400 | 600;
    const anchor = /text-anchor="(\w+)"/.exec(a)?.[1] ?? 'start';
    const tspans = [...m[2]!.matchAll(/<tspan[^>]*>([\s\S]*?)<\/tspan>/g)].map((t) => t[1]!);
    const lines = tspans.length ? tspans : [m[2]!];
    const unesc = (s: string) =>
      s
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<');
    const w = Math.max(...lines.map((l) => measureText(unesc(l), size, weight)));
    const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    const y0 = y - size * 0.75;
    const y1 = y + (lines.length - 1) * lineHeight(size) + size * 0.22;
    out.set(id, { x0, x1: x0 + w, y0, y1 });
  }
  return out;
}

function checkGeometry(l: MermaidLayout, svg: string): void {
  const frameH = l.height;
  // Boxes do not overlap, and stay in the frame.
  for (const [i, a] of l.boxes.entries()) {
    expect(a.x, a.id).toBeGreaterThanOrEqual(0);
    expect(a.y, a.id).toBeGreaterThanOrEqual(0);
    expect(a.x + a.w, a.id).toBeLessThanOrEqual(l.width);
    expect(a.y + a.h, a.id).toBeLessThanOrEqual(frameH);
    for (const b of l.boxes.slice(i + 1)) {
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      expect(apart, `${a.id} and ${b.id} overlap`).toBe(true);
    }
  }
  // Every word sits inside its box (a rhombus or an ellipse for those shapes), and in the frame.
  const texts = textBoxes(svg);
  for (const b of l.boxes) {
    const t = texts.get(b.id);
    expect(t, b.id).toBeDefined();
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    for (const [px, py] of [
      [t!.x0, t!.y0],
      [t!.x1, t!.y0],
      [t!.x0, t!.y1],
      [t!.x1, t!.y1],
    ] as const) {
      const dx = Math.abs(px - cx) / (b.w / 2);
      const dy = Math.abs(py - cy) / (b.h / 2);
      const inside =
        b.shape === 'diamond'
          ? dx + dy <= 1
          : b.shape === 'circle'
            ? dx * dx + dy * dy <= 1
            : dx <= 1 && dy <= 1;
      expect(inside, `text of ${b.id} leaves its box`).toBe(true);
    }
  }
  for (const t of texts.values()) {
    expect(t.x0).toBeGreaterThanOrEqual(0);
    expect(t.x1).toBeLessThanOrEqual(l.width);
    expect(t.y0).toBeGreaterThanOrEqual(0);
    expect(t.y1).toBeLessThanOrEqual(frameH);
  }
  // Connectors run at right angles and do not cross boxes other than their own ends; their
  // labels stay clear of every box.
  const byMermaid = new Map(l.boxes.map((b) => [b.mermaidId, b]));
  for (const a of l.arrows) {
    for (let k = 1; k < a.points.length; k++) {
      const p = a.points[k - 1]!;
      const q = a.points[k]!;
      expect(p[0] === q[0] || p[1] === q[1], `arrow ${a.from}->${a.to} is not orthogonal`).toBe(
        true,
      );
      for (const b of l.boxes) {
        if (b === byMermaid.get(a.from) || b === byMermaid.get(a.to)) continue;
        expect(segHitsRect(p, q, b, 0), `arrow ${a.from}->${a.to} crosses ${b.id}`).toBe(false);
      }
    }
    if (a.id) {
      const t = texts.get(a.id)!;
      for (const b of l.boxes) {
        const apart = t.x1 <= b.x || b.x + b.w <= t.x0 || t.y1 <= b.y || b.y + b.h <= t.y0;
        expect(apart, `label ${a.id} overlaps ${b.id}`).toBe(true);
      }
    }
  }
}

describe('mermaidToModule', () => {
  for (const f of fixtures) {
    it(`converts ${f.name} into a valid module that builds and keeps its words`, () => {
      const { source } = mermaidToModule(f.text);
      const v = validate(source);
      expect(v.issues).toEqual([]);
      const b = build(source);
      expect(b.issues).toEqual([]);
      expect(b.ok).toBe(true);
      expect(b.width).toBe(720);

      const chart = parseMermaidFlowchart(f.text);
      const want = [
        ...chart.nodes.map((n) => n.label),
        ...chart.subgraphs.map((s) => s.title).filter(Boolean),
        ...chart.edges.map((e) => e.label).filter((x): x is string => !!x),
      ].sort();
      expect(v.labels.map((l) => l.text).sort()).toEqual(want);
      const flat = (x: string) => x.replace(/\s+/g, ' ');
      expect(b.labels.map((l) => flat(l.text)).sort()).toEqual(want.map(flat).sort());
      expect(b.svg.match(/data-anchor="/g)!.length).toBeGreaterThanOrEqual(chart.nodes.length);

      checkGeometry(layoutMermaid(f.text), b.svg);
    });
  }

  it('writes a readable module: kit import, fixed width, one element per line', () => {
    const { source } = mermaidToModule(
      'flowchart TD\nA[Start] -->|go| B{Ready?}\nsubgraph s [Stage]\nB\nend',
    );
    const lines = source.split('\n');
    expect(lines[0]).toBe("import { Frame, Box, Group, Arrow } from '@doc-canvas/diagram/kit';");
    expect(source).toContain('export const width = 720;');
    expect(source).toContain('export default function Diagram() {');
    expect(source).toMatch(/<Frame height=\{\d+\} title="Flowchart: Start, Ready\?">/);
    expect(source).toMatch(
      /^ {6}<Group id="s" x=\{\d+\} y=\{\d+\} w=\{\d+\} h=\{\d+\} label="Stage" \/>$/m,
    );
    expect(source).toMatch(
      /^ {6}<Box id="A" x=\{\d+\} y=\{\d+\} w=\{\d+\} h=\{\d+\} label="Start" \/>$/m,
    );
    expect(source).toMatch(/<Box id="B" [^>]*label="Ready\?" shape="diamond" \/>/);
    expect(source).toMatch(
      /^ {6}<Arrow id="e1" points=\{\[\[\d+, \d+\](, \[\d+, \d+\])+\]\} label="go" \/>$/m,
    );
    // The group is drawn before (behind) the boxes.
    expect(source.indexOf('<Group')).toBeLessThan(source.indexOf('<Box'));
    expect(source).not.toMatch(/\.\d/);
  });

  it('maps shapes and link styles to the kit', () => {
    const { source } = mermaidToModule(`graph LR
      a([Stadium]) --- b(Round)
      b -.-> c((Circle))
      c ==> d[(Disk)]
      d <--> e{Choice}
      e --> f{{Hex}}`);
    expect(source).toMatch(/id="a" [^>]*shape="pill"/);
    expect(source).toMatch(/id="b" [^>]*shape="pill"/);
    expect(source).toMatch(/id="c" [^>]*shape="circle"/);
    expect(source).toMatch(/id="d" [^>]*shape="cylinder"/);
    expect(source).toMatch(/id="e" [^>]*shape="diamond"/);
    expect(source).toMatch(/<Box id="f" [^>]*label="Hex" \/>/);
    const arrows = source.split('\n').filter((l) => l.includes('<Arrow'));
    expect(arrows[0]).toMatch(/head="none"/);
    expect(arrows[1]).toMatch(/ dashed/);
    expect(arrows[2]).toMatch(/tone="accent"/);
    expect(arrows[3]).toMatch(/head="both"/);
    expect(arrows[4]).not.toMatch(/head=|dashed|tone=/);
  });

  it('sanitises ids and keeps them unique', () => {
    const { source } = mermaidToModule(`graph TD
      1 --> e1
      e1 -->|x| A-b
      A_b -->|y| é.z`);
    const ids = [...source.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z][\w.-]*$/);
    expect(ids).toContain('n1');
    expect(ids).toContain('e1');
    expect(ids).toContain('A-b');
    expect(ids).toContain('e.z');
    // Edge ids skip the taken "e1".
    expect(ids).toContain('e2');
    expect(validate(source).issues).toEqual([]);
  });

  it('writes awkward words as expressions that round-trip through setLabel', () => {
    const { source } = mermaidToModule(
      'graph TD\nA["Say #quot;hi#quot;"] --> B["One<br>Two"]\nC[Fish #amp; chips {x}]',
    );
    expect(source).toContain('label={"Say \\"hi\\""}');
    expect(source).toContain('label={"One\\nTwo"}');
    expect(listLabels(source).map((l) => l.text)).toEqual([
      'Say "hi"',
      'One\nTwo',
      'Fish & chips {x}',
    ]);
    expect(build(source).ok).toBe(true);
  });

  it('edits a label in place with setLabel and still builds', () => {
    const { source } = mermaidToModule(fixtures.find((f) => f.name === 'decision.mmd')!.text);
    const edited = setLabel(setLabel(source, 'review', 'Looks good?'), 'e1', 'Approved');
    const b = build(edited);
    expect(b.ok).toBe(true);
    const labels = Object.fromEntries(b.labels.map((l) => [l.id, l.text.replace(/\s+/g, ' ')]));
    expect(labels.review).toBe('Looks good?');
    expect(labels.e1).toBe('Approved');
    expect(edited.split('\n').length).toBe(source.split('\n').length);
  });

  it('turns subgraphs into groups, nested ones inside their parents', () => {
    const l = layoutMermaid(fixtures.find((f) => f.name === 'nested.mmd')!.text);
    expect(l.groups.map((g) => g.id)).toEqual(['studio', 'mcp', 'web']);
    const outer = l.groups[0]!;
    for (const inner of l.groups.slice(1)) {
      expect(inner.x).toBeGreaterThan(outer.x);
      expect(inner.y).toBeGreaterThan(outer.y);
      expect(inner.x + inner.w).toBeLessThan(outer.x + outer.w);
      expect(inner.y + inner.h).toBeLessThan(outer.y + outer.h);
    }
    const inside = (id: string, g: (typeof l.groups)[number]) => {
      const b = l.boxes.find((x) => x.mermaidId === id)!;
      return b.x > g.x && b.y > g.y + 20 && b.x + b.w < g.x + g.w && b.y + b.h < g.y + g.h;
    };
    expect(inside('tools', l.groups[1]!)).toBe(true);
    expect(inside('http', l.groups[2]!)).toBe(true);
    expect(inside('file', outer)).toBe(true);
    expect(inside('claude', outer)).toBe(false);
  });

  it('fits a wide left-to-right chart into 720px', () => {
    const text = `flowchart LR
      a[Collect requirements] --> b[Write the design doc] --> c[Review with the team]
      c --> d[Build the first slice] --> e[Test with five people] --> f[Ship to everyone]
      f --> g[Measure adoption]`;
    const l = layoutMermaid(text);
    expect(Math.max(...l.boxes.map((b) => b.x + b.w))).toBeLessThanOrEqual(720 - 8);
    expect(l.size).toBeGreaterThanOrEqual(11);
    expect(l.warnings.join('\n')).toMatch(/top to bottom/);
    const { source } = mermaidToModule(text);
    const b = build(source);
    expect(b.ok).toBe(true);
    checkGeometry(l, b.svg);
  });

  it('keeps a short left-to-right chart left to right', () => {
    const l = layoutMermaid('flowchart LR\nA --> B --> C');
    expect(l.direction).toBe('LR');
    const ys = l.boxes.map((b) => b.y);
    expect(new Set(ys).size).toBe(1);
    expect(l.arrows.every((a) => a.points.length === 2)).toBe(true);
  });

  it('draws bottom-to-top and right-to-left charts', () => {
    const bt = layoutMermaid('flowchart BT\nA --> B');
    const [a, b] = bt.boxes;
    expect(a!.y).toBeGreaterThan(b!.y);
    const rl = layoutMermaid('flowchart RL\nA --> B');
    expect(rl.boxes[0]!.x).toBeGreaterThan(rl.boxes[1]!.x);
    for (const text of [
      'flowchart BT\nA --> B -->|no| C --> A',
      'flowchart RL\nA -->|x| B --> C\nC --> A',
    ]) {
      const { source } = mermaidToModule(text);
      const built = build(source);
      expect(built.ok).toBe(true);
      checkGeometry(layoutMermaid(text), built.svg);
    }
  });

  it('draws self links, links to subgraphs and edges between subgraphs', () => {
    const text = `flowchart TD
      a --> a
      subgraph one [One]
        b --> c
      end
      subgraph two [Two]
        d
      end
      a --> one
      one --> two
      c --> d`;
    const { source, warnings } = mermaidToModule(text);
    expect(warnings).toEqual([]);
    const built = build(source);
    expect(built.ok).toBe(true);
    expect(source.match(/<Arrow/g)).toHaveLength(5);
  });

  it('never sets text below 11px', () => {
    const many = Array.from(
      { length: 14 },
      (_, i) => `root --> n${i}[Step number ${i} of many]`,
    ).join('\n');
    const l = layoutMermaid(`graph TD\n${many}`);
    expect(l.size).toBeGreaterThanOrEqual(11);
    expect(mermaidToModule(`graph TD\n${many}`).source).not.toMatch(/size=\{(?:10|9|8)\}/);
  });
});

describe('renderMermaid', () => {
  it('converts and builds with the runner given', () => {
    const r = renderMermaid('graph LR\nA[Start] --> B[End]\nstyle A fill:#f00', vmRunner);
    expect(r.ok).toBe(true);
    expect(r.svg).toMatch(/^<svg/);
    expect(r.source).toContain('<Box id="A"');
    expect(r.issues).toEqual([]);
    expect(r.warnings).toHaveLength(1);
  });

  it('reports a diagram that is not a flowchart as an issue', () => {
    const r = renderMermaid('sequenceDiagram\nA->>B: hi', vmRunner);
    expect(r.ok).toBe(false);
    expect(r.source).toBe('');
    expect(r.issues[0]).toMatchObject({ code: 'mermaid', line: 1 });
    expect(r.issues[0]!.message).toMatch(/sequenceDiagram/);
  });

  it('resolves tokens for a standalone file when asked', () => {
    const r = renderMermaid('graph TD\nA --> B', vmRunner, { tokens: 'dark' });
    expect(r.ok).toBe(true);
    expect(r.svg).not.toContain('var(--dc-diagram');
  });
});
