import { useDiagram } from '../context.js';
import type { Point, Rect, Side } from '../geometry.js';
import { Arrow, Box, Group, InFrame, Label, type Tone } from '../shapes.js';
import { token } from '../../tokens.js';
import {
  GAP,
  grid,
  idMap,
  idOf,
  labelRect,
  overlaps,
  PAD,
  placeArea,
  sizeText,
  SMALL,
  str,
  uniqueIds,
  type Placement,
} from './common.js';
import { nodeSize, type NodeShape } from './nodes.js';
import { routeAll } from './router.js';

export interface ArchitectureItem {
  id: string;
  label: string;
  note?: string;
  tone?: Tone;
  shape?: NodeShape;
}

export interface ArchitectureTier {
  id: string;
  label: string;
  items: readonly ArchitectureItem[];
  tone?: Tone;
}

export interface ArchitectureLink {
  from: string;
  to: string;
  id?: string;
  label?: string;
  dashed?: boolean;
}

export type ArchitectureDirection = 'columns' | 'rows';

export interface ArchitectureLayoutOptions {
  /** Tiers side by side (`columns`) or stacked (`rows`). Defaults to columns when they fit. */
  direction?: ArchitectureDirection;
  width?: number;
}

export interface PlacedTier {
  id: string;
  label: string;
  tone?: Tone;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Where the tier's title sits and the width it wraps to. */
  title: { x: number; y: number; width: number };
}

