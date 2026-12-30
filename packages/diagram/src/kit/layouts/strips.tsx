import { token } from '../../tokens.js';
import { useDiagram } from '../context.js';
import { Edge, Heading, headingHeight, shade } from '../marks.js';
import { InFrame, Label, round, type Hue } from '../shapes.js';
import { measureText } from '../text.js';
import {
  clamp,
  grid,
  idOf,
  longestWord,
  naturalWidth,
  NOTE,
  placeArea,
  sizeText,
  SMALL,
  str,
  uniqueIds,
  type Placement,
} from './common.js';

export interface StripPart {
  id: string;
  /** How long the part is, in the unit that all the strips share. */
  value: number;
  /** The words in it, or under it where they do not fit. The value when there are none. */
  label?: string;
  /** A few words under it. */
  note?: string;
  /** `back` stands back, `light` and `mid` are what counts, `gap` is not there: missing, or saved. */
  tone?: 'back' | 'light' | 'mid' | 'gap';
  /** The colour of `light`, `mid` or `gap`, when it stands for something. */
  hue?: Hue;
}

export interface StripRow {
  id: string;
  label?: string;
  note?: string;
  parts: readonly StripPart[];
  /** Words after its end, such as what it adds up to. */
  end?: string;
}

interface Words {
  text: string;
  /** The label that did not fit in the part, and not a note. */
  isName: boolean;
  id: string;
  /** The middle of the words, and their width when they wrap. */
  x: number;
  width: number;
  y: number;
  /** Set when they stand lower than others, so that a line has to lead to them. */
  from?: number;
}

export interface PlacedStripPart {
  id: string;
  x: number;
  w: number;
  tone: NonNullable<StripPart['tone']>;
  hue?: Hue;
  /** The words in it, when they fit. */
  inside?: string;
  value: number;
}

export interface PlacedStrip {
  id: string;
  label: string;
  note: string;
  end: string;
  /** The top of the row and that of its bar. */
  y: number;
  barY: number;
  parts: PlacedStripPart[];
  words: Words[];
}

export interface StripsLayout {
  /** The room at the left for the names of the strips. Nothing when they stand above them. */
  labelWidth: number;
  /** The widest that the names, and the words after a strip, may be. */
  nameWidth: number;
  endWidth: number;
  rows: PlacedStrip[];
  height: number;
}

const BAR = 28;
const GAP_X = 2;
const ROW_GAP = 16;
/** The widest that names may be to stand beside the strips. */
const BESIDE = 148;

/**
 * Strips on one scale, one under the other: each part is as long as its value, with its words in it, or
 * under it where they do not fit. Words that would touch go below each other.
 */
