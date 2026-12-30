import { useDiagram } from '../context.js';
import type { Rect } from '../geometry.js';
import { Arrow, Dot, InFrame, Label, round } from '../shapes.js';
import { token } from '../../tokens.js';
import {
  clamp,
  idOf,
  longestWord,
  NOTE,
  placeArea,
  sizeText,
  SMALL,
  str,
  TITLE,
  uniqueIds,
  type Placement,
} from './common.js';

export interface TimelineEvent {
  id: string;
  label: string;
  /** Shown as written; parsed (a number or an ISO date) only for `scale="time"`. */
  date: string | number;
  note?: string;
  series?: number;
}

export interface TimelineLayoutOptions {
  width?: number;
  /** `even` spaces events equally in the order given; `time` places them by date. */
  scale?: 'even' | 'time';
}

export interface PlacedEvent {
  id: string;
  label: string;
  date: string;
  note?: string;
  series: number;
  /** Where the event sits on the line. */
  x: number;
  side: 'above' | 'below';
  level: number;
  /** The text block: its centre x, top, width it wraps to, and the y of each part. */
  block: Rect & {
    /** Where the text is anchored, and how. */
    tx: number;
    align: 'start' | 'middle' | 'end';
    wrap: number;
    dateY: number;
    titleY: number;
    noteY: number;
  };
  /** The stem from the line to the block. */
  stem: [number, number];
}

export interface TimelineLayout {
  axisY: number;
  events: PlacedEvent[];
  width: number;
  height: number;
}

const STEM = 20;
const LEVEL_GAP = 12;
const SEP = 12;

/**
 * Lay out a timeline: events on a horizontal line, their labels alternating above and below. A
 * label that would touch another moves to the other side or out to a further level, so labels
 * never collide and no stem crosses a label.
 */
export function layoutTimeline(
  eventsIn: readonly TimelineEvent[],
  opts: TimelineLayoutOptions = {},
): TimelineLayout {
  const W = Math.max(160, opts.width ?? 720);
  let events = uniqueIds(eventsIn.map((e, i) => ({ ...e, id: idOf(e, `event-${i + 1}`) })));
  const n = events.length;
  if (!n) return { axisY: 0, events: [], width: W, height: 0 };
  const slot = W / n;
  const words = Math.max(
    ...events.map((e) =>
      Math.max(longestWord(str(e.label), TITLE, 600), longestWord(str(e.date), SMALL, 600)),
    ),
  );
  const wrap = clamp(Math.max(Math.floor(slot * 2 - SEP - 4), Math.ceil(words) + 2), 96, 176);
  // Positions along the line.
  let xs = events.map((_e, i) => slot * (i + 0.5));
  if (opts.scale === 'time' && n > 1) {
    const parsed = events.map((e) => toTime(e.date));
    const ts = parsed.map((p) => p.t);
    const oneUnit = parsed.every((p) => p.unit === parsed[0]!.unit);
    if (oneUnit && ts.every((t) => Number.isFinite(t))) {
      const order = events.map((e, i) => ({ e, t: ts[i]! })).sort((a, b) => a.t - b.t);
      events = order.map((o) => o.e);
      const t0 = order[0]!.t;
      const t1 = order[n - 1]!.t;
      const edge = Math.min(wrap / 2, W / 4);
      xs = order.map((o) => (t1 > t0 ? edge + ((o.t - t0) / (t1 - t0)) * (W - edge * 2) : W / 2));
    }
  }
  const blocks = events.map((e) => {
    const d = sizeText(str(e.date), wrap, SMALL, 600);
    const t = sizeText(str(e.label), wrap, TITLE, 600);
    const no = e.note ? sizeText(e.note, wrap, NOTE, 400) : undefined;
    const w = Math.max(d.width, t.width, no?.width ?? 0);
    const h = d.height + (d.height ? 2 : 0) + t.height + (no ? no.height + 2 : 0);
    return { w, h, dh: d.height, th: t.height };
  });

  interface Slot {
    side: 0 | 1;
    level: number;
    a: number;
    b: number;
    x: number;
    align: 'start' | 'middle' | 'end';
  }
  // Centred labels first; if any would have to sit on another's stem (dates bunched together),
  // hang every label off its stem like a flag instead, stepping later events lower.
  const attempt = (style: 'center' | 'flag') => {
    const placed: Slot[] = [];
    const out: Slot[] = [];
    let ok = true;
    const order = events.map((_e, i) => i);
    if (style === 'flag') order.reverse();
    for (const i of order) {
      const bw = blocks[i]!.w;
      const x = xs[i]!;
      let a: number;
      let align: Slot['align'] = 'middle';
      if (style === 'center') a = clamp(x, bw / 2, W - bw / 2) - bw / 2;
      else if (x + 6 + bw <= W) {
        a = x + 6;
        align = 'start';
      } else {
        a = Math.max(0, x - 6 - bw);
        align = 'end';
      }
      const b = a + bw;
      const free = (side: 0 | 1, level: number) =>
        placed.every((p) => {
          if (p.side !== side) return true;
          if (p.level === level) return p.b + SEP <= a || b + SEP <= p.a;
          // A lower block must not sit on this stem; this block must not sit on a higher stem.
          if (p.level < level) return x < p.a - 6 || x > p.b + 6;
          return p.x < a - 6 || p.x > b + 6;
        });
      const prefer: 0 | 1 = (i % 2) as 0 | 1;
      let slot: Slot | undefined;
      for (let level = 0; level < n && !slot; level++)
        for (const side of [prefer, (1 - prefer) as 0 | 1])
          if (!slot && free(side, level)) slot = { side, level, a, b, x, align };
      if (!slot) {
        ok = false;
        slot = { side: prefer, level: n, a, b, x, align };
      }
      placed.push(slot);
      out[i] = slot;
    }
    return { ok, out };
  };
  const centred = attempt('center');
  const choice = centred.ok ? centred.out : attempt('flag').out;
  // Level offsets per side: each level as deep as its tallest block.
  const offsets = ([0, 1] as const).map((side) => {
    const levels = Math.max(-1, ...choice.filter((c) => c.side === side).map((c) => c.level)) + 1;
    const heights = Array.from({ length: levels }, (_v, l) =>
      Math.max(0, ...choice.map((c, i) => (c.side === side && c.level === l ? blocks[i]!.h : 0))),
    );
    const at: number[] = [];
    let o = STEM;
    for (const h of heights) {
      at.push(o);
      o += h + LEVEL_GAP;
    }
    return { at, extent: levels ? o - LEVEL_GAP : 8 };
  });
  const axisY = Math.ceil(offsets[0]!.extent) + 4;
  const placedEvents: PlacedEvent[] = events.map((e, i) => {
    const c = choice[i]!;
    const bl = blocks[i]!;
    const off = offsets[c.side]!.at[c.level]!;
    const top = c.side === 0 ? axisY - off - bl.h : axisY + off;
    const dateY = top;
    const titleY = top + bl.dh + (bl.dh ? 2 : 0);
    const noteY = titleY + bl.th + 2;
    return {
      id: e.id,
      label: str(e.label),
      date: str(e.date),
      ...(e.note ? { note: e.note } : {}),
      series: e.series ?? 1,
      x: c.x,
      side: c.side === 0 ? 'above' : 'below',
      level: c.level,
      block: {
        x: c.a,
        y: top,
        w: bl.w,
        h: bl.h,
        tx: c.align === 'start' ? c.a : c.align === 'end' ? c.b : (c.a + c.b) / 2,
        align: c.align,
        wrap,
        dateY,
        titleY,
        noteY,
      },
      stem: c.side === 0 ? [axisY - 6, top + bl.h + 4] : [axisY + 6, top - 4],
    };
  });
  const height = Math.ceil(axisY + offsets[1]!.extent + 4);
  return { axisY, events: placedEvents, width: W, height };
}