export interface PlacedItem extends ArchitectureItem {
  tier: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacedLink {
  id: string;
  from: string;
  to: string;
  points: Point[];
  dashed: boolean;
  label?: { text: string; x: number; y: number };
}

export interface ArchitectureLayout {
  tiers: PlacedTier[];
  items: PlacedItem[];
  links: PlacedLink[];
  width: number;
  height: number;
  direction: ArchitectureDirection;
}

const LINK_WRAP = 96;
const ITEM_GAP = 16;

/**
 * Lay out an architecture: each tier is a group holding its items, the tiers sit side by side or
 * stacked, and links between items are routed at right angles around everything else.
 */
export function layoutArchitecture(
  tiersIn: readonly ArchitectureTier[],
  linksIn: readonly ArchitectureLink[] = [],
  opts: ArchitectureLayoutOptions = {},
): ArchitectureLayout {
  const W = Math.max(160, opts.width ?? 720);
  const idsTaken = new Set<string>();
  const tiers = uniqueIds(
    (tiersIn ?? []).map((t, i) => ({ ...t, id: idOf(t, `tier-${i + 1}`) })),
    idsTaken,
  );
  const empty = { tiers: [], items: [], links: [], width: W, height: 0 };
  if (!tiers.length) return { ...empty, direction: opts.direction ?? 'columns' };
  const allItems = uniqueIds(
    tiers.flatMap((t, ti) =>
      (t.items ?? []).map((it, i) => ({
        ...it,
        id: idOf(it, `${t.id}-item-${i + 1}`),
        tier: t.id,
        ti,
      })),
    ),
    idsTaken,
  );
  const ref = idMap(
    tiers.flatMap((t) => t.items ?? []),
    allItems,
  );
  const links = (linksIn ?? [])
    .map((l) => ({ ...l, from: ref.get(String(l.from)) ?? '', to: ref.get(String(l.to)) ?? '' }))
    .filter((l) => l.from && l.to && l.from !== l.to);
  const labelW = Math.max(
    0,
    ...links.map((l) => (l.label ? sizeText(str(l.label), LINK_WRAP, SMALL, 400).width : 0)),
  );
  const n = tiers.length;
  const colGutter = Math.max(48, labelW ? grid(labelW + 32) : 0);
  const colW = (W - colGutter * (n - 1)) / n;
  const direction = opts.direction ?? (colW >= 136 ? 'columns' : 'rows');

  const placedTiers: PlacedTier[] = [];
  const placedItems: PlacedItem[] = [];
  const titleOf = (t: ArchitectureTier, w: number) =>
    sizeText(str(t.label), Math.max(24, w - 28), SMALL, 600);

  if (direction === 'columns') {
    // Asked-for columns that cannot fit at 80px each share the width with no gutter to spare.
    const w = colW >= 80 ? Math.floor(colW) : Math.max(24, Math.floor((W - 8 * (n - 1)) / n));
    const gutter = n > 1 ? Math.max(0, (W - w * n) / (n - 1)) : 0;
    const head = Math.max(...tiers.map((t) => titleOf(t, w).height));
    // Items share rows across the tiers, so links between neighbours run straight.
    const perTier = tiers.map((_t, ti) => allItems.filter((i) => i.ti === ti));
    const rows = Math.max(0, ...perTier.map((p) => p.length));
    const rowH = Array.from({ length: rows }, (_v, r) =>
      Math.max(
        40,
        ...perTier.map((items) => {
          const it = items[r];
          return it ? nodeSize(str(it.label), it.note, it.shape, w - PAD * 2, w - PAD * 2).h : 0;
        }),
      ),
    );
    const top = 12 + head + 16;
    const cols = tiers.map((t, ti) => {
      const x = Math.round(ti * (w + gutter));
      let y = top;
      const placed = perTier[ti]!.map((it, r) => {
        const p: PlacedItem = { ...strip(it), x: x + PAD, y, w: w - PAD * 2, h: rowH[r]! };
        y += rowH[r]! + ITEM_GAP;
        return p;
      });
      return { t, x, placed };
    });
    const maxH = top + rowH.reduce((a, b) => a + b + ITEM_GAP, 0) - (rows ? ITEM_GAP : 0) + PAD;
    const h = grid(Math.max(maxH, 12 + head + 16 + 40 + PAD));
    for (const c of cols) {
      placedTiers.push({
        id: c.t.id,
        label: str(c.t.label),
        ...(c.t.tone !== undefined ? { tone: c.t.tone } : {}),
        x: c.x,
        y: 0,
        w,
        h,
        title: { x: c.x + 14, y: 12, width: w - 28 },
      });
      placedItems.push(...c.placed);
    }
  } else {
    const gutter = Math.max(40, labelW ? 48 : 40);
    // Leave a corridor down each side for links that have to go around a tier.
    const side = links.length ? 24 : 0;
    const GW = W - side * 2;
    let y = 0;
    for (const [ti, t] of tiers.entries()) {
      const items = allItems.filter((i) => i.ti === ti);
      const head = titleOf(t, GW).height;
      const inner = GW - PAD * 2;
      // As many per row as fit at a comfortable width, at most 6.
      const per = Math.max(
        1,
        Math.min(items.length || 1, 6, Math.floor((inner + GAP) / (112 + GAP))),
      );
      const iw = Math.min(200, Math.floor((inner - GAP * (per - 1)) / per));
      const rowW =
        iw * Math.min(per, items.length || 1) + GAP * (Math.min(per, items.length || 1) - 1);
      let top = y + 12 + head + 12;
      for (let r = 0; r * per < items.length; r++) {
        const row = items.slice(r * per, r * per + per);
        const hs = row.map((it) => nodeSize(str(it.label), it.note, it.shape, iw, iw).h);
        const rh = Math.max(...hs);
        const x0 = Math.round(side + (GW - rowW) / 2);
        row.forEach((it, k) => {
          placedItems.push({ ...strip(it), x: x0 + k * (iw + GAP), y: top, w: iw, h: rh });
        });
        top += rh + ITEM_GAP;
      }
      if (!items.length) top += 40 + ITEM_GAP;
      const h = grid(top - ITEM_GAP + PAD - y);
      placedTiers.push({
        id: t.id,
        label: str(t.label),
        ...(t.tone !== undefined ? { tone: t.tone } : {}),
        x: side,
        y,
        w: GW,
        h,
        title: { x: side + 14, y: y + 12, width: GW - 28 },
      });
      y += h + gutter;
    }
  }
  const height = Math.max(...placedTiers.map((t) => t.y + t.h));

  // Route links.
  const byId = new Map(placedItems.map((i) => [i.id, i]));
  const titleRects: Rect[] = placedTiers.map((t) =>
    labelRect(t.label, t.title.x, t.title.y, {
      width: t.title.width,
      size: SMALL,
      weight: 600,
      valign: 'top',
    }),
  );
  const direct: (Point[] | undefined)[] = links.map((l) => {
    const a = byId.get(l.from)!;
    const b = byId.get(l.to)!;
    // Neighbours in one stack join directly.
    const between = placedItems.filter((o) => o !== a && o !== b);
    if (a.tier === b.tier && a.x === b.x && a.w === b.w) {
      const [u, v] = a.y < b.y ? [a, b] : [b, a];
      const cx = a.x + a.w / 2;
      const blocked = between.some((o) => o.x === a.x && o.y > u.y && o.y < v.y);
      if (!blocked)
        return a === u
          ? [
              [cx, u.y + u.h],
              [cx, v.y],
            ]
          : [
              [cx, v.y],
              [cx, u.y + u.h],
            ];
    }
    if ((a.tier === b.tier || direction === 'columns') && a.y === b.y && a.h === b.h) {
      const [u, v] = a.x < b.x ? [a, b] : [b, a];
      const cy = a.y + a.h / 2;
      const blocked = between.some((o) => o.y === a.y && o.x > u.x && o.x < v.x);
      if (!blocked)
        return a === u
          ? [
              [u.x + u.w, cy],
              [v.x, cy],
            ]
          : [
              [v.x, cy],
              [u.x + u.w, cy],
            ];
    }
    return undefined;
  });
  // A link within one column goes round by whichever side its two items use less.
  const sameTierSides = (l: ArchitectureLink) => {
    const a = byId.get(l.from)!;
    const b = byId.get(l.to)!;
    if (direction !== 'columns' || a.tier !== b.tier || direct[links.indexOf(l)]) return {};
    let left = 0;
    let right = 0;
    for (const o of links) {
      if (o === l) continue;
      const ends = [byId.get(o.from)!, byId.get(o.to)!];
      for (const [p, q] of [ends, [ends[1]!, ends[0]!]] as [PlacedItem, PlacedItem][])
        if (p === a || p === b) {
          if (q.x < p.x) left++;
          else if (q.x > p.x) right++;
        }
    }
    const side: Side = left <= right ? 'left' : 'right';
    return { fromSides: [side], toSides: [side] };
  };
  const span = (l: ArchitectureLink) => {
    const a = byId.get(l.from)!;
    const b = byId.get(l.to)!;
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  };
  // Straight links first (kept as they are), then the rest, shortest first.
  const order = links
    .map((l, i) => ({ l, i }))
    .sort((p, q) => (direct[p.i] ? 0 : 1) - (direct[q.i] ? 0 : 1) || span(p.l) - span(q.l));
  const routed = routeAll(
    order.map(({ l, i }) => ({
      from: byId.get(l.from)!,
      to: byId.get(l.to)!,
      ...sameTierSides(l),
      style: l.dashed ? 'dashed' : 'solid',
      ...(direct[i] ? { fixed: direct[i] } : {}),
    })),
    {
      bounds: { x: 0, y: -24, w: W, h: height + 48 },
      obstacles: [...placedItems, ...titleRects],
      guides: placedTiers,
      clearance: 8,
      step: 8,
    },
  );
  order.forEach(({ i }, k) => (direct[i] = routed[k]));

  // Labels: on the longest straight run that does not cover a box, a title or another label.
  const taken: Rect[] = [...placedItems, ...titleRects];
  const placedLinks: PlacedLink[] = links.map((l, i) => {
    const points = direct[i]!;
    const base: PlacedLink = {
      id: l.id ?? `${l.from}-${l.to}`,
      from: l.from,
      to: l.to,
      points,
      dashed: !!l.dashed,
    };
    if (!l.label) return base;
    const text = str(l.label);
    const others = links.flatMap((_o, j) => (j === i ? [] : [direct[j]!]));
    const at = placeOnPath(points, text, taken, others, W);
    taken.push(
      labelRect(text, at[0], at[1], {
        width: LINK_WRAP,
        size: SMALL,
        align: 'middle',
        valign: 'middle',
      }),
    );
    return { ...base, label: { text, x: at[0], y: at[1] } };
  });

  // Routes may pass above or below the tiers; shift everything so the drawing starts at 0.
  let minY = 0;
  let maxY = height;
  for (const l of placedLinks) {
    for (const p of l.points) {
      minY = Math.min(minY, p[1]);
      maxY = Math.max(maxY, p[1]);
    }
    if (l.label) {
      const r = labelRect(l.label.text, l.label.x, l.label.y, {
        width: LINK_WRAP,
        size: SMALL,
        align: 'middle',
        valign: 'middle',
      });
      minY = Math.min(minY, r.y - 2);
      maxY = Math.max(maxY, r.y + r.h + 2);
    }
  }
  const dy = Math.ceil(-minY);
  return {
    tiers: placedTiers.map((t) => ({
      ...t,
      y: t.y + dy,
      title: { ...t.title, y: t.title.y + dy },
    })),
    items: placedItems.map((it) => ({ ...it, y: it.y + dy })),
    links: uniqueIds(placedLinks, idsTaken).map((l) => ({
      ...l,
      points: l.points.map((p) => [p[0], p[1] + dy] as Point),
      ...(l.label ? { label: { ...l.label, y: l.label.y + dy } } : {}),
    })),
    width: W,
    height: Math.ceil(maxY + dy),
    direction,
  };
}

/** A page-coloured ground under a link label, so the line does not show between its words. */
function LabelGround({ text, x, y }: { text: string; x: number; y: number }) {
  const r = labelRect(text, x, y, {
    width: LINK_WRAP,
    size: SMALL,
    align: 'middle',
    valign: 'middle',
  });
  return (
    <rect
      x={Math.round(r.x - 4)}
      y={Math.round(r.y - 1)}
      width={Math.round(r.w + 8)}
      height={Math.round(r.h + 2)}
      rx={4}
      fill={token('page')}
    />
  );
}

function strip<T extends { ti?: number }>(it: T): Omit<T, 'ti'> {
  const { ti: _ti, ...rest } = it;
  return rest;
}

function placeOnPath(
  points: Point[],
  text: string,
  taken: Rect[],
  others: Point[][],
  W: number,
): Point {
  const segs: { a: Point; b: Point; len: number; shared: boolean }[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const shared = others.some((o) => o.some((_p, k) => k > 0 && sameRun(a, b, o[k - 1]!, o[k]!)));
    segs.push({ a, b, len: Math.hypot(b[0] - a[0], b[1] - a[1]), shared });
  }
  // A label goes on a run only this link uses, the longest first.
  segs.sort((p, q) => Number(p.shared) - Number(q.shared) || q.len - p.len);
  let fallbackAt: Point | undefined;
  let fallbackInside: Point | undefined;
  for (const s of segs)
    for (const [t, side] of [0.5, 0.35, 0.65, 0.25, 0.75].flatMap((f) => [
      [f, 0],
      [f, 1],
      [f, -1],
    ])) {
      const on: Point = [s.a[0] + (s.b[0] - s.a[0]) * t!, s.a[1] + (s.b[1] - s.a[1]) * t!];
      // Beside a vertical run, when the label does not fit centred on it.
      const vertical = Math.abs(s.a[0] - s.b[0]) < 0.5;
      if (side && !vertical) continue;
      const half = side ? labelRect(text, 0, 0, { width: LINK_WRAP, size: SMALL }).w / 2 + 8 : 0;
      const at: Point = [on[0] + side! * half, on[1]];
      fallbackAt ??= at;
      const r = labelRect(text, at[0], at[1], {
        width: LINK_WRAP,
        size: SMALL,
        align: 'middle',
        valign: 'middle',
      });
      const inside = r.x >= 0 && r.x + r.w <= W;
      if (inside && !fallbackInside) fallbackInside = at;
      if (inside && !taken.some((o) => overlaps(o, r, 4))) return at;
    }
  if (fallbackInside) return fallbackInside;
  // Nowhere on the line keeps the label inside: pull it in from the edge.
  const at = fallbackAt ?? points[0] ?? [0, 0];
  const r = labelRect(text, at[0], at[1], {
    width: LINK_WRAP,
    size: SMALL,
    align: 'middle',
    valign: 'middle',
  });
  return [Math.min(Math.max(at[0], r.w / 2 + 4), W - r.w / 2 - 4), at[1]];
}

/** True when two axis-aligned segments lie on one line and overlap. */
function sameRun(a: Point, b: Point, c: Point, d: Point): boolean {
  const lo = (p: number, q: number) => Math.min(p, q);
  const hi = (p: number, q: number) => Math.max(p, q);
  if (Math.abs(a[1] - b[1]) < 0.5 && Math.abs(c[1] - d[1]) < 0.5 && Math.abs(a[1] - c[1]) < 4)
    return lo(a[0], b[0]) < hi(c[0], d[0]) - 1 && lo(c[0], d[0]) < hi(a[0], b[0]) - 1;
  if (Math.abs(a[0] - b[0]) < 0.5 && Math.abs(c[0] - d[0]) < 0.5 && Math.abs(a[0] - c[0]) < 4)
    return lo(a[1], b[1]) < hi(c[1], d[1]) - 1 && lo(c[1], d[1]) < hi(a[1], b[1]) - 1;
  return false;
}

export interface ArchitectureProps extends Placement, ArchitectureLayoutOptions {
  tiers: readonly ArchitectureTier[];
  links?: readonly ArchitectureLink[];
}

/** Tiers of components, each in its own group, with the links between them. */
export function Architecture({ tiers, links = [], direction, ...place }: ArchitectureProps) {
  const env = useDiagram();
  const area = placeArea(place, env.width, env.inFrame);
  const l = layoutArchitecture(tiers, links, {
    width: area.w,
    ...(direction ? { direction } : {}),
  });
  return (
    <InFrame height={area.frameHeight(l.height)} title={place.title ?? 'Architecture'}>
      <g data-layout="architecture" transform={`translate(${area.x} ${area.y})`}>
        {l.tiers.map((t) => (
          <Group
            key={t.id}
            id={t.id}
            x={t.x}
            y={t.y}
            w={t.w}
            h={t.h}
            {...(t.tone !== undefined ? { tone: t.tone } : {})}
          >
            <Label
              id={t.id}
              x={t.title.x}
              y={t.title.y}
              width={t.title.width}
              size={SMALL}
              weight={600}
              valign="top"
              ink="muted"
            >
              {t.label}
            </Label>
          </Group>
        ))}
        {l.links.map((k) => (
          <Arrow key={k.id} id={k.id} points={k.points} dashed={k.dashed} />
        ))}
        {l.items.map((it) => (
          <Box
            key={it.id}
            id={it.id}
            x={it.x}
            y={it.y}
            w={it.w}
            h={it.h}
            label={it.label}
            {...(it.note ? { note: it.note } : {})}
            {...(it.tone !== undefined ? { tone: it.tone } : {})}
            {...(it.shape ? { shape: it.shape } : {})}
          />
        ))}
        {l.links.map((k) =>
          k.label ? (
            <g key={`${k.id}.label`}>
              <LabelGround text={k.label.text} x={k.label.x} y={k.label.y} />
              <Label
                id={k.id}
                x={k.label.x}
                y={k.label.y}
                width={LINK_WRAP}
                size={SMALL}
                align="middle"
                valign="middle"
                ink="muted"
                halo
              >
                {k.label.text}
              </Label>
            </g>
          ) : null,
        )}
      </g>
    </InFrame>
  );
}
