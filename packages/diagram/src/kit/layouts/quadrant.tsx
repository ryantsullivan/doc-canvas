import { useDiagram } from '../context.js';
import type { Rect } from '../geometry.js';
import { Arrow, Dot, InFrame, Label } from '../shapes.js';
import { token } from '../../tokens.js';
import {
  clamp,
  contains,
  idOf,
  labelRect,
  NOTE,
  overlapArea,
  overlaps,
  placeArea,
  RADIUS,
  sizeText,
  SMALL,
  str,
  TITLE,
  uniqueIds,
  type Placement,
} from './common.js';

export interface QuadrantAxis {
  id: string;
  label: string;
}

export interface QuadrantCell {
  id: string;
  label: string;
  note?: string;
}

export interface QuadrantItem {
  id: string;
  label: string;
  /** 0 (left) to 1 (right). */
  x: number;
  /** 0 (bottom) to 1 (top). */
  y: number;
  /** Series colour of the dot, 1 to 8. */
  series?: number;
}

export interface QuadrantLayoutOptions {
  width?: number;
  /** Height of the plot as a share of its width. */
  aspect?: number;
}

type Align = 'start' | 'middle' | 'end';

export interface PlacedText {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  size: number;
  weight: 400 | 600;
  align: Align;
  valign: 'top' | 'middle' | 'bottom';
  ink: 'ink' | 'muted';
  rect: Rect;
  /** A thin line from the dot to a label placed further away. */
  leader?: [number, number, number, number];
}

export interface QuadrantLayout {
  plot: Rect;
  cells: (Rect & { id: string })[];
  axes: { x: [number, number, number, number]; y: [number, number, number, number] };
  texts: PlacedText[];
  dots: { id: string; x: number; y: number; series: number }[];
  width: number;
  height: number;
}

const ITEM_WRAP = 120;
const CELL_GAP = 8;

/**
 * Lay out a 2x2: four quadrants with their titles in the outer corners, axes along the left and
 * bottom, and each item a dot whose label takes the first nearby spot that is free.
 */
