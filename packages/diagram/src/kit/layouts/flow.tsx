import dagre from '@dagrejs/dagre';
import { useDiagram } from '../context.js';
import type { Point } from '../geometry.js';
import { Arrow, Box, InFrame, Label, round, type Tone } from '../shapes.js';
import { token } from '../../tokens.js';
import {
  idMap,
  idOf,
  placeArea,
  sizeText,
  SMALL,
  snap,
  str,
  uniqueIds,
  type Placement,
} from './common.js';
import { nodeSize, type NodeShape } from './nodes.js';

export interface FlowNode {
  id: string;
  label: string;
  note?: string;
  tone?: Tone;
  shape?: NodeShape;
}

export interface FlowEdge {
  from: string;
  to: string;
  /** Needed for a label, and for a comment to attach to the connector by a fixed name. */
  id?: string;
  label?: string;
  dashed?: boolean;
}

export type FlowDirection = 'right' | 'down';

export interface FlowLayoutOptions {
  direction?: FlowDirection;
  /** The width to fit in. */
  width?: number;
  /** The widest a box may grow before its label wraps. */
  maxNodeWidth?: number;
}

export interface PlacedNode extends FlowNode {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacedEdge {
  /** The connector's anchor: the edge's id, or `<from>-<to>`. */
  id: string;
  from: string;
  to: string;
  points: Point[];
  label?: { text: string; x: number; y: number; w: number; h: number };
  dashed: boolean;
}

export interface FlowLayout {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  width: number;
  height: number;
  /** The direction drawn: the one asked for, unless only the other fits the width. */
  direction: FlowDirection;
  /** Below 1 when even the narrowest layout is wider than the space and the drawing is scaled. */
  scale: number;
}

const LABEL_WRAP = 128;

/**
 * Lay out a flow: dagre ranks and orders the boxes, then every connector is routed as right-angled
 * elbows through the gaps between ranks, on its own channel, passing through its label's slot.
 */
export function layoutFlow(
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
  opts: FlowLayoutOptions = {},
): FlowLayout {
  const want = opts.direction ?? 'right';
  const avail = opts.width ?? Infinity;
  const list = uniqueIds(nodes.map((n, i) => ({ ...n, id: idOf(n, `node-${i + 1}`) })));
  if (list.length === 0)
    return { nodes: [], edges: [], width: 0, height: 0, direction: want, scale: 1 };
  const ref = idMap(nodes, list);
  const links = edges
    .map((e) => ({ ...e, from: ref.get(String(e.from)) ?? '', to: ref.get(String(e.to)) ?? '' }))
    .filter((e) => e.from && e.to && e.from !== e.to);

  const top = opts.maxNodeWidth ?? (want === 'right' ? 176 : 192);
  // Try roomy first, then tighter spacing, then narrower boxes, then the other direction.
  const tries: [number, boolean][] = [
    [top, false],
    [top, true],
    ...[152, 128, 112, 96].filter((m) => m < top).map((m) => [m, true] as [number, boolean]),
  ];
  const other: FlowDirection = want === 'right' ? 'down' : 'right';
  let narrowest: FlowLayout | undefined;
  for (const dir of [want, other]) {
    for (const [maxW, tight] of tries) {
      const l = run(list, links, dir, maxW, tight);
      if (l.width <= avail) return l;
      if (dir === want && (!narrowest || l.width < narrowest.width)) narrowest = l;
    }
  }
  const l = narrowest!;
  return { ...l, scale: avail / l.width };
}

interface DNode {
  x: number;
  y: number;
  width: number;
  height: number;
  rank?: number;
}

function run(
  list: FlowNode[],
  links: FlowEdge[],
  dir: FlowDirection,
  maxW: number,
  tight: boolean,
): FlowLayout {
  const right = dir === 'right';
  const g = new dagre.graphlib.Graph({ multigraph: true });
  const hasLabels = links.some((e) => e.label);
  g.setGraph({
    rankdir: right ? 'LR' : 'TB',
    nodesep: tight ? 16 : right ? 24 : 32,
    ranksep: tight ? (maxW <= 128 ? 32 : 40) : hasLabels ? 56 : 64,
    edgesep: 16,
    marginx: 0,
    marginy: 0,
  });
  g.setDefaultEdgeLabel(() => ({}));
  const sizes = new Map<string, { w: number; h: number }>();
  for (const n of list) {
    const s = nodeSize(str(n.label), n.note, n.shape, maxW, right ? 96 : 104);
    sizes.set(n.id, s);
    g.setNode(n.id, { width: s.w, height: s.h });
  }
  const labelSizes: (ReturnType<typeof sizeText> | undefined)[] = [];
  links.forEach((e, i) => {
    const t = e.label ? sizeText(str(e.label), LABEL_WRAP, SMALL, 400) : undefined;
    labelSizes.push(t);
    g.setEdge(
      e.from,
      e.to,
      t
        ? { width: Math.ceil(t.width) + 12, height: t.height + 8, labelpos: 'c' }
        : { width: 0, height: 0 },
      `e${i}`,
    );
  });
  dagre.layout(g);

  const node = (id: string) => g.node(id) as unknown as DNode;
  // Main axis runs along the flow (x for right, y for down); cross is the other one.
  const main = (p: { x: number; y: number }) => (right ? p.x : p.y);
  const cross = (p: { x: number; y: number }) => (right ? p.y : p.x);
  const half = (n: DNode) => (right ? n.width : n.height) / 2;

  const rankCoord = new Map<number, number>();
  const rankExt = new Map<number, number>();
  const ext = (r: number, e: number) => rankExt.set(r, Math.max(rankExt.get(r) ?? 0, e));
  for (const n of list) {
    const d = node(n.id);
    rankCoord.set(d.rank!, main(d));
    ext(d.rank!, half(d));
  }

  interface Station {
    rank: number;
    c: number;
    node?: string;
    label?: number;
  }
  const paths: Station[][] = [];
  const labelAt: ({ x: number; y: number } | undefined)[] = [];
  links.forEach((e, i) => {
    const s = node(e.from);
    const t = node(e.to);
    const d = g.edge({ v: e.from, w: e.to, name: `e${i}` }) as {
      points?: { x: number; y: number }[];
      x?: number;
      y?: number;
    };
    const inner = (d.points ?? []).slice(1, -1);
    const span = t.rank! - s.rank!;
    const sign = Math.sign(span) || 1;
    const st: Station[] = [{ rank: s.rank!, c: cross(s), node: e.from }];
    if (inner.length === Math.abs(span) - 1) {
      // Find the label's slot: the inner point nearest to the label centre.
      let li = -1;
      if (labelSizes[i] && d.x !== undefined && d.y !== undefined) {
        let best = Infinity;
        inner.forEach((p, k) => {
          const dd = Math.abs(main(p) - main(d as { x: number; y: number }));
          if (dd < best) {
            best = dd;
            li = k;
          }
        });
      }
      inner.forEach((p, k) => {
        const rank = s.rank! + sign * (k + 1);
        if (!rankCoord.has(rank)) rankCoord.set(rank, main(p));
        const isLabel = k === li;
        if (isLabel) {
          const ls = labelSizes[i]!;
          ext(rank, (right ? Math.ceil(ls.width) + 12 : ls.height + 8) / 2);
        }
        st.push({
          rank,
          c: isLabel ? cross(d as { x: number; y: number }) : cross(p),
          ...(isLabel ? { label: i } : {}),
        });
      });
    }
    st.push({ rank: t.rank!, c: cross(t), node: e.to });
    paths.push(st);
  });
  // Ranks with boxes or labels in them. A connector's bend points in other ranks (which dagre adds
  // when labels double the ranks) carry nothing, so they are dropped to avoid needless jogs.
  const occupied = new Set<number>();
  for (const n of list) occupied.add(node(n.id).rank!);
  for (const st of paths) for (const x of st) if (x.label !== undefined) occupied.add(x.rank);
  paths.forEach((raw, i) => {
    const st = raw.filter((x) => x.node || x.label !== undefined || occupied.has(x.rank));
    // Straighten small wobbles so a connector does not jog by a few pixels.
    for (let k = 1; k < st.length - 1; k++)
      if (Math.abs(st[k]!.c - st[k - 1]!.c) < 8) st[k]!.c = st[k - 1]!.c;
    for (let k = st.length - 2; k > 0; k--)
      if (Math.abs(st[k]!.c - st[k + 1]!.c) < 8) st[k]!.c = st[k + 1]!.c;
    paths[i] = st;
    const lk = st.findIndex((x) => x.label === i);
    labelAt.push(
      lk >= 0
        ? right
          ? { x: rankCoord.get(st[lk]!.rank)!, y: st[lk]!.c }
          : { x: st[lk]!.c, y: rankCoord.get(st[lk]!.rank)! }
        : undefined,
    );
  });

  // Channels: every jog from one rank to the next gets its own lane in the gap between them;
  // jogs that leave the same box share one, so a fan-out reads as a single bracket.
  interface Jog {
    gap: string;
    key: string;
    from: number;
    to: number;
    forward: boolean;
  }
  const jogs: Jog[][] = paths.map((st, i) => {
    const out: Jog[] = [];
    for (let k = 0; k < st.length - 1; k++) {
      const a = st[k]!;
      const b = st[k + 1]!;
      if (Math.abs(a.c - b.c) < 0.5) continue;
      const forward = b.rank > a.rank;
      out.push({
        gap: `${Math.min(a.rank, b.rank)}|${Math.max(a.rank, b.rank)}`,
        key: a.node ? `n:${a.node}:${forward}:${!!links[i]!.dashed}` : `e:${i}:${k}`,
        from: a.c,
        to: b.c,
        forward,
      });
    }
    return out;
  });
  const channel = new Map<string, number>();
  const byGap = new Map<string, Map<string, Jog>>();
  for (const js of jogs)
    for (const j of js) {
      const m = byGap.get(j.gap) ?? new Map<string, Jog>();
      if (!m.has(j.key)) m.set(j.key, j);
      byGap.set(j.gap, m);
    }
  for (const [gapRank, m] of byGap) {
    const [lo, hi] = gapRank.split('|').map(Number) as [number, number];
    const a = rankCoord.get(lo)! + (rankExt.get(lo) ?? 0);
    const b = rankCoord.get(hi)! - (rankExt.get(hi) ?? 0);
    // Order lanes so jogs in the same gap do not cross each other where they can avoid it.
    const ordered = [...m.entries()].sort(([, p], [, q]) => sortKey(p) - sortKey(q));
    const n = ordered.length;
    const step = n > 1 ? Math.min(16, Math.max(4, (b - a - 24) / (n - 1))) : 0;
    const mid = (a + b) / 2;
    ordered.forEach(([key], k) => {
      channel.set(`${gapRank}|${key}`, Math.round(mid + (k - (n - 1) / 2) * step));
    });
  }

  const pt = (m: number, c: number): Point => (right ? [m, c] : [c, m]);
  const placedEdges: PlacedEdge[] = [];
  paths.forEach((st, i) => {
    const e = links[i]!;
    const s = node(e.from);
    const t = node(e.to);
    const sign = Math.sign(t.rank! - s.rank!) || 1;
    const pts: Point[] = [pt(main(s) + sign * half(s), cross(s))];
    let ji = 0;
    for (let k = 0; k < st.length - 1; k++) {
      const a = st[k]!;
      const b = st[k + 1]!;
      if (Math.abs(a.c - b.c) < 0.5) continue;
      const j = jogs[i]![ji++]!;
      const m = channel.get(`${j.gap}|${j.key}`)!;
      pts.push(pt(m, a.c), pt(m, b.c));
    }
    pts.push(pt(main(t) - sign * half(t), cross(t)));
    const at = labelAt[i];
    const ls = labelSizes[i];
    placedEdges.push({
      id: e.id ?? `${e.from}-${e.to}`,
      from: e.from,
      to: e.to,
      points: simplify(pts),
      dashed: !!e.dashed,
      ...(ls && at
        ? { label: { text: str(e.label), x: at.x, y: at.y, w: ls.width, h: ls.height } }
        : ls
          ? { label: { text: str(e.label), ...midpoint(pts), w: ls.width, h: ls.height } }
          : {}),
    });
  });

  // Normalise to the origin.
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const grow = (x: number, y: number) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  const placed: PlacedNode[] = list.map((n) => {
    const d = node(n.id);
    const s = sizes.get(n.id)!;
    const x = Math.round(d.x - s.w / 2);
    const y = Math.round(d.y - s.h / 2);
    grow(x, y);
    grow(x + s.w, y + s.h);
    return { ...n, x, y, w: s.w, h: s.h };
  });
  for (const e of placedEdges) {
    for (const p of e.points) grow(p[0], p[1]);
    if (e.label) {
      grow(e.label.x - e.label.w / 2 - 4, e.label.y - e.label.h / 2 - 2);
      grow(e.label.x + e.label.w / 2 + 4, e.label.y + e.label.h / 2 + 2);
    }
  }
  const dx = -x0;
  const dy = -y0;
  return {
    nodes: placed.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })),
    // Edge ids are checked against the node ids too: an edge's `<id>.label` must not meet a node's.
    edges: uniqueIds(placedEdges, new Set(list.map((n) => n.id))).map((e) => ({
      ...e,
      points: e.points.map((p) => [round(p[0] + dx), round(p[1] + dy)] as Point),
      ...(e.label ? { label: { ...e.label, x: e.label.x + dx, y: e.label.y + dy } } : {}),
    })),
    width: Math.ceil(x1 - x0),
    height: Math.ceil(y1 - y0),
    direction: dir,
    scale: 1,
  };
}

