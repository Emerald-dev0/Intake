export interface Pt { x: number; y: number }

export interface LaceLayout {
  top: Pt[];
  bottom: Pt[];
  knot: Pt;
  eyelet: number;
  width: number;
  compact: boolean;
}

export interface Tail {
  x: Float64Array;
  y: Float64Array;
  px: Float64Array;
  py: Float64Array;
  restX: Float64Array;
  restY: Float64Array;
  seg: number;
}

export const clamp01 = (value: number): number => (value > 0 ? (value < 1 ? value : 1) : 0);

const round = (value: number): number => Math.round(value * 100) / 100;

export function eyeletCount(width: number): number {
  if (width < 560) return 4;
  if (width < 900) return 5;
  return 7;
}

// Eyelets sit in two rows across the seam; the right end is kept free for the bow.
export function layoutLace(width: number, topY: number, bottomY: number): LaceLayout {
  const count = eyeletCount(width);
  const compact = width < 560;
  const start = width * (compact ? 0.15 : 0.13);
  const end = width * (compact ? 0.66 : 0.7);
  const step = (end - start) / (count - 1);
  const xs = Array.from({ length: count }, (_, i) => start + step * i);
  return {
    top: xs.map(x => ({ x, y: topY })),
    bottom: xs.map(x => ({ x, y: bottomY })),
    knot: { x: end + Math.min(step * 0.62, compact ? 46 : 92), y: (topY + bottomY) / 2 },
    eyelet: compact ? 8.5 : 11,
    width: compact ? 7 : 9,
    compact,
  };
}

export interface Strand { from: Pt; to: Pt }

// Criss-cross lacing seen from above: a straight bar at the first pair, then an X between each
// pair. `under` strands are drawn first so every `over` strand visibly crosses on top of one.
export function strands(layout: LaceLayout): { bar: Strand; under: Strand[]; over: Strand[]; ends: Strand[] } {
  const { top, bottom, knot } = layout;
  const last = top.length - 1;
  const under: Strand[] = [];
  const over: Strand[] = [];
  for (let i = 0; i < last; i++) {
    under.push({ from: top[i]!, to: bottom[i + 1]! });
    over.push({ from: bottom[i]!, to: top[i + 1]! });
  }
  return {
    bar: { from: top[0]!, to: bottom[0]! },
    under,
    over,
    ends: [{ from: top[last]!, to: knot }, { from: bottom[last]!, to: knot }],
  };
}

export function partialPath(list: Strand[], fraction: (index: number) => number): string {
  let d = '';
  list.forEach((strand, index) => {
    const f = clamp01(fraction(index));
    if (f <= 0) return;
    const x = strand.from.x + (strand.to.x - strand.from.x) * f;
    const y = strand.from.y + (strand.to.y - strand.from.y) * f;
    d += `M${round(strand.from.x)} ${round(strand.from.y)}L${round(x)} ${round(y)}`;
  });
  return d;
}

// A bow loop: a teardrop leaving the knot along `angle`, `size` scales it in as the bow ties.
export function loopPath(knot: Pt, angle: number, length: number, girth: number, size: number): string {
  if (size <= 0) return '';
  const l = length * size;
  const g = girth * size;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const nx = -dy;
  const ny = dx;
  const tip = { x: knot.x + dx * l, y: knot.y + dy * l };
  const p = (x: number, y: number) => `${round(x)} ${round(y)}`;
  return `M${p(knot.x, knot.y)}C${p(knot.x + dx * l * 0.3 + nx * g, knot.y + dy * l * 0.3 + ny * g)} ${p(tip.x + nx * g * 0.95, tip.y + ny * g * 0.95)} ${p(tip.x, tip.y)}`
    + `C${p(tip.x - nx * g * 0.95, tip.y - ny * g * 0.95)} ${p(knot.x + dx * l * 0.3 - nx * g, knot.y + dy * l * 0.3 - ny * g)} ${p(knot.x, knot.y)}`;
}

// A loose end lying on the surface: it leaves the knot along `angle` and curls by `bend` per segment.
export function makeTail(anchor: Pt, angle: number, length: number, points: number, bend: number): Tail {
  const seg = length / (points - 1);
  const x = new Float64Array(points);
  const y = new Float64Array(points);
  let heading = angle;
  x[0] = anchor.x;
  y[0] = anchor.y;
  for (let i = 1; i < points; i++) {
    x[i] = x[i - 1]! + Math.cos(heading) * seg;
    y[i] = y[i - 1]! + Math.sin(heading) * seg;
    heading += bend;
  }
  return { x, y, px: Float64Array.from(x), py: Float64Array.from(y), restX: Float64Array.from(x), restY: Float64Array.from(y), seg };
}

