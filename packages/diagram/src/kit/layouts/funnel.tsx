import { useDiagram } from '../context.js';
import { InFrame, Label, round, seriesColour } from '../shapes.js';
import { token } from '../../tokens.js';
import {
  clamp,
  grid,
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

export interface FunnelStage {
  id: string;
  label: string;
  value: number;
  note?: string;
}

export interface FunnelLayoutOptions {
  width?: number;
  /** Series colour of the bars, 1 to 8. */
  series?: number;
}

export interface PlacedStage {
  id: string;
  label: string;
  note?: string;
  value: number;
  /** The value as printed. */
  valueText: string;
  /** Share of this stage that reaches the next, as printed ("62%"), if there is a next stage. */
  conversion?: string;
  row: { y: number; h: number };
  bar: { x: number; w: number; y: number; h: number };
}

export interface FunnelLayout {
  labelWidth: number;
  valueX: number;
  stages: PlacedStage[];
  /** The bands joining each bar to the next. */
  joins: { id: string; points: [number, number][]; y: number; h: number }[];
  width: number;
  height: number;
}

const BAR_H = 32;
const JOIN_H = 24;

/** Print a number with thousands separators and at most one decimal. */
export function formatValue(v: number): string {
  if (!Number.isFinite(v)) return '';
  const abs = Math.abs(v);
  const fixed = abs >= 100 || Number.isInteger(v) ? Math.round(abs).toString() : abs.toFixed(1);
  const [int, dec] = fixed.split('.');
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${v < 0 ? '−' : ''}${grouped}${dec ? `.${dec}` : ''}`;
}

/** Print a share as a percentage: whole numbers, one decimal below 10%. */
export function formatPercent(r: number): string {
  if (!Number.isFinite(r)) return '';
  const p = r * 100;
  return `${p < 10 && p > 0 ? p.toFixed(1) : Math.round(p)}%`;
}

/**
 * Lay out a funnel: one row per stage, with its name on the left, a bar centred in the middle as
 * wide as its value, and the value on the right of the same row. Between rows, a band joins the
 * bars and the share that converts to the next stage is printed beside it.
 */
export function layoutFunnel(
  stagesIn: readonly FunnelStage[],
  opts: FunnelLayoutOptions = {},
): FunnelLayout {
  const W = Math.max(200, opts.width ?? 720);
  const stages = uniqueIds(stagesIn.map((s, i) => ({ ...s, id: idOf(s, `stage-${i + 1}`) })));
  if (!stages.length)
    return { labelWidth: 0, valueX: W, stages: [], joins: [], width: W, height: 0 };
  const values = stages.map((s) => Math.max(0, Number(s.value) || 0));
  const max = Math.max(...values) || 1;
  const labelWidth = grid(
    clamp(
      Math.max(
        ...stages.map((s) =>
          Math.max(
            naturalWidth(str(s.label), TITLE, 600),
            s.note ? naturalWidth(s.note, NOTE, 400) : 0,
          ),
        ),
      ) + 16,
      96,
      W * 0.3,
    ),
  );
  const valueTexts = values.map((v) => formatValue(v));
  const conv = values.map((v, i) =>
    i < values.length - 1 && v > 0 ? formatPercent(values[i + 1]! / v) : undefined,
  );
  const valueW = grid(
    Math.max(
      ...valueTexts.map((t) => naturalWidth(t, TITLE, 600)),
      ...conv.map((c) => (c ? naturalWidth(`↓ ${c}`, SMALL, 400) : 0)),
    ) + 16,
  );
  const barX0 = labelWidth;
  const barW = W - labelWidth - valueW;
  const mid = barX0 + barW / 2;
  const placed: PlacedStage[] = [];
  let y = 0;
  // Every row is as tall as the tallest, so the bars step down evenly.
  const h = Math.max(
    ...stages.map((s) => {
      const t = sizeText(str(s.label), labelWidth - 16, TITLE, 600);
      const n = s.note ? sizeText(s.note, labelWidth - 16, NOTE, 400) : undefined;
      return grid(Math.max(BAR_H, t.height + (n ? n.height + 2 : 0) + 4));
    }),
  );
  stages.forEach((s, i) => {
    const w = Math.max(4, (values[i]! / max) * barW);
    placed.push({
      id: s.id,
      label: str(s.label),
      ...(s.note ? { note: s.note } : {}),
      value: values[i]!,
      valueText: valueTexts[i]!,
      ...(conv[i] ? { conversion: conv[i] } : {}),
      row: { y, h },
      bar: { x: round(mid - w / 2), w: round(w), y: y + (h - BAR_H) / 2, h: BAR_H },
    });
    y += h + (i < stages.length - 1 ? JOIN_H : 0);
  });
  const joins = placed.slice(0, -1).map((a, i) => {
    const b = placed[i + 1]!;
    const y0 = a.bar.y + a.bar.h;
    const y1 = b.bar.y;
    return {
      id: `${a.id}.join`,
      y: y0,
      h: y1 - y0,
      points: [
        [a.bar.x, y0],
        [a.bar.x + a.bar.w, y0],
        [b.bar.x + b.bar.w, y1],
        [b.bar.x, y1],
      ] as [number, number][],
    };
  });
  return { labelWidth, valueX: W, stages: placed, joins, width: W, height: y };
}

export interface FunnelProps extends Placement, FunnelLayoutOptions {
  stages?: readonly FunnelStage[];
}

/** Stages that narrow, each row with its bar, its value, and the share that goes on. */
export function Funnel({ stages = [], series = 1, ...place }: FunnelProps) {
  const env = useDiagram();
  const area = placeArea(place, env.width, env.inFrame);
  const l = layoutFunnel(stages, { width: area.w });
  return (
    <InFrame height={area.frameHeight(l.height)} title={place.title ?? 'Funnel'}>
      <g data-layout="funnel" transform={`translate(${area.x} ${area.y})`}>
        {l.joins.map((j) => (
          <polygon
            key={j.id}
            data-anchor={j.id}
            points={j.points.map((p) => `${round(p[0])},${round(p[1])}`).join(' ')}
            fill={token('grid')}
          />
        ))}
        {l.stages.map((s) => {
          const cy = s.row.y + s.row.h / 2;
          const t = sizeText(s.label, l.labelWidth - 16, TITLE, 600);
          const n = s.note ? sizeText(s.note, l.labelWidth - 16, NOTE, 400) : undefined;
          const top = cy - (t.height + (n ? n.height + 2 : 0)) / 2;
          return (
            <g key={s.id} data-anchor={s.id}>
              <rect
                x={s.bar.x}
                y={s.bar.y}
                width={s.bar.w}
                height={s.bar.h}
                rx={Math.min(2, s.bar.w / 2)}
                fill={seriesColour(series)}
              />
              <Label
                id={s.id}
                x={0}
                y={top}
                width={l.labelWidth - 16}
                size={TITLE}
                weight={600}
                valign="top"
              >
                {s.label}
              </Label>
              {s.note ? (
                <Label
                  id={`${s.id}.note`}
                  x={0}
                  y={top + t.height + 2}
                  width={l.labelWidth - 16}
                  size={NOTE}
                  valign="top"
                  ink="muted"
                >
                  {s.note}
                </Label>
              ) : null}
              <Label
                id={`${s.id}.value`}
                x={l.valueX}
                y={cy}
                size={TITLE}
                weight={600}
                align="end"
                valign="middle"
              >
                {s.valueText}
              </Label>
              {s.conversion ? (
                <Label
                  id={`${s.id}.conversion`}
                  x={l.valueX}
                  y={s.bar.y + s.bar.h + (s.row.h - s.bar.h + JOIN_H) / 2}
                  size={SMALL}
                  align="end"
                  valign="middle"
                  ink="muted"
                >
                  {`↓ ${s.conversion}`}
                </Label>
              ) : null}
            </g>
          );
        })}
      </g>
    </InFrame>
  );
}
