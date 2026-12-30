import { token, type TokenName } from '../tokens.js';
import { useDiagram } from './context.js';
import { Label, round, type Hue } from './shapes.js';
import { lineHeight, measureText, wrapText } from './text.js';

/**
 * The parts of a picture of the real thing: its heading, a name at a place, a name along a stretch, and
 * one mark for each of many. They have no boxes and no grounds, so that the things themselves stand out.
 */

/** How much a mark stands out: from `back` (light grey) over two steps of the accent to the accent. */
export type Shade = 'back' | 'light' | 'mid' | 'accent' | 'ink';

const SHADES: Record<Shade, TokenName> = {
  back: 'back',
  light: 'accent-light',
  mid: 'accent-mid',
  accent: 'accent',
  ink: 'ink',
};

export function shade(name: Shade = 'back', hue: Hue = 'accent'): string {
  const own = SHADES[name] ?? 'back';
  return token(hue === 'accent' ? own : (own.replace('accent', hue) as TokenName));
}

const HEADING = 15;
const NAME = 12;
const NOTE = 11;
/** The space kept between words and the edge of the frame. */
const EDGE = 4;

export interface HeadingProps {
  id: string;
  /** What the picture shows, as a finding. */
  label: string;
  /** A quieter line under it: what, where and when, to scale or not. */
  note?: string;
  x?: number;
  y?: number;
  width?: number;
}

/** How tall a heading is, with the space under it. */
export function headingHeight(
  { label, note }: Pick<HeadingProps, 'label' | 'note'>,
  width: number,
): number {
  const own = wrapText(label, width, HEADING, 600).length * lineHeight(HEADING);
  const under = note ? wrapText(note, width, NAME, 400).length * lineHeight(NAME) + 3 : 0;
  return own + under + 12;
}

/** The heading of a picture, set as the title and the subtitle of a chart are. */
export function Heading({ id, label, note, x = 12, y = 12, width }: HeadingProps) {
  const env = useDiagram();
  const w = width ?? env.width - x - 12;
  const under = y + wrapText(label, w, HEADING, 600).length * lineHeight(HEADING) + 3;
  return (
    <g data-anchor={id}>
      <Edge
        x={x - 4}
        y={y - 4}
        w={w + 8}
        h={headingHeight({ label, ...(note ? { note } : {}) }, w) - 4}
      />
      <Label id={id} x={x} y={y} width={w} size={HEADING} weight={600} valign="top">
        {label}
      </Label>
      {note ? (
        <Label id={`${id}.note`} x={x} y={under} width={w} size={NAME} ink="muted" valign="top">
          {note}
        </Label>
      ) : null}
    </g>
  );
}

