import { useDiagram } from '../context.js';
import { roundedPath, type Point } from '../geometry.js';
import { Box, InFrame, round, type Tone } from '../shapes.js';
import { token } from '../../tokens.js';
import { idOf, placeArea, snap, str, type Placement } from './common.js';
import { nodeSize } from './nodes.js';

export interface TreeNode {
  id: string;
  label: string;
  note?: string;
  tone?: Tone;
  children?: readonly TreeNode[];
}

export type TreeDirection = 'down' | 'right';

export interface PlacedTreeNode {
  id: string;
  label: string;
  note?: string;
  tone?: Tone;
  depth: number;
  parent?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TreeLink {
  /** `<parent>-<child>`: the connector's anchor. */
  id: string;
  from: string;
  to: string;
  points: Point[];
}

export interface TreeLayout {
  nodes: PlacedTreeNode[];
  links: TreeLink[];
  width: number;
  height: number;
  direction: TreeDirection;
  scale: number;
}

export interface TreeLayoutOptions {
  direction?: TreeDirection;
  width?: number;
  maxNodeWidth?: number;
}

interface Flat {
  node: TreeNode;
  id: string;
  depth: number;
  parent?: Flat;
  kids: Flat[];
  w: number;
  h: number;
  /** Extent of the subtree along the sibling axis. */
  span: number;
  /** Position along the sibling axis (top-left of the node), and along the depth axis. */
  s: number;
  d: number;
}

const MAX_NODES = 400;
const MAX_DEPTH = 24;

/**
 * Lay out a tree tidily: each subtree takes the room its widest level needs, parents sit centred
 * over their children, and every level shares one row (down) or one column (right).
 */
export function layoutTree(root: TreeNode | undefined, opts: TreeLayoutOptions = {}): TreeLayout {
  const want = opts.direction ?? 'down';
  if (!root) return { nodes: [], links: [], width: 0, height: 0, direction: want, scale: 1 };
  const avail = opts.width ?? Infinity;
  const top = opts.maxNodeWidth ?? (want === 'down' ? 160 : 192);
  const widths = [top, ...[136, 112, 96, 80].filter((m) => m < top)];
  const other: TreeDirection = want === 'down' ? 'right' : 'down';
  let narrowest: TreeLayout | undefined;
  for (const dir of [want, other]) {
    for (const [i, maxW] of widths.entries()) {
      const l = run(root, dir, maxW, i > 0);
      if (l.width <= avail) return l;
      if (dir === want && (!narrowest || l.width < narrowest.width)) narrowest = l;
    }
  }
  return { ...narrowest!, scale: avail / narrowest!.width };
}

function run(root: TreeNode, dir: TreeDirection, maxW: number, tight: boolean): TreeLayout {
  const down = dir === 'down';
  const seen = new Set<string>();
  let count = 0;
  const flat: Flat[] = [];
  const build = (n: TreeNode, depth: number, parent?: Flat): Flat => {
    let id = idOf(n, `node-${count + 1}`);
    while (seen.has(id)) id = `${id}-${count + 1}`;
    seen.add(id);
    count++;
    const size = nodeSize(str(n.label), n.note, 'rect', maxW, down ? 80 : 96);
    const f: Flat = {
      node: n,
      id,
      depth,
      ...(parent ? { parent } : {}),
      kids: [],
      w: size.w,
      h: size.h,
      span: 0,
      s: 0,
      d: 0,
    };
    flat.push(f);
    for (const c of n.children ?? []) {
      if (count >= MAX_NODES || depth + 1 > MAX_DEPTH || !c) break;
      f.kids.push(build(c, depth + 1, f));
    }
    return f;
  };
  const r = build(root, 0);

  // Every level shares one depth extent: one row height (down) or one column width (right).
  const levels = Math.max(...flat.map((f) => f.depth)) + 1;
  const depthExt = Array.from({ length: levels }, () => 0);
  for (const f of flat) depthExt[f.depth] = Math.max(depthExt[f.depth]!, down ? f.h : f.w);
  if (!down) for (const f of flat) f.w = depthExt[f.depth]!;
  const sib = (f: Flat) => (down ? f.w : f.h);
  const gap = down ? (tight ? 12 : 16) : 12;
  const levelGap = down ? 48 : tight ? 40 : 48;

  const measure = (f: Flat): number => {
    const kids = f.kids.map(measure);
    const kidSpan = kids.reduce((a, b) => a + b, 0) + gap * Math.max(0, kids.length - 1);
    f.span = Math.max(sib(f), kidSpan);
    return f.span;
  };
  measure(r);
  const depthStart: number[] = [];
  let acc = 0;
  for (let i = 0; i < levels; i++) {
    depthStart.push(acc);
    acc += depthExt[i]! + levelGap;
  }
  const place = (f: Flat, start: number) => {
    const kidSpan = f.kids.reduce((a, k) => a + k.span, 0) + gap * Math.max(0, f.kids.length - 1);
    let at = start + (f.span - kidSpan) / 2;
    for (const k of f.kids) {
      place(k, at);
      at += k.span + gap;
    }
    if (f.kids.length) {
      // Centre the parent over its first and last child.
      const a = f.kids[0]!;
      const b = f.kids[f.kids.length - 1]!;
      const mid = (a.s + sib(a) / 2 + b.s + sib(b) / 2) / 2;
      f.s = Math.round(mid - sib(f) / 2);
    } else f.s = Math.round(start + (f.span - sib(f)) / 2);
    // Centre each node within its level's extent.
    f.d = depthStart[f.depth]! + Math.round((depthExt[f.depth]! - (down ? f.h : f.w)) / 2);
  };
  place(r, 0);

  const nodes: PlacedTreeNode[] = flat.map((f) => ({
    id: f.id,
    label: str(f.node.label),
    ...(f.node.note ? { note: f.node.note } : {}),
    ...(f.node.tone !== undefined
      ? { tone: f.node.tone }
      : f.depth === 0
        ? { tone: 'accent' as Tone }
        : {}),
    depth: f.depth,
    ...(f.parent ? { parent: f.parent.id } : {}),
    x: down ? f.s : f.d,
    y: down ? f.d : f.s,
    w: f.w,
    h: f.h,
  }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links: TreeLink[] = [];
  for (const f of flat) {
    if (!f.parent) continue;
    const p = byId.get(f.parent.id)!;
    const c = byId.get(f.id)!;
    const busAt =
      depthStart[f.parent.depth]! + depthExt[f.parent.depth]! + Math.round(levelGap / 2);
    const pts: Point[] = down
      ? [
          [p.x + p.w / 2, p.y + p.h],
          [p.x + p.w / 2, busAt],
          [c.x + c.w / 2, busAt],
          [c.x + c.w / 2, c.y],
        ]
      : [
          [p.x + p.w, p.y + p.h / 2],
          [busAt, p.y + p.h / 2],
          [busAt, c.y + c.h / 2],
          [c.x, c.y + c.h / 2],
        ];
    links.push({ id: `${p.id}-${c.id}`, from: p.id, to: c.id, points: dedupe(pts) });
  }
  const width = Math.max(...nodes.map((n) => n.x + n.w));
  const height = Math.max(...nodes.map((n) => n.y + n.h));
  return { nodes, links, width, height, direction: dir, scale: 1 };
}

function dedupe(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const l = out[out.length - 1];
    if (l && Math.abs(l[0] - p[0]) < 0.5 && Math.abs(l[1] - p[1]) < 0.5) continue;
    out.push(p);
  }
  // A straight run: keep only its ends.
  if (out.length === 4 && Math.abs(out[0]![0] - out[3]![0]) < 0.5) return [out[0]!, out[3]!];
  if (out.length === 4 && Math.abs(out[0]![1] - out[3]![1]) < 0.5) return [out[0]!, out[3]!];
  return out;
}

export interface TreeProps extends Placement, TreeLayoutOptions {
  root: TreeNode;
}

/** A hierarchy drawn as a tidy tree with elbow connectors, top-down or left to right. */
export function Tree({ root, direction, maxNodeWidth, ...place }: TreeProps) {
  const env = useDiagram();
  const area = placeArea(place, env.width, env.inFrame);
  const l = layoutTree(root, {
    width: area.w,
    ...(direction ? { direction } : {}),
    ...(maxNodeWidth ? { maxNodeWidth } : {}),
  });
  const s = l.scale;
  const ox = snap(area.x + Math.max(0, (area.w - l.width * s) / 2));
  return (
    <InFrame height={area.frameHeight(Math.ceil(l.height * s))} title={place.title ?? 'Tree'}>
      <g
        data-layout="tree"
        transform={
          s < 1 ? `translate(${ox} ${area.y}) scale(${round(s)})` : `translate(${ox} ${area.y})`
        }
      >
        {l.links.map((k) => (
          <path
            key={k.id}
            data-anchor={k.id}
            d={roundedPath(
              k.points.map((p) => [Math.round(p[0]) + 0.5, Math.round(p[1]) + 0.5] as Point),
              6,
            )}
            fill="none"
            stroke={token('line-strong')}
            strokeWidth={1}
          />
        ))}
        {l.nodes.map((n) => (
          <Box
            key={n.id}
            id={n.id}
            x={n.x}
            y={n.y}
            w={n.w}
            h={n.h}
            label={n.label}
            {...(n.note ? { note: n.note } : {})}
            {...(n.tone !== undefined ? { tone: n.tone } : {})}
          />
        ))}
      </g>
    </InFrame>
  );
}
