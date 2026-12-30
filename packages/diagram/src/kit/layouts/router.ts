import type { Point, Rect, Side } from '../geometry.js';
import { inflate } from './common.js';

/**
 * A small orthogonal router: it finds right-angled paths between boxes on a grid that steps
 * around the boxes, preferring few bends, keeping clear of other connectors, and leaving and
 * entering boxes square to a side. Used where layers are not enough, such as links that skip a tier.
 */
export interface RouteRequest {
  from: Rect;
  to: Rect;
  /** Sides a route may leave from / enter by. All four when not given. */
  fromSides?: Side[];
  toSides?: Side[];
  /** Routes with the same source and style may share a run (a fan-out). */
  style?: string;
  /** A path already decided: it is kept as given, and later routes keep clear of it. */
  fixed?: Point[];
}

export interface RouterOptions {
  /** The rectangle routes must stay inside. */
  bounds: Rect;
  /** Boxes and text routes must go around (the route's own ends are allowed). */
  obstacles: Rect[];
  /** Lines routes should not run along, such as group outlines. */
  guides?: Rect[];
  /** Clearance kept around obstacles. */
  clearance?: number;
  /** Grid step. */
  step?: number;
}

const DIRS: Point[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
const SIDE_DIR: Record<Side, number> = { right: 0, bottom: 1, left: 2, top: 3 };
const BEND = 28;

export function routeAll(requests: RouteRequest[], opts: RouterOptions): Point[][] {
  const clear = opts.clearance ?? 8;
  const step = opts.step ?? 8;
  const b = opts.bounds;
  const stub = clear + 4;
  const xsSet = new Set<number>();
  const ysSet = new Set<number>();
  for (let x = b.x; x <= b.x + b.w + 0.01; x += step) xsSet.add(Math.round(x));
  for (let y = b.y; y <= b.y + b.h + 0.01; y += step) ysSet.add(Math.round(y));
  const ports = requests.map((r) => ({
    from: portsOf(r.from, r.fromSides, stub),
    to: portsOf(r.to, r.toSides, stub),
  }));
  for (const p of ports)
    for (const q of [...p.from, ...p.to]) {
      xsSet.add(Math.round(q.stub[0]));
      ysSet.add(Math.round(q.stub[1]));
    }
  const xs = [...xsSet].sort((a, c) => a - c);
  const ys = [...ysSet].sort((a, c) => a - c);
  const nx = xs.length;
  const ny = ys.length;
  const blocked = new Uint8Array(nx * ny);
  const near = new Float32Array(nx * ny);
  const inflated = opts.obstacles.map((o) => inflate(o, clear));
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = xs[i]!;
      const y = ys[j]!;
      if (inflated.some((r) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h))
        blocked[j * nx + i] = 1;
      let cost = 0;
      for (const g of opts.guides ?? []) {
        const onX =
          (Math.abs(x - g.x) < 10 || Math.abs(x - g.x - g.w) < 10) &&
          y >= g.y - 10 &&
          y <= g.y + g.h + 10;
        const onY =
          (Math.abs(y - g.y) < 10 || Math.abs(y - g.y - g.h) < 10) &&
          x >= g.x - 10 &&
          x <= g.x + g.w + 10;
        if (onX || onY) cost = Math.max(cost, 4);
      }
      // Keep a little further from boxes than the bare clearance where there is room.
      if (
        opts.obstacles.some(
          (r) =>
            x > r.x - clear - 8 &&
            x < r.x + r.w + clear + 8 &&
            y > r.y - clear - 8 &&
            y < r.y + r.h + clear + 8,
        )
      )
        cost = Math.max(cost, 1);
      near[j * nx + i] = cost;
    }
  // How many routes already use each grid edge (horizontal and vertical separately).
  const usedH = new Uint16Array(nx * ny);
  const usedV = new Uint16Array(nx * ny);
  // The source each used edge belongs to (-1 when shared by several), so a fan-out can share a run.
  const ownH = new Int32Array(nx * ny);
  const ownV = new Int32Array(nx * ny);
  const sources = new Map<string, number>();
  const mark = (horiz: boolean, k: number, src: number) => {
    const used = horiz ? usedH : usedV;
    const own = horiz ? ownH : ownV;
    used[k]!++;
    own[k] = own[k] === 0 || own[k] === src ? src : -1;
  };
  const ix = (x: number) => xs.indexOf(Math.round(x));
  const iy = (y: number) => ys.indexOf(Math.round(y));

  // Which routes leave or enter by each port, so a port is shared only by a fan-out or a fan-in.
  const portUse = new Map<string, Set<string>>();
  const pk = (p: Point) => `${Math.round(p[0])},${Math.round(p[1])}`;
  const portCost = (p: Point, role: string) => {
    const used = portUse.get(pk(p));
    if (!used) return 0;
    return used.has(role) && used.size === 1 ? 0 : 400;
  };
  const out: Point[][] = [];
  const use = (p: Point, role: string) => {
    const set = portUse.get(pk(p)) ?? new Set<string>();
    set.add(role);
    portUse.set(pk(p), set);
  };
  requests.forEach((req, ri) => {
    const { from, to } = ports[ri]!;
    const outRole = `out:${req.from.x},${req.from.y}:${req.style ?? ''}`;
    const inRole = `in:${req.to.x},${req.to.y}:${req.style ?? ''}`;
    if (!sources.has(outRole)) sources.set(outRole, sources.size + 1);
    const src = sources.get(outRole)!;
    if (req.fixed && req.fixed.length >= 2) {
      const f = req.fixed;
      const near = (ps: Port[], p: Point) =>
        ps.reduce((best, q) =>
          Math.hypot(q.port[0] - p[0], q.port[1] - p[1]) <
          Math.hypot(best.port[0] - p[0], best.port[1] - p[1])
            ? q
            : best,
        );
      use(near(from, f[0]!).stub, outRole);
      use(near(to, f[f.length - 1]!).stub, inRole);
      // Mark the grid edges the path runs along.
      for (let s = 1; s < f.length; s++) {
        const a = f[s - 1]!;
        const b = f[s]!;
        if (Math.abs(a[1] - b[1]) < 0.5) {
          const j = ys.indexOf(Math.round(a[1]));
          if (j < 0) continue;
          for (let i = 0; i < nx - 1; i++)
            if (xs[i]! >= Math.min(a[0], b[0]) && xs[i + 1]! <= Math.max(a[0], b[0]))
              mark(true, j * nx + i, src);
        } else if (Math.abs(a[0] - b[0]) < 0.5) {
          const i = xs.indexOf(Math.round(a[0]));
          if (i < 0) continue;
          for (let j = 0; j < ny - 1; j++)
            if (ys[j]! >= Math.min(a[1], b[1]) && ys[j + 1]! <= Math.max(a[1], b[1]))
              mark(false, j * nx + i, src);
        }
      }
      out.push(f);
      return;
    }
    const goals = new Map<number, number>();
    const goalCost = new Map<number, number>();
    for (const t of to) {
      const k = iy(t.stub[1]) * nx + ix(t.stub[0]);
      if (k >= 0) goals.set(k, (t.dir + 2) % 4);
      if (k >= 0) goalCost.set(k, portCost(t.stub, inRole));
    }
    const goalPts = to.map((t) => t.stub);
    const h = (k: number) => {
      const x = xs[k % nx]!;
      const y = ys[Math.floor(k / nx)]!;
      return Math.min(...goalPts.map((g) => Math.abs(g[0] - x) + Math.abs(g[1] - y)));
    };
    const N = nx * ny * 4;
    const dist = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const heap = new Heap();
    for (const f of from) {
      const i = ix(f.stub[0]);
      const j = iy(f.stub[1]);
      if (i < 0 || j < 0) continue;
      const k = j * nx + i;
      const s = k * 4 + f.dir;
      dist[s] = portCost(f.stub, outRole);
      heap.push(s, dist[s]! + h(k));
    }
    let found = -1;
    let foundCost = Infinity;
    for (let guard = 0; guard < N * 2 && heap.size; guard++) {
      const [s, pri] = heap.pop()!;
      if (pri >= foundCost) break;
      const k = s >> 2;
      const d = s & 3;
      const ds = dist[s]!;
      if (pri - h(k) > ds + 1e-6) continue;
      const goalDir = goals.get(k);
      if (goalDir !== undefined) {
        const total =
          ds +
          (goalCost.get(k) ?? 0) +
          (goalDir === d ? 0 : BEND * (d === (goalDir + 2) % 4 ? 3 : 1));
        if (total < foundCost) {
          foundCost = total;
          found = s;
        }
      }
      const i = k % nx;
      const j = (k - i) / nx;
      for (let nd = 0; nd < 4; nd++) {
        if (nd === (d + 2) % 4) continue;
        const ni = i + DIRS[nd]![0];
        const nj = j + DIRS[nd]![1];
        if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
        const nk = nj * nx + ni;
        if (blocked[nk] && !goals.has(nk)) continue;
        const horiz = nd % 2 === 0;
        const len = horiz ? Math.abs(xs[ni]! - xs[i]!) : Math.abs(ys[nj]! - ys[j]!);
        const ek = Math.min(k, nk);
        const own = horiz ? ownH[ek]! : ownV[ek]!;
        const used = own === src ? 0 : horiz ? usedH[ek]! : usedV[ek]!;
        const cross = horiz ? usedV[nk]! : usedH[nk]!;
        const cost =
          len * (1 + used * 3 + near[nk]! * 0.5) + (nd !== d ? BEND : 0) + (cross ? 4 : 0);
        const ns = nk * 4 + nd;
        const nd2 = ds + cost;
        if (nd2 < dist[ns]!) {
          dist[ns] = nd2;
          prev[ns] = s;
          heap.push(ns, nd2 + h(nk));
        }
      }
    }
    if (found < 0) {
      out.push(fallback(req.from, req.to));
      return;
    }
    // Walk back.
    const cells: number[] = [];
    for (let s = found; s >= 0; s = prev[s]!) cells.push(s);
    cells.reverse();
    for (let c = 1; c < cells.length; c++) {
      const a = cells[c - 1]! >> 2;
      const z = cells[c]! >> 2;
      mark(Math.abs(a - z) === 1, Math.min(a, z), src);
    }
    const pts: Point[] = cells.map((s) => {
      const k = s >> 2;
      return [xs[k % nx]!, ys[Math.floor(k / nx)]!];
    });
    const first = from.find(
      (f) => Math.round(f.stub[0]) === pts[0]![0] && Math.round(f.stub[1]) === pts[0]![1],
    );
    const last = to.find(
      (t) =>
        Math.round(t.stub[0]) === pts[pts.length - 1]![0] &&
        Math.round(t.stub[1]) === pts[pts.length - 1]![1],
    );
    if (first) use(first.stub, outRole);
    if (last) use(last.stub, inRole);
    out.push(simplify([...(first ? [first.port] : []), ...pts, ...(last ? [last.port] : [])]));
  });
  return out;
}

