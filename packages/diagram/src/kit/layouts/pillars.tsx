import { useDiagram } from '../context.js';
import { Box, InFrame, Label, type Tone } from '../shapes.js';
import { token } from '../../tokens.js';
import {
  grid,
  idOf,
  NOTE,
  PAD,
  placeArea,
  RADIUS,
  sizeText,
  str,
  TITLE,
  titleNote,
  uniqueIds,
  type Placement,
} from './common.js';

export interface PillarsPart {
  id: string;
  label: string;
  note?: string;
}

export interface Pillar extends PillarsPart {
  items?: readonly PillarsPart[];
}

export interface PillarsLayoutOptions {
  width?: number;
}

export interface PlacedPart extends PillarsPart {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacedPillar extends PlacedPart {
  /** The pillar's title block. */
  title: { y: number; height: number; noteY: number };
  items: PlacedPart[];
  /** Type size of the items. */
  itemSize: number;
}

export interface PillarsLayout {
  roof?: PlacedPart;
  base?: PlacedPart;
  pillars: PlacedPillar[];
  width: number;
  height: number;
}

const GUTTER = 12;
const ITEM_SIZE = 12;

/**
 * Lay out pillars: a roof across the top, equal pillars side by side (each with its title and a
 * stack of items), and an optional base. Every pillar is as tall as the tallest.
 */
export function layoutPillars(
  roof: PillarsPart | undefined,
  pillarsIn: readonly Pillar[],
  base: PillarsPart | undefined,
  opts: PillarsLayoutOptions = {},
): PillarsLayout {
  const W = Math.max(160, opts.width ?? 720);
  const taken = new Set<string>();
  const one = (id: string) => uniqueIds([{ id }], taken)[0]!.id;
  const roofId = roof ? one(idOf(roof, 'roof')) : '';
  const pillars = uniqueIds(
    pillarsIn.map((p, i) => ({ ...p, id: idOf(p, `pillar-${i + 1}`) })),
    taken,
  );
  let y = 0;
  let placedRoof: PlacedPart | undefined;
  if (roof?.label) {
    const t = titleNote(str(roof.label), roof.note, Math.min(W - PAD * 4, 560));
    const h = grid(Math.max(48, t.height + 28));
    placedRoof = { ...roof, id: roofId, x: 0, y, w: W, h };
    y += h + GUTTER;
  }
  const n = pillars.length;
  const pw = n ? (W - GUTTER * (n - 1)) / n : 0;
  const inner = Math.max(24, pw - PAD * 2);
  // Narrow pillars give their items more of the room: a smaller inset and smaller type.
  const narrow = pw < 136;
  const inset = narrow ? 6 : PAD;
  const itemSize = narrow ? 11 : ITEM_SIZE;
  const titles = pillars.map((p) => {
    const t = sizeText(str(p.label), inner, TITLE, 600);
    const nt = p.note ? sizeText(p.note, inner, NOTE, 400) : undefined;
    return { t: t.height, n: nt ? nt.height + 2 : 0 };
  });
  const headH = Math.max(0, ...titles.map((t) => t.t + t.n));
  const itemSizes = pillars.map((p) =>
    (p.items ?? []).map((it) => {
      const s = titleNote(str(it.label), it.note, pw - 1 - inset * 2 - PAD * 2, itemSize);
      return grid(Math.max(32, s.height + 16));
    }),
  );
  const bodyH = Math.max(
    0,
    ...itemSizes.map((hs) => hs.reduce((a, b) => a + b + 8, 0) - (hs.length ? 8 : 0)),
  );
  const pillarH = grid(PAD + headH + (bodyH ? 12 + bodyH : 0) + PAD + 4);
  const placedPillars: PlacedPillar[] = pillars.map((p, i) => {
    const x = Math.round(i * (pw + GUTTER));
    const w = Math.round((i + 1) * (pw + GUTTER) - GUTTER) - x;
    let iy = y + PAD + headH + 12;
    const items = uniqueIds(
      (p.items ?? []).map((it, k) => {
        const h = itemSizes[i]![k]!;
        const placed: PlacedPart = {
          ...it,
          id: idOf(it, `${p.id}-item-${k + 1}`),
          x: x + inset,
          y: iy,
          w: w - inset * 2,
          h,
        };
        iy += h + 8;
        return placed;
      }),
      taken,
    );
    return {
      ...p,
      x,
      y,
      w,
      h: pillarH,
      title: { y: y + PAD, height: titles[i]!.t, noteY: y + PAD + titles[i]!.t + 2 },
      items,
      itemSize,
    };
  });
  if (n) y += pillarH + GUTTER;
  let placedBase: PlacedPart | undefined;
  if (base?.label) {
    const t = titleNote(str(base.label), base.note, Math.min(W - PAD * 4, 560));
    const h = grid(Math.max(40, t.height + 24));
    placedBase = { ...base, id: one(idOf(base, 'base')), x: 0, y, w: W, h };
    y += h + GUTTER;
  }
  return {
    ...(placedRoof ? { roof: placedRoof } : {}),
    ...(placedBase ? { base: placedBase } : {}),
    pillars: placedPillars,
    width: W,
    height: Math.max(0, y - GUTTER),
  };
}

export interface PillarsProps extends Placement, PillarsLayoutOptions {
  roof?: PillarsPart;
  pillars?: readonly Pillar[];
  base?: PillarsPart;
  /** Tone of the roof. */
  roofTone?: Tone;
}

/** A roof held up by pillars on a base: a strategy, its supporting themes and their foundation. */
export function Pillars({ roof, pillars = [], base, roofTone = 'accent', ...place }: PillarsProps) {
  const env = useDiagram();
  const area = placeArea(place, env.width, env.inFrame);
  const l = layoutPillars(roof, pillars, base, { width: area.w });
  return (
    <InFrame height={area.frameHeight(l.height)} title={place.title ?? 'Pillars'}>
      <g data-layout="pillars" transform={`translate(${area.x} ${area.y})`}>
        {l.roof ? (
          <Box
            id={l.roof.id}
            x={l.roof.x}
            y={l.roof.y}
            w={l.roof.w}
            h={l.roof.h}
            label={str(l.roof.label)}
            {...(l.roof.note ? { note: l.roof.note } : {})}
            tone={roofTone}
          />
        ) : null}
        {l.pillars.map((p) => (
          <g key={p.id} data-anchor={p.id}>
            <rect
              x={p.x + 0.5}
              y={p.y + 0.5}
              width={p.w - 1}
              height={p.h - 1}
              rx={RADIUS}
              fill="none"
              stroke={token('line')}
              strokeWidth={1}
            />
            <Label
              id={p.id}
              x={p.x + p.w / 2}
              y={p.title.y}
              width={p.w - PAD * 2}
              size={TITLE}
              weight={600}
              align="middle"
              valign="top"
            >
              {str(p.label)}
            </Label>
            {p.note ? (
              <Label
                id={`${p.id}.note`}
                x={p.x + p.w / 2}
                y={p.title.noteY}
                width={p.w - PAD * 2}
                size={NOTE}
                align="middle"
                valign="top"
                ink="muted"
              >
                {p.note}
              </Label>
            ) : null}
            {p.items.map((it) => (
              <Box
                key={it.id}
                id={it.id}
                x={it.x}
                y={it.y}
                w={it.w}
                h={it.h}
                label={str(it.label)}
                {...(it.note ? { note: it.note } : {})}
                size={p.itemSize}
                tone="neutral"
              />
            ))}
          </g>
        ))}
        {l.base ? (
          <Box
            id={l.base.id}
            x={l.base.x}
            y={l.base.y}
            w={l.base.w}
            h={l.base.h}
            label={str(l.base.label)}
            {...(l.base.note ? { note: l.base.note } : {})}
            tone="neutral"
          />
        ) : null}
      </g>
    </InFrame>
  );
}