/**
 * A date as milliseconds, so every event is in the same unit: a year alone ("2023") is 1 January of
 * that year, like "2024-06" is 1 June. Plain numbers that are not years stay numbers, and a mix of
 * numbers and dates gives NaN, so the timeline falls back to even spacing.
 */
function toTime(v: unknown): { t: number; unit: 'date' | 'number' } {
  if (typeof v === 'number') return { t: v, unit: 'number' };
  if (typeof v !== 'string') return { t: NaN, unit: 'number' };
  const s = v.trim();
  if (/^\d{4}$/.test(s)) return { t: Date.UTC(Number(s), 0, 1), unit: 'date' };
  if (/^\d{4}-\d{2}(-\d{2})?/.test(s)) return { t: Date.parse(s), unit: 'date' };
  if (/^-?\d+(\.\d+)?$/.test(s)) return { t: Number(s), unit: 'number' };
  return { t: NaN, unit: 'number' };
}

export interface TimelineProps extends Placement, TimelineLayoutOptions {
  events?: readonly TimelineEvent[];
}

/** Events along a line, with labels above and below that never collide. */
export function Timeline({ events = [], scale, ...place }: TimelineProps) {
  const env = useDiagram();
  const area = placeArea(place, env.width, env.inFrame);
  const l = layoutTimeline(events, { width: area.w, ...(scale ? { scale } : {}) });
  return (
    <InFrame height={area.frameHeight(l.height)} title={place.title ?? 'Timeline'}>
      <g data-layout="timeline" transform={`translate(${area.x} ${area.y})`}>
        {l.events.length ? (
          <Arrow
            points={[
              [0, l.axisY],
              [l.width, l.axisY],
            ]}
            tone="muted"
          />
        ) : null}
        {l.events.map((e) => (
          <g key={e.id} data-anchor={e.id}>
            <line
              x1={round(Math.round(e.x) + 0.5)}
              x2={round(Math.round(e.x) + 0.5)}
              y1={e.stem[0]}
              y2={e.stem[1]}
              stroke={token('line')}
              strokeWidth={1}
            />
            <Dot x={e.x} y={l.axisY} r={5} series={e.series} />
            {e.date ? (
              <Label
                id={`${e.id}.date`}
                x={e.block.tx}
                y={e.block.dateY}
                width={e.block.wrap}
                size={SMALL}
                weight={600}
                align={e.block.align}
                valign="top"
                ink="muted"
              >
                {e.date}
              </Label>
            ) : null}
            <Label
              id={e.id}
              x={e.block.tx}
              y={e.block.titleY}
              width={e.block.wrap}
              size={TITLE}
              weight={600}
              align={e.block.align}
              valign="top"
            >
              {e.label}
            </Label>
            {e.note ? (
              <Label
                id={`${e.id}.note`}
                x={e.block.tx}
                y={e.block.noteY}
                width={e.block.wrap}
                size={NOTE}
                align={e.block.align}
                valign="top"
                ink="muted"
              >
                {e.note}
              </Label>
            ) : null}
          </g>
        ))}
      </g>
    </InFrame>
  );
}
