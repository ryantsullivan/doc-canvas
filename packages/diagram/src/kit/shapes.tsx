import type { ReactNode } from 'react';
import { token, type TokenName } from '../tokens.js';
import { DiagramContext, useDiagram, type Row } from './context.js';
import { labelPoint, roundedPath, type Point } from './geometry.js';
import { lineHeight, measureText, wrapText, type Weight } from './text.js';

/**
 * A tone picks a box's fill and outline from the tokens: `neutral` (the default), `accent`, `strong`
 * (filled with ink), `ghost` (outline only, dashed), or a series number 1 to 8 for categories.
 */
export type Tone = 'neutral' | 'accent' | 'strong' | 'ghost' | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface TonePaint {
  fill: string;
  stroke: string;
  ink: string;
  muted: string;
  dash?: string;
}

export function tonePaint(tone: Tone = 'neutral'): TonePaint {
  switch (tone) {
    case 'neutral':
      return {
        fill: token('back'),
        stroke: token('back'),
        ink: token('ink'),
        muted: token('ink-muted'),
      };
    case 'accent':
      return {
        fill: token('accent-light'),
        stroke: token('accent-light'),
        ink: token('ink'),
        muted: token('ink-muted'),
      };
    case 'strong':
      return { fill: token('ink'), stroke: token('ink'), ink: token('page'), muted: token('page') };
    case 'ghost':
      return {
        fill: 'none',
        stroke: token('line-strong'),
        ink: token('ink'),
        muted: token('ink-muted'),
        dash: '4 3',
      };
    default:
      return {
        fill: token(`fill-${tone}` as TokenName),
        stroke: token(`series-${tone}` as TokenName),
        ink: token('ink'),
        muted: token('ink-muted'),
      };
  }
}

/** The colour of series `n` (1 to 8), for marks such as bars, lines and dots. */
export function seriesColour(n: number): string {
  return token(`series-${((Math.max(1, Math.floor(n)) - 1) % 8) + 1}` as TokenName);
}

export interface FrameProps {
  /** The frame height in pixels. The width is the diagram's fixed width. */
  height: number;
  /** What the picture shows, for screen readers and the image's alt text. */
  title?: string;
  children?: ReactNode;
}

/** The root of every diagram: an SVG exactly the frame width wide, set in the diagram font. */
export function Frame({ height, title, children }: FrameProps) {
  const env = useDiagram();
  const h = Math.max(1, Math.ceil(height));
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      xmlnsXlink="http://www.w3.org/1999/xlink"
      width={env.width}
      height={h}
      viewBox={`0 0 ${env.width} ${h}`}
      role="img"
      aria-label={title}
      fontFamily={token('font')}
      data-diagram=""
    >
      {title ? <title>{title}</title> : null}
      <DiagramContext.Provider value={{ ...env, inFrame: true }}>
        {children}
      </DiagramContext.Provider>
    </svg>
  );
}

/** Draw `children` in a frame of `height` unless already inside one. Used by the layout helpers. */
export function InFrame({ height, title, children }: FrameProps) {
  const env = useDiagram();
  if (env.inFrame) return <>{children}</>;
  return (
    <Frame height={height} {...(title ? { title } : {})}>
      {children}
    </Frame>
  );
}

export type Align = 'start' | 'middle' | 'end';
export type VAlign = 'top' | 'middle' | 'bottom';
/** A colour that stands for something: heat, cold, what grows or is as it should be, what is wrong. */
export type Hue = 'accent' | 'warm' | 'cold' | 'green' | 'red';
const HUES: readonly Hue[] = ['accent', 'warm', 'cold', 'green', 'red'];

export type Ink = 'ink' | 'muted' | 'faint' | 'page' | Hue;

const INK: Record<Ink, string> = {
  ink: token('ink'),
  muted: token('ink-muted'),
  faint: token('ink-faint'),
  page: token('page'),
  accent: token('accent-ink'),
  warm: token('warm-ink'),
  cold: token('cold-ink'),
  green: token('green-ink'),
  red: token('red-ink'),
};

export interface LabelProps {
  /** The fixed id the person's edits are written back to. */
  id: string;
  x: number;
  y: number;
  /** Wrap to this width; without it the label is one line (plus any "\n"). */
  width?: number;
  size?: number;
  weight?: Weight;
  align?: Align;
  /** Where `y` sits relative to the block of lines. Defaults to the first line's baseline. */
  valign?: VAlign | 'baseline';
  ink?: Ink;
  /** Draw a halo in the page colour behind the text, for labels that sit over lines. */
  halo?: boolean;
  children?: ReactNode;
}