export function layoutQuadrant(
  xAxis: QuadrantAxis | undefined,
  yAxis: QuadrantAxis | undefined,
  quadrants: readonly QuadrantCell[],
  itemsIn: readonly QuadrantItem[],
  opts: QuadrantLayoutOptions = {},
): QuadrantLayout {
  const W = Math.max(200, opts.width ?? 720);
  const texts: PlacedText[] = [];
  const text = (t: Omit<PlacedText, 'rect'>) => {
    const rect = labelRect(t.text, t.x, t.y, {
      width: t.width,
      size: t.size,
      weight: t.weight,
      align: t.align,
      valign: t.valign,
    });
    const p = { ...t, rect };
    texts.push(p);
    return p;
  };
  // The y axis title sits above the vertical axis; the plot starts below it.
  let top = 0;
  if (yAxis?.label) {
    const r = text({
      id: idOf(yAxis, 'y-axis'),
      text: str(yAxis.label),
      x: 0,
      y: 0,
      width: W * 0.6,
      size: SMALL,
      weight: 600,
      align: 'start',
      valign: 'top',
      ink: 'muted',
    });
    top = Math.ceil(r.rect.h) + 8;
  }
  const axisGutter = 16;
  const px = axisGutter;
  const pw = W - axisGutter;
  const ph = Math.round(clamp(pw * (opts.aspect ?? 0.6), 200, 560) / 4) * 4;
  const plot: Rect = { x: px, y: top, w: pw, h: ph };
  const cw = (pw - CELL_GAP) / 2;
  const ch = (ph - CELL_GAP) / 2;
  const ids = uniqueIds(
    [0, 1, 2, 3].map((i) => {
      const q = quadrants[i];
      return { id: q ? idOf(q, `quadrant-${i + 1}`) : `quadrant-${i + 1}`, q };
    }),
  );
  const cells = ids.map(({ id }, i) => ({
    id,
    x: px + (i % 2) * (cw + CELL_GAP),
    y: top + Math.floor(i / 2) * (ch + CELL_GAP),
    w: cw,
    h: ch,
  }));
  // Quadrant titles in the outer corners: top ones at the top, bottom ones at the bottom.
  ids.forEach(({ id, q }, i) => {
    if (!q?.label) return;
    const c = cells[i]!;
    const right = i % 2 === 1;
    const bottom = i >= 2;
    const wrap = Math.min(cw - 24, 240);
    const t = sizeText(str(q.label), wrap, TITLE, 600);
    const n = q.note ? sizeText(q.note, wrap, NOTE, 400) : undefined;
    const blockH = t.height + (n ? n.height + 2 : 0);
    const x = right ? c.x + c.w - 12 : c.x + 12;
    const y = bottom ? c.y + c.h - 12 - blockH : c.y + 12;
    const align: Align = right ? 'end' : 'start';
    text({
      id,
      text: str(q.label),
      x,
      y,
      width: wrap,
      size: TITLE,
      weight: 600,
      align,
      valign: 'top',
      ink: 'ink',
    });
    if (q.note)
      text({
        id: `${id}.note`,
        text: q.note,
        x,
        y: y + t.height + 2,
        width: wrap,
        size: NOTE,
        weight: 400,
        align,
        valign: 'top',
        ink: 'muted',
      });
  });
  // Axes outside the plot: up the left, along the bottom.
  const axisY = top + ph + 12;
  const axes = {
    y: [4, top + ph, 4, top] as [number, number, number, number],
    x: [px, axisY, px + pw, axisY] as [number, number, number, number],
  };
  let height = axisY + 4;
  if (xAxis?.label) {
    const r = text({
      id: idOf(xAxis, 'x-axis'),
      text: str(xAxis.label),
      x: px + pw,
      y: axisY + 8,
      width: W * 0.6,
      size: SMALL,
      weight: 600,
      align: 'end',
      valign: 'top',
      ink: 'muted',
    });
    height = Math.ceil(r.rect.y + r.rect.h);
  }

  // Items: dots first, then each label in the first free spot around its dot.
  const items = uniqueIds(itemsIn.map((it, i) => ({ ...it, id: idOf(it, `item-${i + 1}`) })));
  const inset = 12;
  const dots = items.map((it) => {
    const fx = clamp(Number(it.x) || 0, 0, 1);
    const fy = clamp(Number(it.y) || 0, 0, 1);
    return {
      id: it.id,
      x: Math.round(px + inset + fx * (pw - inset * 2)),
      y: Math.round(top + inset + (1 - fy) * (ph - inset * 2)),
      series: it.series ?? 1,
    };
  });
  const blocked: Rect[] = [
    ...texts.map((t) => t.rect),
    ...dots.map((d) => ({ x: d.x - 6, y: d.y - 6, w: 12, h: 12 })),
  ];
  items.forEach((it, i) => {
    const d = dots[i]!;
    const label = str(it.label);
    if (!label) return;
    let best: { t: Omit<PlacedText, 'rect'>; rect: Rect; cost: number } | undefined;
    for (const wrap of [ITEM_WRAP, 88]) {
      for (const c of candidates(d.x, d.y)) {
        const t: Omit<PlacedText, 'rect'> = {
          id: it.id,
          text: label,
          x: c.x,
          y: c.y,
          width: wrap,
          size: NOTE,
          weight: 400,
          align: c.align,
          valign: c.valign,
          ink: 'ink',
        };
        const rect = labelRect(label, c.x, c.y, {
          width: wrap,
          size: NOTE,
          align: c.align,
          valign: c.valign,
        });
        const outside = contains(plot, rect) ? 0 : 1e6;
        const hit = blocked.reduce(
          (a, b) => a + (overlaps(rect, b, 2) ? overlapArea(rect, b) + 200 : 0),
          0,
        );
        // Prefer keeping a label inside its dot's own quadrant.
        const home = cells.find(
          (q) => d.x >= q.x && d.x <= q.x + q.w && d.y >= q.y && d.y <= q.y + q.h,
        );
        const away = home && !contains(home, rect) ? 60 : 0;
        const cost = outside + hit + away + c.rank * 2;
        if (!best || cost < best.cost) best = { t, rect, cost };
        if (outside === 0 && hit === 0 && away === 0) break;
      }
      if (best && best.cost < 100) break;
    }
    if (best) {
      const r = best.rect;
      const nx = clamp(d.x, r.x, r.x + r.w);
      const ny = clamp(d.y, r.y, r.y + r.h);
      const far = Math.hypot(nx - d.x, ny - d.y) > 24;
      texts.push({
        ...best.t,
        rect: r,
        ...(far ? { leader: [d.x, d.y, nx, ny] as [number, number, number, number] } : {}),
      });
      blocked.push(r);
    }
  });
  return { plot, cells, axes, texts, dots, width: W, height };
}

