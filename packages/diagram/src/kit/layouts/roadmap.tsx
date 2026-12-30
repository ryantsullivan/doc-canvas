import { useDiagram } from '../context.js';
import { InFrame, Label, round, seriesColour } from '../shapes.js';
import { token, type TokenName } from '../../tokens.js';
import {
  clamp,
  grid,
  idMap,
  idOf,
  naturalWidth,
  NOTE,
  placeArea,
  sizeText,
  SMALL,
  str,
  TITLE,
  uniqueIds,
  type Placement,
} from './common.js';

export interface RoadmapLane {
  id: string;
  label: string;
}

export interface RoadmapPeriod {
  id: string;
  label: string;
}

export interface RoadmapItem {
  id: string;
  label: string;
  /** The lane's id (or its index). */
  lane: string | number;
  /** First period: its index (from 0) or id. */
  start: string | number;
  /** Last period, inclusive: its index or id. Defaults to `start`. */
  end?: string | number;
  /** Series colour 1 to 8; defaults to the lane's. */
  series?: number;
}

export interface RoadmapLayoutOptions {
  width?: number;
}

export interface PlacedBar {
  id: string;
  label: string;
  lane: string;
  series: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RoadmapLayout {
  header: { y: number; h: number };
  labelWidth: number;
  periods: { id: string; label: string; x: number; w: number }[];
  lanes: { id: string; label: string; y: number; h: number }[];
  bars: PlacedBar[];
  width: number;
  height: number;
}

const BAR_GAP = 8;
const BAR_PAD = 10;

/**
 * Lay out a roadmap: lanes down the side, periods across the top, and each item a bar spanning
 * its periods in its lane. Bars that overlap in time stack within the lane.
 */
export function layoutRoadmap(
  lanesIn: readonly RoadmapLane[],
  periodsIn: readonly RoadmapPeriod[],
  itemsIn: readonly RoadmapItem[],
  opts: RoadmapLayoutOptions = {},
): RoadmapLayout {
  const W = Math.max(200, opts.width ?? 720);
  const taken = new Set<string>();
  const lanes = uniqueIds(
    lanesIn.map((l, i) => ({ ...l, id: idOf(l, `lane-${i + 1}`) })),
    taken,
  );
  const periods = uniqueIds(
    periodsIn.map((p, i) => ({ ...p, id: idOf(p, `period-${i + 1}`) })),
    taken,
  );
  const laneRef = idMap(lanesIn, lanes);
  const periodRef = idMap(periodsIn, periods);
  const P = Math.max(1, periods.length);
  const labelWidth = grid(
    clamp(
      Math.max(0, ...lanes.map((l) => naturalWidth(str(l.label), TITLE, 600))) + 24,
      88,
      W * 0.24,
    ),
  );
  const cw = (W - labelWidth) / P;
  const headH = grid(
    Math.max(24, ...periods.map((p) => sizeText(str(p.label), cw - 8, SMALL, 600).height + 12)),
  );
  const periodIndex = (v: string | number | undefined, fallback: number) => {
    // A period's own id wins (2024 from a CSV is a year, not an index), then an index.
    const i = v == null ? -1 : periods.findIndex((p) => p.id === (periodRef.get(String(v)) ?? v));
    if (i >= 0) return i;
    if (typeof v === 'number' && Number.isFinite(v)) return clamp(Math.round(v), 0, P - 1);
    const n = Number(v);
    return Number.isFinite(n) && v !== '' && v != null ? clamp(Math.round(n), 0, P - 1) : fallback;
  };
  const laneIndex = (v: string | number) => {
    const i = lanes.findIndex((l) => l.id === (laneRef.get(String(v)) ?? v));
    if (i >= 0) return i;
    return typeof v === 'number' && v >= 0 && v < lanes.length ? Math.floor(v) : -1;
  };
  const items = uniqueIds(
    itemsIn.map((it, i) => ({ ...it, id: idOf(it, `item-${i + 1}`) })),
    taken,
  );
  const placedLanes: RoadmapLayout['lanes'] = [];
  const bars: PlacedBar[] = [];
  let y = headH;
  lanes.forEach((lane, li) => {
    const mine = items
      .map((it) => {
        const s = periodIndex(it.start, 0);
        const e = Math.max(s, periodIndex(it.end, s));
        return { it, s, e };
      })
      .filter(({ it }) => laneIndex(it.lane) === li)
      .sort((a, b) => a.s - b.s || b.e - a.e);
    // Pack into rows: each bar takes the first row free over its periods.
    const rows: number[] = [];
    const rowOf = mine.map(({ s, e }) => {
      let r = rows.findIndex((end) => end < s);
      if (r < 0) {
        r = rows.length;
        rows.push(e);
      } else rows[r] = e;
      return r;
    });
    const rowH = rows.map((_v, r) =>
      Math.max(
        28,
        ...mine
          .filter((_m, k) => rowOf[k] === r)
          .map(({ it, s, e }) =>
            grid(
              sizeText(str(it.label), Math.round((e - s + 1) * cw - 8) - BAR_PAD * 2, NOTE, 600)
                .height + 12,
            ),
          ),
      ),
    );
    const laneTitle = sizeText(str(lane.label), labelWidth - 16, TITLE, 600).height;
    const content = rowH.reduce((a, b) => a + b, 0) + BAR_GAP * Math.max(0, rows.length - 1);
    const h = grid(Math.max(content + 24, laneTitle + 24, 48));
    let ry = y + (h - content) / 2;
    const rowY = rowH.map((rh) => {
      const at = ry;
      ry += rh + BAR_GAP;
      return at;
    });
    mine.forEach(({ it, s, e }, k) => {
      const r = rowOf[k]!;
      bars.push({
        id: it.id,
        label: str(it.label),
        lane: lane.id,
        series: it.series ?? 0,
        x: Math.round(labelWidth + s * cw + 4),
        y: Math.round(rowY[r]!),
        w: Math.round((e - s + 1) * cw - 8),
        h: rowH[r]!,
      });
    });
    placedLanes.push({ id: lane.id, label: str(lane.label), y, h });
    y += h;
  });
  return {
    header: { y: 0, h: headH },
    labelWidth,
    periods: periods.map((p, i) => ({
      id: p.id,
      label: str(p.label),
      x: labelWidth + i * cw,
      w: cw,
    })),
    lanes: placedLanes,
    bars,
    width: W,
    height: lanes.length || periods.length ? y : 0,
  };
}

export interface RoadmapProps extends Placement, RoadmapLayoutOptions {
  lanes?: readonly RoadmapLane[];
  periods?: readonly RoadmapPeriod[];
  items?: readonly RoadmapItem[];
}

/** Work over time: bars in lanes across a row of periods. */
export function Roadmap({ lanes = [], periods = [], items = [], ...place }: RoadmapProps) {
  const env = useDiagram();
  const area = placeArea(place, env.width, env.inFrame);
  const l = layoutRoadmap(lanes, periods, items, { width: area.w });
  const right = l.width;
  return (
    <InFrame height={area.frameHeight(l.height)} title={place.title ?? 'Roadmap'}>
      <g data-layout="roadmap" transform={`translate(${area.x} ${area.y})`}>
        {l.lanes.map((ln, i) => (
          <g key={ln.id} data-anchor={ln.id}>
            {i % 2 === 0 ? (
              <rect x={0} y={ln.y} width={right} height={ln.h} rx={8} fill={token('surface')} />
            ) : null}
            <Label
              id={ln.id}
              x={12}
              y={ln.y + ln.h / 2}
              width={l.labelWidth - 16}
              size={TITLE}
              weight={600}
              valign="middle"
            >
              {ln.label}
            </Label>
          </g>
        ))}
        {l.periods.map((p, i) => (
          <g key={p.id} data-anchor={p.id}>
            {i > 0 ? (
              <line
                x1={round(Math.round(p.x) + 0.5)}
                x2={round(Math.round(p.x) + 0.5)}
                y1={l.header.h - 4}
                y2={l.height}
                stroke={token('grid')}
                strokeWidth={1}
              />
            ) : null}
            <Label
              id={p.id}
              x={p.x + p.w / 2}
              y={l.header.h / 2}
              width={p.w - 8}
              size={SMALL}
              weight={600}
              align="middle"
              valign="middle"
              ink="muted"
            >
              {p.label}
            </Label>
          </g>
        ))}
        {l.bars.map((b) => (
          <g key={b.id} data-anchor={b.id}>
            <rect
              x={b.x + 0.5}
              y={b.y + 0.5}
              width={Math.max(1, b.w - 1)}
              height={b.h - 1}
              rx={Math.min(8, b.w / 2)}
              fill={
                b.series
                  ? token(`fill-${((b.series - 1) % 8) + 1}` as TokenName)
                  : token('accent-light')
              }
              stroke={b.series ? seriesColour(b.series) : 'none'}
              strokeWidth={1}
            />
            <Label
              id={b.id}
              x={b.x + BAR_PAD}
              y={b.y + b.h / 2}
              width={b.w - BAR_PAD * 2}
              size={NOTE}
              weight={600}
              valign="middle"
            >
              {b.label}
            </Label>
          </g>
        ))}
      </g>
    </InFrame>
  );
}