/** Text with a fixed id: wrapped, aligned and set from the tokens. */
export function Label({
  id,
  x,
  y,
  width,
  size = 13,
  weight = 400,
  align = 'start',
  valign = 'baseline',
  ink = 'ink',
  halo = false,
  children,
}: LabelProps) {
  const text = childText(children);
  const lines = width ? wrapText(text, width, size, weight) : text.split('\n');
  const lh = lineHeight(size);
  const block = lines.length * lh;
  // Offset from the top of a line box to its baseline, for Inter: about 0.78 of the line height.
  const ascent = size * 0.94 + (lh - size * 1.21) / 2;
  let top = y - ascent;
  if (valign === 'top') top = y;
  else if (valign === 'middle') top = y - block / 2;
  else if (valign === 'bottom') top = y - block;
  return (
    <text
      data-label={id}
      x={round(x)}
      y={round(top + ascent)}
      fontSize={size}
      fontWeight={weight}
      textAnchor={align}
      fill={INK[ink]}
      {...(halo
        ? {
            stroke: token('page'),
            strokeWidth: 4,
            strokeLinejoin: 'round' as const,
            paintOrder: 'stroke',
          }
        : {})}
    >
      {lines.length === 1
        ? lines[0]
        : lines.map((l, i) => (
            <tspan key={i} x={round(x)} dy={i === 0 ? 0 : lh}>
              {l}
            </tspan>
          ))}
    </text>
  );
}

/** Join string children (`{'a'}{'b'}`, numbers) into one string. */
export function childText(children: ReactNode): string {
  if (children == null || typeof children === 'boolean') return '';
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(childText).join('');
  return '';
}

export interface BoxProps {
  /** The box's id: its anchor for comments and the id of its label. */
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  /** A second, quieter line of text; its id is `<id>.note`. */
  note?: string;
  tone?: Tone;
  shape?: 'rect' | 'pill' | 'circle' | 'diamond' | 'cylinder';
  /** Label alignment: centred (default), or along the top-left like a card. */
  layout?: 'center' | 'card';
  size?: number;
  radius?: number;
}

/** A box with a centred, wrapped label. Each box is a named part comments can attach to. */
export function Box({
  id,
  x,
  y,
  w,
  h,
  label = '',
  note,
  tone = 'neutral',
  shape = 'rect',
  layout = 'center',
  size = 13,
  radius = 8,
}: BoxProps) {
  const p = tonePaint(tone);
  const pad = shape === 'diamond' ? w / 4 : shape === 'circle' ? w * 0.15 : 12;
  const inner = Math.max(20, w - pad * 2);
  const titleLines = label ? wrapText(label, inner, size, 600).length : 0;
  const noteSize = Math.max(10, size - 1);
  const noteLines = note ? wrapText(note, inner, noteSize, 400).length : 0;
  const titleH = titleLines * lineHeight(size);
  const noteH = noteLines ? noteLines * lineHeight(noteSize) + (titleLines ? 2 : 0) : 0;
  const card = layout === 'card';
  const top = card ? y + 12 : y + (h - titleH - noteH) / 2;
  const tx = card ? x + pad : x + w / 2;
  const align: Align = card ? 'start' : 'middle';
  return (
    <g data-anchor={id}>
      <Outline x={x} y={y} w={w} h={h} shape={shape} radius={radius} paint={p} />
      {label ? (
        <Label
          id={id}
          x={tx}
          y={top}
          width={inner}
          size={size}
          weight={600}
          align={align}
          valign="top"
          ink={tone === 'strong' ? 'page' : 'ink'}
        >
          {label}
        </Label>
      ) : null}
      {note ? (
        <Label
          id={`${id}.note`}
          x={tx}
          y={top + titleH + (titleLines ? 2 : 0)}
          width={inner}
          size={noteSize}
          align={align}
          valign="top"
          ink={tone === 'strong' ? 'page' : 'muted'}
        >
          {note}
        </Label>
      ) : null}
    </g>
  );
}