function sortKey(j: { from: number; to: number; forward: boolean }): number {
  // Jogs moving towards larger cross values take later lanes when they start earlier on the cross
  // axis, and the reverse for jogs moving the other way; that keeps lanes from crossing.
  const down = j.to > j.from;
  const k = down ? -j.from : j.from;
  return (j.forward ? k : -k) + (down ? 0 : 1e6);
}

/** Drop repeated and collinear points. */
function simplify(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5) continue;
    const prev = out[out.length - 2];
    if (
      prev &&
      last &&
      ((Math.abs(prev[0] - last[0]) < 0.5 && Math.abs(last[0] - p[0]) < 0.5) ||
        (Math.abs(prev[1] - last[1]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5))
    )
      out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

function midpoint(pts: Point[]): { x: number; y: number } {
  let best = 0;
  let at: Point = pts[0]!;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > best) {
      best = l;
      at = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
  }
  return { x: at[0], y: at[1] };
}

export interface FlowProps extends Placement, FlowLayoutOptions {
  nodes: readonly FlowNode[];
  edges?: readonly FlowEdge[];
}

/** A flow of boxes and connectors, laid out in ranks from data. */
export function Flow({ nodes, edges = [], direction, maxNodeWidth, ...place }: FlowProps) {
  const env = useDiagram();
  const area = placeArea(place, env.width, env.inFrame);
  const l = layoutFlow(nodes ?? [], edges ?? [], {
    width: area.w,
    ...(direction ? { direction } : {}),
    ...(maxNodeWidth ? { maxNodeWidth } : {}),
  });
  const s = l.scale;
  const h = Math.ceil(l.height * s);
  const ox = snap(area.x + Math.max(0, (area.w - l.width * s) / 2));
  const title = place.title ?? 'Flow diagram';
  const body = (
    <>
      {l.edges.map((e) => (
        <Arrow key={e.id} id={e.id} points={e.points} dashed={e.dashed} />
      ))}
      {l.edges.map((e) =>
        e.label ? (
          <g key={`${e.id}.label`}>
            <rect
              x={round(e.label.x - e.label.w / 2 - 4)}
              y={round(e.label.y - e.label.h / 2 - 1)}
              width={round(e.label.w + 8)}
              height={round(e.label.h + 2)}
              rx={4}
              fill={token('page')}
            />
            <Label
              id={e.id}
              x={e.label.x}
              y={e.label.y}
              width={LABEL_WRAP}
              size={SMALL}
              align="middle"
              valign="middle"
              ink="muted"
              halo
            >
              {e.label.text}
            </Label>
          </g>
        ) : null,
      )}
      {l.nodes.map((n) => (
        <Box
          key={n.id}
          id={n.id}
          x={n.x}
          y={n.y}
          w={n.w}
          h={n.h}
          label={str(n.label)}
          {...(n.note ? { note: n.note } : {})}
          {...(n.tone !== undefined ? { tone: n.tone } : {})}
          {...(n.shape ? { shape: n.shape } : {})}
        />
      ))}
    </>
  );
  return (
    <InFrame height={area.frameHeight(h)} title={title}>
      <g
        data-layout="flow"
        transform={
          s < 1 ? `translate(${ox} ${area.y}) scale(${round(s)})` : `translate(${ox} ${area.y})`
        }
      >
        {body}
      </g>
    </InFrame>
  );
}