/** An edge that cannot be seen: the page draws it when someone points at the part, or comments on it. */
export function Edge({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  return <rect x={round(x)} y={round(y)} width={round(w)} height={round(h)} fill="none" />;
}

/** A name and a note, one under the other, in the middle of `x` or as near as the frame lets them. */
function Words({
  id,
  x,
  y,
  isOver,
  label,
  note,
  width,
}: {
  id: string;
  x: number;
  y: number;
  /** Whether they end at `y`, and do not begin there. */
  isOver: boolean;
  label: string;
  note?: string | undefined;
  width?: number | undefined;
}) {
  const env = useDiagram();
  const max = Math.min(width ?? env.width, env.width - 2 * EDGE);
  const names = wrapText(label, max, NAME, 600);
  const notes = note ? wrapText(note, max, NOTE, 400) : [];
  const half =
    Math.max(
      ...names.map((l) => measureText(l, NAME, 600)),
      ...notes.map((l) => measureText(l, NOTE)),
    ) / 2;
  const cx = Math.max(EDGE + half, Math.min(env.width - EDGE - half, x));
  const nameHeight = names.length * lineHeight(NAME);
  const top = isOver ? y - nameHeight - notes.length * lineHeight(NOTE) : y;
  return (
    <>
      <Label
        id={id}
        x={cx}
        y={top}
        width={max}
        size={NAME}
        weight={600}
        align="middle"
        valign="top"
      >
        {label}
      </Label>
      {note ? (
        <Label
          id={`${id}.note`}
          x={cx}
          y={top + nameHeight}
          width={max}
          size={NOTE}
          align="middle"
          valign="top"
          ink="muted"
        >
          {note}
        </Label>
      ) : null}
    </>
  );
}

export interface PinProps {
  id: string;
  /** The place, and the end of its line at the words. */
  x: number;
  y: number;
  /** The other end of the line: below the words, or above them when it is less than `y`. */
  to: number;
  label: string;
  note?: string;
  /** The widest that the words may be. */
  width?: number;
}

/** The name of a place, with a thin line to it. */
export function Pin({ id, x, y, to, label, note, width }: PinProps) {
  const isOver = to >= y;
  return (
    <g data-anchor={id}>
      <line
        x1={round(x)}
        x2={round(x)}
        y1={round(y)}
        y2={round(to)}
        stroke={token('ink')}
        strokeWidth={1.5}
      />
      <Words
        id={id}
        x={x}
        y={isOver ? y - 3 : y + 3}
        isOver={isOver}
        label={label}
        note={note}
        width={width}
      />
    </g>
  );
}

export interface SpanProps {
  id: string;
  /** Where the stretch begins and ends. */
  from: number;
  to: number;
  /** The side of the bracket that faces the thing. */
  y: number;
  label: string;
  note?: string;
  /** Words above the thing, and not under it. */
  over?: boolean;
  width?: number;
}

/** The name of a stretch, with a thin bracket along it. */
export function Span({ id, from, to, y, label, note, over = false, width }: SpanProps) {
  const [a, b] = [round(Math.min(from, to)), round(Math.max(from, to))];
  const edge = over ? y - 5 : y + 5;
  return (
    <g data-anchor={id}>
      <path
        d={`M${a} ${round(y)}V${round(edge)}H${b}V${round(y)}`}
        fill="none"
        stroke={token('ink-faint')}
        strokeWidth={1}
      />
      <Words
        id={id}
        x={(a + b) / 2}
        y={over ? edge - 3 : edge + 3}
        isOver={over}
        label={label}
        note={note}
        width={width}
      />
    </g>
  );
}

export interface MarksProps {
  id?: string;
  /** The top left corner of the first mark. */
  x: number;
  y: number;
  /** How many of each shade, in order. */
  counts: readonly (readonly [number, Shade])[];
  /** The size of a mark, and the way from one to the next. */
  w?: number;
  h?: number;
  step?: number;
  /** Marks in a row before the next row begins. All in one row without it. */
  perRow?: number;
  shape?: 'rect' | 'dot' | 'person';
  /** The colour that `light`, `mid` and `accent` are steps of, when it stands for something. */
  hue?: Hue;
}

/** The most marks drawn: more than that is a number to say. */
const MAX_MARKS = 2000;

/** One mark for each of many things: cars in a queue, people, days, forms. */
export function Marks({
  id,
  x,
  y,
  counts,
  w = 8,
  h,
  step,
  perRow = Infinity,
  shape = 'rect',
  hue,
}: MarksProps) {
  const tall = h ?? (shape === 'person' ? w * 2 : shape === 'dot' ? w : 12);
  const across = step ?? w + 2;
  const row = Math.max(1, Math.floor(perRow) || 1);
  const all = counts.reduce((sum, [count]) => sum + Math.max(0, Math.round(count) || 0), 0);
  if (all > MAX_MARKS)
    throw new Error(
      `Marks draws at most ${MAX_MARKS} marks, and these are ${all}. Let one stand for more, and say so.`,
    );
  let n = 0;
  return (
    <g {...(id ? { 'data-anchor': id } : {})}>
      {counts.map(([count, name], g) => {
        const first = n;
        const some = Math.max(0, Math.round(count) || 0);
        n += some;
        return (
          <g key={g} fill={shade(name, hue)}>
            {Array.from({ length: some }, (_, k) => {
              const i = first + k;
              const left = x + (row === Infinity ? i : i % row) * across;
              const top = row === Infinity ? y : y + Math.floor(i / row) * (tall + across - w);
              return <Mark key={k} x={left} y={top} w={w} h={tall} shape={shape} />;
            })}
          </g>
        );
      })}
    </g>
  );
}

function Mark({
  x,
  y,
  w,
  h,
  shape,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  shape: NonNullable<MarksProps['shape']>;
}) {
  if (shape === 'dot')
    return (
      <ellipse cx={round(x + w / 2)} cy={round(y + h / 2)} rx={round(w / 2)} ry={round(h / 2)} />
    );
  if (shape === 'person') {
    const r = Math.min(w * 0.3, h * 0.2);
    const [top, half] = [y + 2 * r + 1, w / 2];
    return (
      <>
        <circle cx={round(x + half)} cy={round(y + r)} r={round(r)} />
        <path
          d={`M${round(x)} ${round(y + h)}V${round(top + half)}A${round(half)} ${round(half)} 0 0 1 ${round(x + w)} ${round(top + half)}V${round(y + h)}Z`}
        />
      </>
    );
  }
  return (
    <rect
      x={round(x)}
      y={round(y)}
      width={round(w)}
      height={round(h)}
      rx={round(Math.min(2, w / 4, h / 4))}
    />
  );
}