// The lace lies flat: no gravity, only friction. While a point is held it follows the pointer and the
// rest of the tail follows it; once let go, the tail eases back to where it lay.
export function stepTail(tail: Tail, anchor: Pt, iterations: number, drag: { i: number; x: number; y: number } | null): void {
  const n = tail.x.length;
  const attract = drag ? 0 : 0.07;
  for (let i = 0; i < n; i++) {
    tail.px[i] = tail.x[i]!;
    tail.py[i] = tail.y[i]!;
    if (i === 0) { tail.x[0] = anchor.x; tail.y[0] = anchor.y; continue; }
    if (drag && drag.i === i) { tail.x[i] = drag.x; tail.y[i] = drag.y; continue; }
    const vx = (tail.x[i]! - tail.px[i]!) * 0.82;
    const vy = (tail.y[i]! - tail.py[i]!) * 0.82;
    tail.x[i] = tail.x[i]! + vx + (tail.restX[i]! - tail.x[i]!) * attract;
    tail.y[i] = tail.y[i]! + vy + (tail.restY[i]! - tail.y[i]!) * attract;
  }
  for (let k = 0; k < iterations; k++) {
    for (let i = 0; i < n - 1; i++) {
      const fixedA = i === 0 || (drag !== null && drag.i === i);
      const fixedB = drag !== null && drag.i === i + 1;
      if (fixedA && fixedB) continue;
      const dx = tail.x[i + 1]! - tail.x[i]!;
      const dy = tail.y[i + 1]! - tail.y[i]!;
      const d = Math.hypot(dx, dy) || 1e-6;
      const diff = (d - tail.seg) / d;
      if (fixedA) { tail.x[i + 1] = tail.x[i + 1]! - dx * diff; tail.y[i + 1] = tail.y[i + 1]! - dy * diff; }
      else if (fixedB) { tail.x[i] = tail.x[i]! + dx * diff; tail.y[i] = tail.y[i]! + dy * diff; }
      else {
        tail.x[i] = tail.x[i]! + dx * diff * 0.5; tail.y[i] = tail.y[i]! + dy * diff * 0.5;
        tail.x[i + 1] = tail.x[i + 1]! - dx * diff * 0.5; tail.y[i + 1] = tail.y[i + 1]! - dy * diff * 0.5;
      }
    }
  }
}

export function distanceFromRest(tail: Tail): number {
  let far = 0;
  for (let i = 0; i < tail.x.length; i++) far = Math.max(far, Math.abs(tail.x[i]! - tail.restX[i]!) + Math.abs(tail.y[i]! - tail.restY[i]!));
  return far;
}

export function tailMotion(tail: Tail): number {
  let motion = 0;
  for (let i = 0; i < tail.x.length; i++) {
    motion = Math.max(motion, Math.abs(tail.x[i]! - tail.px[i]!) + Math.abs(tail.y[i]! - tail.py[i]!));
  }
  return motion;
}

// A smooth curve through the points (quadratic midpoints), so a few points still look like rope.
export function smoothPath(xs: ArrayLike<number>, ys: ArrayLike<number>, upTo: number = xs.length): string {
  const n = Math.min(xs.length, ys.length, upTo);
  if (n < 2) return '';
  let d = `M${round(xs[0]!)} ${round(ys[0]!)}`;
  for (let i = 1; i < n - 1; i++) {
    d += `Q${round(xs[i]!)} ${round(ys[i]!)} ${round((xs[i]! + xs[i + 1]!) / 2)} ${round((ys[i]! + ys[i + 1]!) / 2)}`;
  }
  return `${d}L${round(xs[n - 1]!)} ${round(ys[n - 1]!)}`;
}

export function nearestPoint(tail: Tail, x: number, y: number, reach: number): number {
  let best = -1;
  let bestDistance = reach * reach;
  for (let i = 1; i < tail.x.length; i++) {
    const d = (tail.x[i]! - x) ** 2 + (tail.y[i]! - y) ** 2;
    if (d < bestDistance) { bestDistance = d; best = i; }
  }
  return best;
}

// How far the footer has come into view, 0 to 1. Already on screen reads 1.
export function scrollProgress(top: number, height: number, viewport: number): number {
  if (!(viewport > 0) || !Number.isFinite(top)) return 1;
  const span = Math.max(1, Math.min(height > 0 ? height : viewport, viewport) * 0.55);
  return clamp01((viewport - top) / span);
}

export function easeToward(current: number, target: number, dt: number, rate: number): number {
  const want = (target - current) * (1 - Math.exp(-Math.max(0, dt) * 5));
  const cap = Math.max(0, rate) * Math.max(0, dt);
  const next = current + Math.max(-cap, Math.min(cap, want));
  return Math.abs(target - next) < 0.0005 ? target : clamp01(next);
}
