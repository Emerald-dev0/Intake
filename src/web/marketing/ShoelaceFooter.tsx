import { useCallback, useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  distanceFromRest, easeToward, layoutLace, loopPath, makeTail, nearestPoint, partialPath, scrollProgress, smoothPath, stepTail, strands, tailMotion,
  clamp01, type LaceLayout, type Pt, type Tail,
} from './shoelace.ts';

interface Sim {
  layout: LaceLayout | null;
  progress: number;
  tails: [Tail, Tail] | null;
  raf: number;
  last: number;
  acc: number;
  visible: boolean;
  reduced: boolean;
  drag: { tail: 0 | 1; i: number; x: number; y: number } | null;
}

const TAIL_ANGLES = [Math.PI * 0.68, Math.PI * 0.3] as const;
const TAIL_BEND = [0.07, -0.09] as const;
const LOOP_ANGLES = [-Math.PI * 0.86, -Math.PI * 0.13] as const;
const TAIL_OFFSET = [-4, 4] as const;

const anchorOf = (knot: Pt, index: number): Pt => ({ x: knot.x + TAIL_OFFSET[index === 0 ? 0 : 1], y: knot.y + 2 });

function setD(group: SVGGElement | null, d: string): void {
  if (!group) return;
  for (const path of Array.from(group.querySelectorAll('path'))) path.setAttribute('d', d);
}

function LaceLayers({ width, innerRef }: { width: number; innerRef: (node: SVGGElement | null) => void }) {
  return (
    <g ref={innerRef}>
      <path className="lace-shadow" strokeWidth={width + 1} transform="translate(1.2 2.6)" />
      <path className="lace-edge" strokeWidth={width} />
      <path className="lace-strand" strokeWidth={width - 2} />
      <path className="lace-rib" strokeWidth={Math.max(1, width - 3.4)} strokeDasharray="1.1 2.4" />
      <path className="lace-rib-dark" strokeWidth={Math.max(1, width - 3.4)} strokeDasharray="1.1 2.4" strokeDashoffset={1.7} />
      <path className="lace-sheen" strokeWidth={1.1} transform="translate(0 -0.7)" />
    </g>
  );
}

function Eyelet({ at, r, uid }: { at: Pt; r: number; uid: string }) {
  return (
    <g transform={`translate(${at.x} ${at.y})`}>
      <circle r={r + 3} cy={1.6} fill="rgba(0,0,0,0.2)" />
      <circle r={r} fill={`url(#${uid}-metal)`} />
      <circle r={r} fill="none" stroke="rgba(0,0,0,0.45)" strokeWidth={0.8} />
      <circle r={r * 0.66} fill={`url(#${uid}-inner)`} />
      <circle r={r * 0.44} fill="#0b0b0a" />
      <path d={`M${-r * 0.62} ${-r * 0.42}A${r * 0.76} ${r * 0.76} 0 0 1 ${-r * 0.1} ${-r * 0.76}`} fill="none" stroke="rgba(255,255,255,0.8)" strokeWidth={1.4} strokeLinecap="round" />
    </g>
  );
}