interface Port {
  port: Point;
  stub: Point;
  dir: number;
}

function portsOf(r: Rect, sides: Side[] | undefined, stub: number): Port[] {
  const all: Side[] = sides?.length ? sides : ['right', 'bottom', 'left', 'top'];
  return all.map((side) => {
    const d = SIDE_DIR[side];
    const port: Point =
      side === 'right'
        ? [r.x + r.w, Math.round(r.y + r.h / 2)]
        : side === 'left'
          ? [r.x, Math.round(r.y + r.h / 2)]
          : side === 'top'
            ? [Math.round(r.x + r.w / 2), r.y]
            : [Math.round(r.x + r.w / 2), r.y + r.h];
    const [dx, dy] = DIRS[d]!;
    return { port, stub: [port[0] + dx * stub, port[1] + dy * stub], dir: d };
  });
}

function fallback(a: Rect, b: Rect): Point[] {
  const p: Point = [a.x + a.w / 2, a.y + a.h];
  const q: Point = [b.x + b.w / 2, b.y];
  return [p, [p[0], (p[1] + q[1]) / 2], [q[0], (p[1] + q[1]) / 2], q];
}

/** Drop repeated and collinear points. */
export function simplify(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5) continue;
    const prev = out[out.length - 2];
    if (
      prev &&
      last &&
      ((Math.abs(prev[0] - last[0]) < 0.5 && Math.abs(last[0] - p[0]) < 0.5) ||
        (Math.abs(prev[1] - last[1]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5))
    )
      out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

/** A binary min-heap of (state, priority). */
class Heap {
  private items: [number, number][] = [];
  get size(): number {
    return this.items.length;
  }
  push(s: number, p: number): void {
    const a = this.items;
    a.push([s, p]);
    let i = a.length - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (a[up]![1] <= p) break;
      a[i] = a[up]!;
      i = up;
    }
    a[i] = [s, p];
  }
  pop(): [number, number] | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (!a.length || !last) return top;
    let i = 0;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let m = i;
      let mp = last[1];
      if (l < a.length && a[l]![1] < mp) {
        m = l;
        mp = a[l]![1];
      }
      if (r < a.length && a[r]![1] < mp) m = r;
      if (m === i) break;
      a[i] = a[m]!;
      i = m;
    }
    a[i] = last;
    return top;
  }
}