function candidates(
  x: number,
  y: number,
): { x: number; y: number; align: Align; valign: 'top' | 'middle' | 'bottom'; rank: number }[] {
  const out: ReturnType<typeof candidates> = [];
  let rank = 0;
  for (const g of [10, 18, 28, 44, 64, 88, 120, 160]) {
    out.push({ x: x + g, y, align: 'start', valign: 'middle', rank: rank++ });
    out.push({ x: x - g, y, align: 'end', valign: 'middle', rank: rank++ });
    out.push({ x, y: y - g + 2, align: 'middle', valign: 'bottom', rank: rank++ });
    out.push({ x, y: y + g - 2, align: 'middle', valign: 'top', rank: rank++ });
    out.push({ x: x + g - 2, y: y - g + 4, align: 'start', valign: 'bottom', rank: rank++ });
    out.push({ x: x + g - 2, y: y + g - 4, align: 'start', valign: 'top', rank: rank++ });
    out.push({ x: x - g + 2, y: y - g + 4, align: 'end', valign: 'bottom', rank: rank++ });
    out.push({ x: x - g + 2, y: y + g - 4, align: 'end', valign: 'top', rank: rank++ });
  }
  return out;
}

export interface QuadrantProps extends Placement, QuadrantLayoutOptions {
  xAxis?: QuadrantAxis;
  yAxis?: QuadrantAxis;
  /** Top-left, top-right, bottom-left, bottom-right. */
  quadrants?: readonly QuadrantCell[];
  items?: readonly QuadrantItem[];
}

/** A 2x2 matrix with labelled axes and quadrants, and items placed as dots. */
export function Quadrant({
  xAxis,
  yAxis,
  quadrants = [],
  items = [],
  aspect,
  ...place
}: QuadrantProps) {
  const env = useDiagram();
  const area = placeArea(place, env.width, env.inFrame);
  const l = layoutQuadrant(xAxis, yAxis, quadrants, items, {
    width: area.w,
    ...(aspect ? { aspect } : {}),
  });
  return (
    <InFrame height={area.frameHeight(l.height)} title={place.title ?? '2x2 matrix'}>
      <g data-layout="quadrant" transform={`translate(${area.x} ${area.y})`}>
        {l.cells.map((c) => (
          <rect
            key={c.id}
            data-anchor={c.id}
            x={Math.round(c.x) + 0.5}
            y={Math.round(c.y) + 0.5}
            width={Math.round(c.w) - 1}
            height={Math.round(c.h) - 1}
            rx={RADIUS}
            fill={token('surface')}
            stroke={token('grid')}
            strokeWidth={1}
          />
        ))}
        <g data-anchor={xAxisAnchor(xAxis)}>
          <Arrow
            points={[
              [l.axes.x[0], l.axes.x[1]],
              [l.axes.x[2], l.axes.x[3]],
            ]}
            tone="muted"
          />
        </g>
        <g data-anchor={yAxisAnchor(yAxis)}>
          <Arrow
            points={[
              [l.axes.y[0], l.axes.y[1]],
              [l.axes.y[2], l.axes.y[3]],
            ]}
            tone="muted"
          />
        </g>
        {l.texts.map((t) =>
          t.leader ? (
            <line
              key={`${t.id}.leader`}
              x1={t.leader[0]}
              y1={t.leader[1]}
              x2={t.leader[2]}
              y2={t.leader[3]}
              stroke={token('line')}
              strokeWidth={1}
            />
          ) : null,
        )}
        {l.dots.map((d) => (
          <Dot key={d.id} id={d.id} x={d.x} y={d.y} r={5} series={d.series} />
        ))}
        {l.texts.map((t) => (
          <Label
            key={t.id}
            id={t.id}
            x={t.x}
            y={t.y}
            width={t.width}
            size={t.size}
            weight={t.weight}
            align={t.align}
            valign={t.valign}
            ink={t.ink}
          >
            {t.text}
          </Label>
        ))}
      </g>
    </InFrame>
  );
}

function xAxisAnchor(a?: QuadrantAxis): string {
  return a ? idOf(a, 'x-axis') : 'x-axis';
}
function yAxisAnchor(a?: QuadrantAxis): string {
  return a ? idOf(a, 'y-axis') : 'y-axis';
}