export function layoutStrips(rowsIn: readonly StripRow[], width = 720): StripsLayout {
  const W = Math.max(160, width);
  const taken = new Set<string>();
  const rows = uniqueIds(
    (rowsIn ?? []).map((r, i) => ({ ...r, id: idOf(r, `strip-${i + 1}`) })),
    taken,
  );
  const names = rows.map((r) =>
    Math.max(naturalWidth(str(r.label), NOTE, 600), naturalWidth(str(r.note), SMALL, 400)),
  );
  const widest = Math.max(0, ...names);
  const isBeside = widest <= Math.min(BESIDE, W * 0.25);
  const labelWidth = isBeside && widest ? grid(widest + 16) : 0;
  const lengths = rows.map((r) => (r.parts ?? []).map((p) => Math.max(0, Number(p.value) || 0)));
  const sums = lengths.map((l) => l.reduce((a, b) => a + b, 0));
  const room = W - labelWidth;
  const endWidth = (r: StripRow) =>
    r.end ? Math.min(room * 0.3, naturalWidth(str(r.end), NOTE, 600)) + 10 : 0;
  // The scale at which every strip has its last words beside it.
  const scale = Math.min(
    ...rows.map((r, i) => (sums[i]! > 0 ? (room - endWidth(r)) / sums[i]! : Infinity)),
  );
  const px = Number.isFinite(scale) ? scale : 0;
  let y = 0;
  const placed = rows.map((r, ri): PlacedStrip => {
    const [label, note] = [str(r.label), str(r.note)];
    const nameHeight =
      sizeText(label, W, NOTE, 600).height + (note ? sizeText(note, W, SMALL, 400).height : 0);
    const isOver = !isBeside && nameHeight > 0;
    const top = y;
    // Words after the strip that are taller than it stand out of it above and below.
    const endHeight = r.end ? sizeText(str(r.end), room * 0.3, NOTE, 600).height : 0;
    const extra = Math.max(0, (endHeight - BAR) / 2);
    const barY = top + (isOver ? nameHeight + 6 : 0) + extra;
    let x = labelWidth;
    const own = uniqueIds(
      (r.parts ?? []).map((p, i) => ({ ...p, id: idOf(p, `${r.id}-${i + 1}`) })),
      taken,
    );
    const under: Under[] = [];
    const parts = own.map((p, i): PlacedStripPart => {
      const full = lengths[ri]![i]! * px;
      const at = x;
      x += full;
      const w = Math.max(1, full - GAP_X);
      const text = p.label === undefined ? printed(p.value) : str(p.label);
      const tone = p.tone ?? 'back';
      const isIn = !!text && measureText(text, NOTE, weightOf(tone)) <= w - 10;
      const said = [
        ...(text && !isIn ? [{ text, isName: true, id: p.id }] : []),
        ...(p.note ? [{ text: str(p.note), isName: false, id: `${p.id}.note` }] : []),
      ];
      if (said.length) under.push({ said, x: at + w / 2, w });
      return {
        id: p.id,
        x: round(at),
        w: round(w),
        tone,
        ...(p.hue ? { hue: p.hue } : {}),
        value: Number(p.value) || 0,
        ...(isIn ? { inside: text } : {}),
      };
    });
    const words = placeUnder(under, barY + BAR + 5 + extra, [labelWidth, W]);
    const bottom = Math.max(
      barY + BAR + extra,
      top + (isOver ? 0 : nameHeight),
      ...words.map((o) => o.y + sizeText(o.text, o.width, SMALL, o.isName ? 600 : 400).height),
    );
    y = bottom + ROW_GAP;
    return { id: r.id, label, note, end: str(r.end), y: top, barY, parts, words };
  });
  return {
    labelWidth,
    nameWidth: W,
    endWidth: room * 0.3,
    rows: placed,
    height: rows.length ? y - ROW_GAP : 0,
  };
}

const weightOf = (tone: StripPart['tone']) => (tone === 'mid' || tone === 'gap' ? 600 : 400);

function printed(value: number): string {
  const v = Number(value) || 0;
  return Number(v.toFixed(2)).toLocaleString('en-US');
}

/** What stands under a part: its name where it did not fit, its note, or both. */
interface Under {
  said: { text: string; isName: boolean; id: string }[];
  /** The middle of the part, and its width. */
  x: number;
  w: number;
}

/** Words under their parts, from the left, each as high as they can be without touching others. */
function placeUnder(items: Under[], top: number, [left, right]: [number, number]): Words[] {
  const areas: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const blocks = items.map(({ said, x, w }) => {
    const lines = said.map((one) => {
      const weight = one.isName ? 600 : 400;
      const width = Math.min(right - left, Math.max(w, longestWord(one.text, SMALL, weight), 120));
      return { ...one, width, size: sizeText(one.text, width, SMALL, weight) };
    });
    const half = Math.max(...lines.map((l) => l.size.width)) / 2;
    const cx = clamp(x, left + half, Math.max(left + half, right - half));
    const height = lines.reduce((sum, l) => sum + l.size.height, 0);
    const area = { x0: cx - half - 5, x1: cx + half + 5, y0: top, y1: top + height };
    for (
      let hit;
      (hit = areas.find(
        (a) => a.x0 < area.x1 && area.x0 < a.x1 && a.y0 < area.y1 && area.y0 < a.y1,
      ));
    ) {
      area.y1 += hit.y1 - area.y0;
      area.y0 = hit.y1;
    }
    areas.push(area);
    return { lines, x, cx, area };
  });
  return blocks.flatMap(({ lines, x, cx, area }) => {
    // A line leads down to words that stand lower, where it crosses no others.
    const isClear = !areas.some(
      (a) => a !== area && a.y0 < area.y0 && a.x0 < x + 2 && a.x1 > x - 2,
    );
    let y = area.y0;
    return lines.map(({ text, isName, id, width, size }, i): Words => {
      const at = y;
      y += size.height;
      const from = i === 0 && area.y0 > top && isClear ? { from: round(x) } : {};
      return { text, isName, id, x: round(cx), width, y: round(at), ...from };
    });
  });
}

