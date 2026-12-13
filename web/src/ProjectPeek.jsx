import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl, projectIdFromPath, projectPage } from './api.js';
import {
  PEEK, arrivingFrom, edgeUnderPointer, peekProgress, peekSketch, peekWords, projectNeighbours, pushPastEdge,
  rememberArrival, takeArrival, wheelPixels,
} from './projectPeek.js';

// What the pointer may be over for the strip to show by itself near the top or bottom of the picture: the open
// background of the picture (not a branch, a button or a window), or the strip itself.
const onOpenPicture = (target, svg) =>
  !!target && (target === svg || !!target.classList?.contains('bg') || !!target.closest?.('.project-peek'));

/** How much of the picture's top the top bar covers (pixels), so the top strip and its band start below it. */
function topInset(svg) {
  const r = svg?.getBoundingClientRect();
  const bar = typeof document === 'undefined' ? null : document.querySelector('.topbar')?.getBoundingClientRect();
  if (!r || !bar) return 0;
  return Math.max(0, Math.min(r.height / 3, bar.bottom - r.top));
}

// What sits along the bottom of the picture that the bottom strip keeps clear of (the colour key, the task list's
// buttons): on a phone they span the width, so the strip goes just above them.
const BOTTOM_OBSTACLES = '.legend-key, .tasks-dock';

/** How far up from the picture's bottom the bottom strip sits (pixels), to stay clear of BOTTOM_OBSTACLES under it. */
function bottomInset(svg) {
  const r = svg?.getBoundingClientRect();
  if (!r || typeof document === 'undefined') return 0;
  const half = Math.min(210, (r.width - 24) / 2); // the strip's half-width (see .project-peek in styles.css)
  const mid = r.left + r.width / 2;
  let lift = 0;
  for (const el of document.querySelectorAll(BOTTOM_OBSTACLES)) {
    const b = el.getBoundingClientRect();
    if (!b.width || b.right <= mid - half || b.left >= mid + half || b.top < r.top + r.height / 2) continue;
    lift = Math.max(lift, r.bottom - b.top + 8);
  }
  return Math.min(lift, r.height / 3);
}

// Where the person came from, read once when the page opens (from the address, as the project's state isn't here
// yet); the note is used up at once, so a reload later opens the usual way.
const ARRIVAL = typeof window === 'undefined' ? null : takeArrival(window.sessionStorage, projectIdFromPath());