export function ShoelaceFooter({ cta, children }: { cta: ReactNode; children: ReactNode }) {
  const uid = useId().replace(/:/g, '');
  const rootRef = useRef<HTMLElement>(null);
  const topSeam = useRef<HTMLDivElement>(null);
  const bottomSeam = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const groups = useRef<Record<string, SVGGElement | null>>({});
  const aglets = useRef<[SVGLineElement | null, SVGLineElement | null]>([null, null]);
  const hits = useRef<[SVGPathElement | null, SVGPathElement | null]>([null, null]);
  const knotRef = useRef<SVGEllipseElement>(null);
  const [layout, setLayout] = useState<LaceLayout | null>(null);
  const sim = useRef<Sim>({ layout: null, progress: 0, tails: null, raf: 0, last: 0, acc: 0, visible: false, reduced: false, drag: null });

  const draw = useCallback(() => {
    const s = sim.current;
    const lay = s.layout;
    if (!lay) return;
    const parts = strands(lay);
    const pairs = parts.under.length;
    const units = pairs + 3;
    const u = s.progress * units;
    setD(groups.current.under ?? null, partialPath([parts.bar], () => u) + partialPath(parts.under, i => u - 1 - i));
    setD(groups.current.over ?? null, partialPath(parts.over, i => u - 1 - i));
    const bow = clamp01(u - pairs - 2);
    const length = lay.compact ? 46 : 74;
    const girth = lay.compact ? 16 : 26;
    setD(groups.current.bow ?? null, partialPath(parts.ends, () => u - pairs - 1)
      + loopPath(lay.knot, LOOP_ANGLES[0], length, girth, bow) + loopPath(lay.knot, LOOP_ANGLES[1], length, girth, bow));
    knotRef.current?.setAttribute('opacity', bow > 0.15 ? '1' : '0');
    for (const index of [0, 1] as const) {
      const tail = s.tails?.[index];
      setD(groups.current[`tail${index}`] ?? null, tail ? smoothPath(tail.x, tail.y) : '');
      hits.current[index]?.setAttribute('d', tail ? smoothPath(tail.x, tail.y) : '');
      const aglet = aglets.current[index];
      if (!aglet) continue;
      if (!tail) { aglet.setAttribute('opacity', '0'); continue; }
      const n = tail.x.length;
      const ex = tail.x[n - 1]!; const ey = tail.y[n - 1]!;
      const dx = ex - tail.x[n - 2]!; const dy = ey - tail.y[n - 2]!;
      const d = Math.hypot(dx, dy) || 1;
      const tip = lay.compact ? 9 : 13;
      aglet.setAttribute('x1', String(ex - (dx / d) * tip));
      aglet.setAttribute('y1', String(ey - (dy / d) * tip));
      aglet.setAttribute('x2', String(ex));
      aglet.setAttribute('y2', String(ey));
      aglet.setAttribute('opacity', '1');
    }
  }, []);

  const tick = useCallback((now: number) => {
    const s = sim.current;
    s.raf = 0;
    const root = rootRef.current;
    const lay = s.layout;
    if (!root || !lay) return;
    const dt = Math.min(0.05, s.last ? (now - s.last) / 1000 : 0.016);
    s.last = now;
    const rect = root.getBoundingClientRect();
    const target = scrollProgress(rect.top, rect.height, window.innerHeight);
    s.progress = s.reduced ? target : easeToward(s.progress, target, dt, 0.9);

    const pairs = lay.top.length - 1;
    const tied = s.progress * (pairs + 3) >= pairs + 3 - 0.001;
    const compact = lay.compact;
    if (tied && !s.tails) {
      const points = compact ? 9 : 14;
      s.tails = [
        makeTail(anchorOf(lay.knot, 0), TAIL_ANGLES[0], compact ? 70 : 118, points, TAIL_BEND[0]),
        makeTail(anchorOf(lay.knot, 1), TAIL_ANGLES[1], compact ? 54 : 92, points, TAIL_BEND[1]),
      ];
    }
    if (!tied && s.tails) s.tails = null;

    if (s.tails && !s.reduced) {
      s.acc += dt;
      while (s.acc >= 1 / 60) {
        s.acc -= 1 / 60;
        s.tails.forEach((tail, index) => {
          const drag = s.drag && s.drag.tail === index ? s.drag : null;
          stepTail(tail, anchorOf(lay.knot, index), compact ? 6 : 10, drag);
        });
      }
    }
    draw();

    const moving = s.tails ? Math.max(tailMotion(s.tails[0]), tailMotion(s.tails[1])) : 0;
    const away = s.tails ? Math.max(distanceFromRest(s.tails[0]), distanceFromRest(s.tails[1])) : 0;
    const busy = s.progress !== target || moving > 0.02 || away > 0.3 || !!s.drag;
    if (s.visible && busy && typeof requestAnimationFrame !== 'undefined') s.raf = requestAnimationFrame(tick);
  }, [draw]);

  // Test runners and some embedded browsers have no requestAnimationFrame: draw the finished lace.
  const wake = useCallback(() => {
    const s = sim.current;
    if (typeof requestAnimationFrame === 'undefined') {
      s.progress = 1;
      draw();
      return;
    }
    if (!s.raf && s.visible) {
      s.last = 0;
      s.raf = requestAnimationFrame(tick);
    }
  }, [tick, draw]);

  useEffect(() => {
    const s = sim.current;
    const root = rootRef.current;
    if (!root) return undefined;
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    s.reduced = !!motion?.matches;

    const measure = () => {
      const box = root.getBoundingClientRect();
      const top = topSeam.current?.getBoundingClientRect();
      const bottom = bottomSeam.current?.getBoundingClientRect();
      if (!top || !bottom || box.width === 0) return;
      const next = layoutLace(box.width, top.top + top.height / 2 - box.top, bottom.top + bottom.height / 2 - box.top);
      s.layout = next;
      s.tails = null;
      svgRef.current?.setAttribute('width', String(box.width));
      svgRef.current?.setAttribute('height', String(box.height));
      setLayout(next);
      draw();
      wake();
    };
    measure();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    resize?.observe(root);
    const onScroll = () => wake();
    window.addEventListener('scroll', onScroll, { passive: true });
    const visibility = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      s.visible = entries.some(entry => entry.isIntersecting);
      if (s.visible) wake();
    }, { threshold: 0.05 });
    if (visibility) visibility.observe(root); else { s.visible = true; wake(); }
    return () => {
      resize?.disconnect();
      visibility?.disconnect();
      window.removeEventListener('scroll', onScroll);
      if (s.raf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(s.raf);
      s.raf = 0;
    };
  }, [draw, wake]);

  const local = (event: ReactPointerEvent): Pt => {
    const box = rootRef.current?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };

  const onTailDown = (index: 0 | 1) => (event: ReactPointerEvent<SVGPathElement>) => {
    const s = sim.current;
    const tail = s.tails?.[index];
    if (!tail) return;
    const at = local(event);
    const i = nearestPoint(tail, at.x, at.y, 30);
    if (i < 1) return;
    s.drag = { tail: index, i, x: at.x, y: at.y };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* drag still works without capture */ }
    wake();
  };
  const onTailMove = (event: ReactPointerEvent<SVGPathElement>) => {
    const s = sim.current;
    if (!s.drag) return;
    const at = local(event);
    s.drag.x = at.x;
    s.drag.y = at.y;
    wake();
  };
  const onTailUp = () => {
    sim.current.drag = null;
    wake();
  };

  const width = layout?.width ?? 9;
  const register = (key: string) => (node: SVGGElement | null) => { groups.current[key] = node; };

  return (
    <footer className="lace" ref={rootRef}>
      <section className="lace-flap">
        <div className="lace-flap__content">{cta}</div>
        <div className="lace-seam lace-seam--top" ref={topSeam} aria-hidden="true" />
      </section>
      <div className="lace-body">
        <div className="lace-seam lace-seam--bottom" ref={bottomSeam} aria-hidden="true" />
        {children}
      </div>
      <svg ref={svgRef} className="lace-overlay" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={`${uid}-metal`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f3f1ec" />
            <stop offset="0.32" stopColor="#9c9993" />
            <stop offset="0.56" stopColor="#2b2a27" />
            <stop offset="0.82" stopColor="#c9c5bc" />
            <stop offset="1" stopColor="#3a3935" />
          </linearGradient>
          <linearGradient id={`${uid}-inner`} x1="1" y1="1" x2="0" y2="0">
            <stop offset="0" stopColor="#d9d5cc" />
            <stop offset="0.5" stopColor="#55534e" />
            <stop offset="1" stopColor="#151513" />
          </linearGradient>
        </defs>
        {layout && [...layout.top, ...layout.bottom].map((at, index) => <Eyelet key={index} at={at} r={layout.eyelet} uid={uid} />)}
        <LaceLayers width={width} innerRef={register('under')} />
        <LaceLayers width={width} innerRef={register('over')} />
        <LaceLayers width={width} innerRef={register('tail0')} />
        <LaceLayers width={width} innerRef={register('tail1')} />
        <LaceLayers width={width} innerRef={register('bow')} />
        {layout && <ellipse ref={knotRef} className="lace-knot" cx={layout.knot.x} cy={layout.knot.y} rx={width * 1.05} ry={width * 0.8} opacity={0} />}
        {([0, 1] as const).map(index => (
          <line key={index} ref={node => { aglets.current[index] = node; }} className="lace-aglet" strokeWidth={width + 0.6} opacity={0} />
        ))}
        {([0, 1] as const).map(index => (
          <path
            key={index}
            ref={node => { hits.current[index] = node; }}
            className="lace-hit"
            onPointerDown={onTailDown(index)}
            onPointerMove={onTailMove}
            onPointerUp={onTailUp}
            onPointerCancel={onTailUp}
          />
        ))}
      </svg>
    </footer>
  );
}