function Outline({
  x,
  y,
  w,
  h,
  shape,
  radius,
  paint,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  shape: NonNullable<BoxProps['shape']>;
  radius: number;
  paint: TonePaint;
}) {
  const common = {
    fill: paint.fill,
    stroke: paint.stroke,
    strokeWidth: 1,
    ...(paint.dash ? { strokeDasharray: paint.dash } : {}),
  };
  const X = round(x) + 0.5;
  const Y = round(y) + 0.5;
  const W = round(w) - 1;
  const H = round(h) - 1;
  switch (shape) {
    case 'pill':
      return <rect x={X} y={Y} width={W} height={H} rx={H / 2} {...common} />;
    case 'circle':
      return <ellipse cx={X + W / 2} cy={Y + H / 2} rx={W / 2} ry={H / 2} {...common} />;
    case 'diamond':
      return (
        <polygon
          points={`${X + W / 2},${Y} ${X + W},${Y + H / 2} ${X + W / 2},${Y + H} ${X},${Y + H / 2}`}
          {...common}
        />
      );
    case 'cylinder': {
      const e = Math.min(10, H / 6);
      return (
        <>
          <path
            d={`M${X} ${Y + e} A${W / 2} ${e} 0 0 1 ${X + W} ${Y + e} V${Y + H - e} A${W / 2} ${e} 0 0 1 ${X} ${Y + H - e} Z`}
            {...common}
          />
          <path
            d={`M${X} ${Y + e} A${W / 2} ${e} 0 0 0 ${X + W} ${Y + e}`}
            fill="none"
            stroke={paint.stroke === paint.fill ? token('page') : paint.stroke}
            strokeWidth={1}
          />
        </>
      );
    }
    default:
      return <rect x={X} y={Y} width={W} height={H} rx={radius} {...common} />;
  }
}

export interface GroupProps {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  tone?: Tone;
  children?: ReactNode;
}

/** A group is quieter than the boxes in it, so that a box of the same tone can be seen on it. */
function groupPaint(tone: Tone | undefined): TonePaint {
  const quiet = { ink: token('ink'), muted: token('ink-muted') };
  if (tone === undefined) return { ...quiet, fill: 'none', stroke: token('line') };
  if (tone === 'neutral') return { ...quiet, fill: token('surface'), stroke: token('surface') };
  if (tone === 'accent')
    return { ...quiet, fill: token('accent-fill'), stroke: token('accent-fill') };
  return tonePaint(tone);
}

/** A container for related boxes (a tier, a lane, a boundary), labelled along its top. */
export function Group({ id, x, y, w, h, label = '', tone, children }: GroupProps) {
  const p = groupPaint(tone);
  return (
    <g data-anchor={id}>
      <rect
        x={round(x) + 0.5}
        y={round(y) + 0.5}
        width={round(w) - 1}
        height={round(h) - 1}
        rx={10}
        fill={p.fill}
        stroke={p.stroke}
        strokeWidth={1}
        {...(p.dash ? { strokeDasharray: p.dash } : {})}
      />
      {label ? (
        <Label id={id} x={x + 14} y={y + 12} size={11} weight={600} valign="top" ink="muted">
          {label}
        </Label>
      ) : null}
      {children}
    </g>
  );
}

export interface ArrowProps {
  /** Needed when the arrow has a label, or a comment should attach to it. */
  id?: string;
  points: readonly Point[];
  label?: string;
  head?: 'end' | 'start' | 'both' | 'none';
  dashed?: boolean;
  tone?: 'line' | 'muted' | Hue;
  radius?: number;
  /**
   * Bows an arrow of two points by so many pixels at its middle, to the right of the way it goes. Below
   * zero, to the left.
   */
  bend?: number;
  /** How wide the line is: 1.5 for a connector, 3 to 40 for something that flows, such as water or people. */
  thick?: number;
}

