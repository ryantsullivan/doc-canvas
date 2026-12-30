export type Point = readonly [number, number];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Side = 'top' | 'right' | 'bottom' | 'left';

export function center(r: Rect): Point {
  return [r.x + r.w / 2, r.y + r.h / 2];
}

/** The middle of one side of a rectangle. */
export function port(r: Rect, side: Side): Point {
  switch (side) {
    case 'top':
      return [r.x + r.w / 2, r.y];
    case 'bottom':
      return [r.x + r.w / 2, r.y + r.h];
    case 'left':
      return [r.x, r.y + r.h / 2];
    case 'right':
      return [r.x + r.w, r.y + r.h / 2];
  }
}

/** The sides two rectangles face each other on. */
export function facing(a: Rect, b: Rect): [Side, Side] {
  const [ax, ay] = center(a);
  const [bx, by] = center(b);
  const dx = bx - ax;
  const dy = by - ay;
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  if (gapX >= gapY) return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
  return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
}

/**
 * A connector between two boxes. `straight` joins the facing sides directly; `elbow` (the default)
 * leaves and enters at right angles with one bend in the middle when the ports do not line up.
 */
export function route(a: Rect, b: Rect, kind: 'elbow' | 'straight' = 'elbow'): Point[] {
  const [sa, sb] = facing(a, b);
  const p = port(a, sa);
  const q = port(b, sb);
  if (kind === 'straight') return [p, q];
  if (Math.abs(p[0] - q[0]) < 0.5 || Math.abs(p[1] - q[1]) < 0.5) return [p, q];
  if (sa === 'left' || sa === 'right') {
    const mx = (p[0] + q[0]) / 2;
    return [p, [mx, p[1]], [mx, q[1]], q];
  }
  const my = (p[1] + q[1]) / 2;
  return [p, [p[0], my], [q[0], my], q];
}

/** An SVG path through the points, with corners rounded to `radius`. */
export function roundedPath(points: readonly Point[], radius = 6): string {
  if (points.length === 0) return '';
  const f = (n: number) => +n.toFixed(2);
  let d = `M${f(points[0]![0])} ${f(points[0]![1])}`;
  for (let i = 1; i < points.length; i++) {
    const cur = points[i]!;
    const next = points[i + 1];
    if (!next || radius <= 0) {
      d += ` L${f(cur[0])} ${f(cur[1])}`;
      continue;
    }
    const prev = points[i - 1]!;
    const r = Math.min(radius, dist(prev, cur) / 2, dist(cur, next) / 2);
    const a = toward(cur, prev, r);
    const b = toward(cur, next, r);
    d += ` L${f(a[0])} ${f(a[1])} Q${f(cur[0])} ${f(cur[1])} ${f(b[0])} ${f(b[1])}`;
  }
  return d;
}

export function dist(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function toward(from: Point, to: Point, by: number): Point {
  const d = dist(from, to) || 1;
  return [from[0] + ((to[0] - from[0]) / d) * by, from[1] + ((to[1] - from[1]) / d) * by];
}

/** The midpoint of the longest segment of a polyline, where its label sits best. */
export function labelPoint(points: readonly Point[]): Point {
  let best: Point = points[0] ?? [0, 0];
  let len = -1;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const l = dist(a, b);
    if (l > len) {
      len = l;
      best = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
  }
  return best;
}

/** Round to a half pixel so 1px strokes land crisply. */
export function crisp(n: number): number {
  return Math.round(n * 2) / 2;
}