export interface StripsProps extends Placement {
  rows?: readonly StripRow[];
  /** The heading over them: what the picture shows. */
  heading?: { id: string; label: string; note?: string };
}

/** Strips to one scale: time, money or anything else that parts of a whole take. */
export function Strips({ rows = [], heading, ...place }: StripsProps) {
  const env = useDiagram();
  const own = env.inFrame ? place : { x: 12, y: 12, ...place };
  const area = placeArea(own, env.width, env.inFrame);
  const l = layoutStrips(rows, area.w);
  const top = heading ? headingHeight(heading, area.w) : 0;
  return (
    <InFrame
      height={area.frameHeight(top + l.height)}
      title={place.title ?? heading?.label ?? 'Strips'}
    >
      {heading ? <Heading {...heading} x={area.x} y={area.y} width={area.w} /> : null}
      <g data-layout="strips" transform={`translate(${area.x} ${area.y + top})`}>
        {l.rows.map((r) => (
          <Strip key={r.id} row={r} layout={l} />
        ))}
      </g>
    </InFrame>
  );
}

function Strip({ row, layout }: { row: PlacedStrip; layout: StripsLayout }) {
  const { nameWidth, endWidth } = layout;
  const isBeside = layout.labelWidth > 0;
  const last = row.parts.at(-1);
  const nameHeight = row.label ? sizeText(row.label, nameWidth, NOTE, 600).height : 0;
  const block = nameHeight + (row.note ? sizeText(row.note, nameWidth, SMALL, 400).height : 0);
  // Beside its bar, the name stands in the middle of it, unless it is taller.
  const top = isBeside ? Math.max(row.y, row.barY + (BAR - block) / 2) : row.y;
  return (
    <g data-anchor={row.id}>
      <Edge
        x={-3}
        y={Math.min(top, row.barY) - 3}
        w={(last ? last.x + last.w : nameWidth) + 6}
        h={row.barY + BAR - Math.min(top, row.barY) + 6}
      />
      {row.parts.map((p) => (
        <g key={p.id} data-anchor={p.id} data-value={String(p.value)}>
          <rect
            x={p.tone === 'gap' ? p.x + 0.5 : p.x}
            y={p.tone === 'gap' ? row.barY + 0.5 : row.barY}
            width={Math.max(1, p.tone === 'gap' ? p.w - 1 : p.w)}
            height={p.tone === 'gap' ? BAR - 1 : BAR}
            {...(p.tone === 'gap'
              ? {
                  fill: 'none',
                  stroke: p.hue ? token(p.hue) : token('ink-muted'),
                  strokeDasharray: '4 3',
                }
              : { fill: shade(p.tone, p.hue) })}
          />
          {p.inside ? (
            <Label
              id={p.id}
              x={p.x + p.w / 2}
              y={row.barY + BAR / 2}
              size={NOTE}
              weight={weightOf(p.tone)}
              align="middle"
              valign="middle"
            >
              {p.inside}
            </Label>
          ) : null}
        </g>
      ))}
      {row.words.map((o) => (
        <g key={o.id}>
          {o.from !== undefined ? (
            <line
              x1={o.from}
              x2={o.from}
              y1={row.barY + BAR + 3}
              y2={o.y}
              stroke={token('ink-faint')}
              strokeWidth={1}
            />
          ) : null}
          <Label
            id={o.id}
            x={o.x}
            y={o.y}
            width={o.width}
            size={SMALL}
            weight={o.isName ? 600 : 400}
            align="middle"
            valign="top"
            ink={o.isName ? 'ink' : 'muted'}
          >
            {o.text}
          </Label>
        </g>
      ))}
      {row.label ? (
        <Label id={row.id} x={0} y={top} width={nameWidth} size={NOTE} weight={600} valign="top">
          {row.label}
        </Label>
      ) : null}
      {row.note ? (
        <Label
          id={`${row.id}.note`}
          x={0}
          y={top + nameHeight}
          width={nameWidth}
          size={SMALL}
          ink="muted"
          valign="top"
        >
          {row.note}
        </Label>
      ) : null}
      {row.end && last ? (
        <Label
          id={`${row.id}.end`}
          x={last.x + last.w + 8}
          y={row.barY + BAR / 2}
          width={endWidth}
          size={NOTE}
          weight={600}
          valign="middle"
        >
          {row.end}
        </Label>
      ) : null}
    </g>
  );
}