/** A connector through `points`, with rounded corners and a drawn arrowhead, or in one bow with `bend`. */
export function Arrow({
  id,
  points,
  label,
  head = 'end',
  dashed = false,
  tone = 'line',
  radius = 6,
  bend = 0,
  thick = 1.5,
}: ArrowProps) {
  if (points.length < 2) return null;
  const bow = bend && points.length === 2 ? bowOf(points[0]!, points[1]!, bend) : null;
  const colour =
    tone === 'muted'
      ? token('ink-faint')
      : HUES.includes(tone as Hue)
        ? token(tone as Hue)
        : token('line-strong');
  const pts = [...points];
  /** What the first and the last point look at: the next one, or where the bow pulls the line. */
  const afterFirst = bow?.pull ?? points[1]!;
  const beforeLast = bow?.pull ?? points[points.length - 2]!;
  const atEnd = head === 'end' || head === 'both';
  const atStart = head === 'start' || head === 'both';
  // A head no longer than the stretch it stands on, or than half of it when both stand there. Otherwise the
  // line would turn back under it. The line stays narrower than its head, which says where it goes.
  const share = atEnd && atStart && points.length === 2 ? 0.5 : 1;
  const room = Math.min(
    atEnd ? distance(points[points.length - 1]!, beforeLast) * share : Infinity,
    atStart ? distance(points[0]!, afterFirst) * share : Infinity,
  );
  const asked = Math.min(Math.max(thick, 1), 40);
  const size = Math.max(7, Math.min(asked * 3, room));
  const wide = asked > 1.5 && (atEnd || atStart) ? Math.min(asked, size / 2.5) : asked;
  // The line goes on for a little under the head, so that no gap shows between them.
  const back = wide > 3 ? size * 0.85 : size - 1;
  // Pull the line back so it ends under the arrowhead, not through its tip.
  if (atEnd) pts[pts.length - 1] = pullBack(pts[pts.length - 1]!, beforeLast, back);
  if (atStart) pts[0] = pullBack(pts[0]!, afterFirst, back);
  const at = bow?.middle ?? labelPoint(points);
  const [from, to] = [pts[0]!, pts[pts.length - 1]!];
  return (
    <g {...(id ? { 'data-anchor': id } : {})}>
      <path
        d={
          bow
            ? `M${round(from[0])} ${round(from[1])}Q${round(bow.pull[0])} ${round(bow.pull[1])} ${round(to[0])} ${round(to[1])}`
            : roundedPath(pts, radius)
        }
        fill="none"
        stroke={colour}
        strokeWidth={wide}
        strokeLinecap={wide > 3 ? 'butt' : 'round'}
        strokeLinejoin="round"
        {...(dashed
          ? { strokeDasharray: wide > 3 ? `${round(wide * 2)} ${round(wide)}` : '5 4' }
          : {})}
      />
      {atEnd ? (
        <Head tip={points[points.length - 1]!} from={beforeLast} size={size} fill={colour} />
      ) : null}
      {atStart ? <Head tip={points[0]!} from={afterFirst} size={size} fill={colour} /> : null}
      {label && id ? (
        <Label
          id={id}
          x={at[0]}
          y={at[1]}
          size={11}
          align="middle"
          valign="middle"
          ink="muted"
          halo
        >
          {label}
        </Label>
      ) : null}
    </g>
  );
}

/** The middle of a bow from one point to another, and the point that pulls its curve there. */
function bowOf(from: Point, to: Point, bend: number): { middle: Point; pull: Point } {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const d = Math.hypot(dx, dy) || 1;
  const at = (by: number): Point => [
    (from[0] + to[0]) / 2 - (dy / d) * by,
    (from[1] + to[1]) / 2 + (dx / d) * by,
  ];
  return { middle: at(bend), pull: at(2 * bend) };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function pullBack(tip: Point, from: Point, by: number): Point {
  const d = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1;
  return [tip[0] - ((tip[0] - from[0]) / d) * by, tip[1] - ((tip[1] - from[1]) / d) * by];
}

function Head({ tip, from, size, fill }: { tip: Point; from: Point; size: number; fill: string }) {
  const ang = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const a = ang + Math.PI - 0.42;
  const b = ang + Math.PI + 0.42;
  const p = (t: number) =>
    `${round(tip[0] + Math.cos(t) * size)},${round(tip[1] + Math.sin(t) * size)}`;
  return <polygon points={`${round(tip[0])},${round(tip[1])} ${p(a)} ${p(b)}`} fill={fill} />;
}

export interface DotProps {
  id?: string;
  x: number;
  y: number;
  r?: number;
  series?: number;
}

/** A filled marker with a ring in the page colour, so it stays legible where it crosses a line. */
export function Dot({ id, x, y, r = 4, series = 1 }: DotProps) {
  return (
    <circle
      {...(id ? { 'data-anchor': id } : {})}
      cx={round(x)}
      cy={round(y)}
      r={r}
      fill={seriesColour(series)}
      stroke={token('page')}
      strokeWidth={2}
    />
  );
}

/** Round to two decimals so the SVG stays short and diffs stay small. */
export function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export { measureText };
export type { Row };