const SLIDE_MS = 380; // how long the picture takes to slide away before the other project's page opens
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Moving between the open projects by pushing past the top or bottom of the branch picture (see projectPeek.js for
 * the rules). App.jsx calls `panStart`/`panMove`/`panEnd` from its pan, and `wheel` from its wheel handler (it
 * returns true when the turn pushed the strip, so the picture doesn't zoom then); it draws `strip` in the stage and
 * gives the stage `stageClass` (the slide away, and the slide in after arriving). `arrival`: where the person came
 * from when the page opened ('above', 'below' or null), for placing the picture the first time (see arrivalView).
 *
 * `svgRef`: the picture; `graph`: its layout ({ minY, maxY }); `viewRef`: the current { x, y, k }; `setView`.
 */
export function useProjectPeek({ svgRef, graph, viewRef, setView, projects, currentId }) {
  const neighbours = useMemo(() => projectNeighbours(projects, currentId), [projects, currentId]);
  const near = useRef(neighbours);
  near.current = neighbours;
  const graphRef = useRef(graph);
  graphRef.current = graph;
  // { side, progress, mode: 'rest' (shown, not pushed), 'push' or 'go', touch }
  const [peek, setPeek] = useState(null);
  const peekRef = useRef(peek);
  peekRef.current = peek;
  const timers = useRef({ linger: null, wheel: null, go: null, spring: 0 });
  const wheelPush = useRef({ side: null, px: 0 });
  const going = useRef(false);
  const [summaries, setSummaries] = useState({});
  const asked = useRef(new Set());

  const arrival = ARRIVAL;
  const [arriving, setArriving] = useState(arrival);
  useEffect(() => {
    if (!arriving) return undefined;
    const t = setTimeout(() => setArriving(null), 700);
    return () => clearTimeout(t);
  }, [arriving]);

  // Coming back with the browser's Back button may show this page as it was left, mid-slide: put it right.
  useEffect(() => {
    const onShow = (e) => {
      if (!e.persisted) return;
      going.current = false;
      setPeek(null);
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  useEffect(() => () => {
    clearTimeout(timers.current.linger);
    clearTimeout(timers.current.wheel);
    clearTimeout(timers.current.go);
    cancelAnimationFrame(timers.current.spring);
  }, []);

  const shown = peek && neighbours[peek.side] ? peek : null;
  const project = shown ? neighbours[shown.side] : null;

  // The light summary for the sketch, asked once per project when its strip first shows.
  useEffect(() => {
    const id = project?.id;
    if (!id || asked.current.has(id)) return;
    asked.current.add(id);
    fetch(apiUrl('/api/peek', id))
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => s && setSummaries((all) => ({ ...all, [id]: s })))
      .catch(() => {});
  }, [project?.id]);

  const hide = useCallback(() => {
    clearTimeout(timers.current.linger);
    setPeek((p) => (p?.mode === 'go' ? p : null));
  }, []);

  const go = useCallback((side) => {
    const target = near.current[side];
    if (!target || going.current) return;
    going.current = true;
    clearTimeout(timers.current.linger);
    clearTimeout(timers.current.wheel);
    setPeek({ side, progress: 1, mode: 'go' });
    rememberArrival(window.sessionStorage, target.id, arrivingFrom(side));
    timers.current.go = setTimeout(() => window.location.assign(projectPage(target.id)), reducedMotion() ? 0 : SLIDE_MS);
  }, []);

  // The picture eases back to where the push started to resist (`toY`), when let go too early.
  const springBack = useCallback((toY) => {
    cancelAnimationFrame(timers.current.spring);
    const from = viewRef.current.y;
    if (!Number.isFinite(toY) || Math.abs(toY - from) < 0.5) return;
    if (reducedMotion()) { setView((v) => ({ ...v, y: toY })); return; }
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / 220);
      const eased = 1 - (1 - t) ** 3;
      setView((v) => ({ ...v, y: from + (toY - from) * eased }));
      if (t < 1) timers.current.spring = requestAnimationFrame(step);
    };
    timers.current.spring = requestAnimationFrame(step);
  }, [setView, viewRef]);

  // ---- panning (mouse or finger) ----
  const panStart = useCallback((view, pointerType) => {
    cancelAnimationFrame(timers.current.spring);
    const g = graphRef.current;
    const touch = pointerType === 'touch' || pointerType === 'pen';
    const height = svgRef.current?.getBoundingClientRect().height ?? 0;
    const has = near.current.above || near.current.below;
    if (!g || !height || !has) return null;
    return {
      touch,
      height,
      threshold: touch ? PEEK.push.touch : PEEK.push.mouse,
      start: { top: view.y + g.minY * view.k, bottom: view.y + g.maxY * view.k },
      last: null,
    };
  }, [svgRef]);

  /** The view a pan should show (`raw`: where plain panning would put it), pushing the strip when past an edge. */
  const panMove = useCallback((session, raw) => {
    const g = graphRef.current;
    if (!session || !g || going.current) return raw;
    const r = pushPastEdge({ y: raw.y, k: raw.k, minY: g.minY, maxY: g.maxY, height: session.height, start: session.start,
      neighbours: near.current, threshold: session.threshold });
    session.last = r;
    if (r.side) {
      clearTimeout(timers.current.linger);
      setPeek({ side: r.side, progress: r.progress, mode: 'push', touch: session.touch });
    } else if (peekRef.current?.mode === 'push') {
      setPeek(null);
    }
    return { ...raw, y: r.y };
  }, []);

  /** The pan ended (`cancelled`: taken over by a pinch, or by the browser): open the other project, or spring back. */
  const panEnd = useCallback((session, { cancelled = false } = {}) => {
    const r = session?.last;
    if (!r?.side || going.current) return;
    if (!cancelled && r.progress >= 1) { go(r.side); return; }
    if (!cancelled) springBack(r.rest);
    // The strip stays a moment, faint, so it can still be clicked or tapped.
    setPeek({ side: r.side, progress: 0, mode: 'rest', touch: session.touch });
    clearTimeout(timers.current.linger);
    timers.current.linger = setTimeout(hide, PEEK.linger);
  }, [go, springBack, hide]);

  // ---- the pointer near the top or bottom shows the strip by itself (a mouse) ----
  const edgeAt = useCallback((clientY) => {
    const svg = svgRef.current;
    const g = graphRef.current;
    const v = viewRef.current;
    if (!svg || !g) return null;
    const r = svg.getBoundingClientRect();
    return edgeUnderPointer({ py: clientY - r.top, top: v.y + g.minY * v.k, bottom: v.y + g.maxY * v.k, height: r.height,
      topInset: topInset(svg), neighbours: near.current });
  }, [svgRef, viewRef]);

  useEffect(() => {
    if (!neighbours.above && !neighbours.below) return undefined;
    const onMove = (e) => {
      if (e.pointerType === 'touch' || going.current) return;
      const p = peekRef.current;
      if (p?.mode === 'push' || p?.mode === 'go' || e.buttons) return;
      const target = e.target instanceof Element ? e.target : null;
      const onStrip = !!target?.closest('.project-peek');
      const side = onStrip ? p?.side : onOpenPicture(target, svgRef.current) ? edgeAt(e.clientY) : null;
      if (side) {
        clearTimeout(timers.current.linger);
        if (p?.side !== side || p?.mode !== 'rest') setPeek({ side, progress: 0, mode: 'rest', touch: false });
      } else if (p?.mode === 'rest' && !p.touch && !wheelPush.current.px) {
        setPeek(null);
      }
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [neighbours.above, neighbours.below, edgeAt, svgRef]);

  // ---- the wheel: turning it towards the edge while the strip shows pushes it ----
  const wheel = useCallback((e) => {
    if (going.current) return true;
    if (e.ctrlKey) return false; // a pinch on a touchpad: always zooms
    const p = peekRef.current;
    const onStrip = e.target instanceof Element && !!e.target.closest('.project-peek');
    const side = onStrip ? p?.side : edgeAt(e.clientY);
    const w = wheelPush.current;
    if (!side) {
      if (w.px) { w.px = 0; w.side = null; setPeek(null); }
      return false;
    }
    const d = wheelPixels(e, svgRef.current?.getBoundingClientRect().height);
    const towards = side === 'above' ? d < 0 : d > 0;
    if (w.side !== side) { w.side = side; w.px = 0; }
    if (!towards && !w.px) return false; // turning away from an edge that isn't pushed: zoom as usual
    w.px = Math.max(0, w.px + (towards ? Math.abs(d) : -Math.abs(d)));
    const progress = peekProgress(w.px, PEEK.push.wheel);
    if (progress >= 1) { w.px = 0; go(side); return true; }
    setPeek({ side, progress, mode: w.px ? 'push' : 'rest', touch: false });
    clearTimeout(timers.current.wheel);
    // Stopping before the end springs back.
    timers.current.wheel = setTimeout(() => {
      w.px = 0;
      setPeek((q) => (q?.mode === 'push' ? { ...q, progress: 0, mode: 'rest' } : q));
    }, PEEK.wheelRest);
    return true;
  }, [edgeAt, go, svgRef]);

  const stageClass = [
    peek?.mode === 'go' ? `peek-go-${peek.side}` : '',
    arriving ? `peek-arrive-from-${arriving}` : '',
  ].filter(Boolean).join(' ');

  const strip = shown && project ? (
    <ProjectPeek side={shown.side} name={project.name} progress={shown.progress} mode={shown.mode} touch={!!shown.touch}
                 summary={summaries[project.id] ?? null} onGo={() => go(shown.side)}
                 top={topInset(svgRef.current)} bottom={bottomInset(svgRef.current)} onWheel={wheel} />
  ) : null;

  return { neighbours, panStart, panMove, panEnd, wheel, strip, stageClass, arrival };
}

/**
 * The faint strip at the top (`side` 'above') or bottom ('below') of the picture: the neighbouring project's name and
 * a dimmed sketch of its main line, filling as the push goes on (`progress` 0–1). `mode`: 'rest', 'push' or 'go'
 * (opening it: the strip spreads out). `top`: how far down the top strip sits (below the top bar); `bottom`: how far
 * up the bottom one sits (above the task list's buttons on a phone). Clicking it opens the project at once (`onGo`).
 */
export function ProjectPeek({ side, name, progress = 0, mode = 'rest', touch = false, summary = null, top = 0, bottom = 0, onGo, onWheel }) {
  const sketch = useMemo(() => peekSketch(summary, 240, 24), [summary]);
  const words = peekWords({ name, mode, progress, touch });
  return (
    <button type="button" className={`project-peek ${side} ${mode}${side === 'below' && bottom ? ' lifted' : ''}`} onClick={onGo}
            style={{ '--peek': progress, '--peek-top': `${top}px`, '--peek-bottom': `${bottom}px` }}
            onWheel={onWheel} title={`Open ${name}`} aria-label={`Open ${name}`}>
      <span className="project-peek-fill" aria-hidden="true" />
      <span className="project-peek-arrow" aria-hidden="true">{side === 'above' ? '↑' : '↓'}</span>
      <svg className="project-peek-sketch" viewBox="0 0 240 24" aria-hidden="true">
        <path className="main" d={sketch.line} />
        {sketch.stubs.map((d, i) => <path key={i} className="stub" d={d} />)}
        {sketch.dots.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={3} />)}
      </svg>
      <span className="project-peek-name">{name}</span>
      <span className="project-peek-say">{words}</span>
    </button>
  );
}
