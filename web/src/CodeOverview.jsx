import { useMemo, useRef, useState } from 'react';
import {
  overviewGraph, overviewRows, overviewLayout, lineWidth, edgeText, partText, OVERVIEW_BOX,
  overviewFit, overviewZoomLimits, zoomAt, keepInSight, isDoubleTap, TAP_SLOP,
} from './codespaceOverview.js';
import { pinchView } from './touch.js';

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const TIP_W = 320; // the box that says what is under the pointer

/**
 * Code Space's overview (see docs/code-space.md): "how is this app put together?". The project's parts are boxes in
 * rows, parts that use others above the parts they rely on, with arrows that get thicker the more two parts are
 * linked (dashed where a loop makes a link go upwards). Pointing at a box or arrow says what is behind it; clicking a
 * box flies into that part in the space (`onOpen(id)`).
 *
 * It starts fitted to the screen. Like the space, the mouse wheel zooms around the pointer and dragging moves it; on a
 * touch screen two fingers pinch to zoom and one finger drags. A drag or pinch never counts as a click on a box.
 * "Fit", or a double click / double tap on an empty spot, brings back the fitted view.
 *
 * `nodes`: Code Space's nodes; `calls`: count calls between classes and functions too; `area`: the room on screen
 * ({ left, top, width, height }); `colourOf(id)`: a part's colour in the space; `comparing`: mark parts with changes.
 */
export function CodeOverview({ nodes, calls, area, colourOf, comparing, onOpen }) {
  const graph = useMemo(() => overviewGraph(nodes, { calls }), [nodes, calls]);
  const { rows, back } = useMemo(() => overviewRows(graph.parts.map((p) => p.id), graph.edges), [graph]);
  const lay = useMemo(() => overviewLayout(rows, graph.edges, back), [rows, graph, back]);
  const [hover, setHover] = useState(null); // { kind: 'part'|'edge', id, x, y }
  const rootRef = useRef(null);

  // Where the picture is ({ x, y, k }): fitted to the screen until the person zooms or moves it. What they did is kept
  // only while the picture and the room keep their size (a new layout or a turned phone fits it again).
  const sizeKey = `${lay.width}x${lay.height}@${area.width}x${area.height}`;
  const fit = overviewFit(lay, area);
  const limits = overviewZoomLimits(lay, area);
  const [own, setOwn] = useState(null); // { key, view }: the view the person zoomed or moved to
  const moved = own?.key === sizeKey;
  const view = moved ? own.view : fit;
  const viewRef = useRef(view);
  viewRef.current = view;
  const setView = (next) => setOwn((o) => {
    const now = o?.key === sizeKey ? o.view : fit;
    return { key: sizeKey, view: keepInSight(typeof next === 'function' ? next(now) : next, lay, area) };
  });
  const toFit = () => { setOwn(null); setHover(null); };
  const at = (ev) => {
    const r = rootRef.current.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

  const onWheel = (e) => {
    setHover(null);
    const p = at(e);
    setView((v) => zoomAt(v, p.x, p.y, Math.exp(-e.deltaY * 0.0015), limits));
  };

  // Two fingers zoom around the point between them (as in the space); while they do, the first finger's drag doesn't
  // move the picture and lifting it doesn't count as a tap.
  const fingers = useRef({ at: new Map(), pinch: null, pinched: false });
  const onTouchDown = (e) => {
    if (e.pointerType !== 'touch') return;
    const f = fingers.current;
    f.at.set(e.pointerId, at(e));
    if (f.at.size === 2) {
      e.stopPropagation();
      setHover(null);
      const [a, b] = [...f.at.values()];
      f.pinch = { view: viewRef.current, a, b };
      f.pinched = true;
    }
    if (f.at.size !== 1) return;
    const move = (ev) => {
      if (!f.at.has(ev.pointerId)) return;
      f.at.set(ev.pointerId, at(ev));
      if (!f.pinch || f.at.size < 2) return;
      const [a1, b1] = [...f.at.values()];
      setView(pinchView(f.pinch.view, f.pinch.a, f.pinch.b, a1, b1, limits));
    };
    const up = (ev) => {
      if (!f.at.delete(ev.pointerId)) return;
      if (f.at.size < 2) f.pinch = null;
      if (f.at.size) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      // after the drag's own pointerup and the box's click (registered or fired after this) have seen it was a pinch
      setTimeout(() => { f.pinched = false; });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // Dragging anywhere moves the picture. A press that doesn't move is a tap: on a box its click opens it (see the
  // box's onClick), on an empty spot two quick ones fit the picture to the screen again.
  const press = useRef({ dragged: false, lastTap: null });
  const onPointerDown = (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    const g = press.current;
    g.dragged = false;
    const start = { cx: e.clientX, cy: e.clientY, ...viewRef.current };
    const onBox = !!e.target.closest('[data-box]');
    const id = e.pointerId;
    const move = (ev) => {
      if (ev.pointerId !== id || fingers.current.pinched) return;
      if (!g.dragged && Math.hypot(ev.clientX - start.cx, ev.clientY - start.cy) < TAP_SLOP) return;
      if (!g.dragged) { g.dragged = true; setHover(null); rootRef.current?.classList.add('grabbing'); }
      setView({ k: start.k, x: start.x + ev.clientX - start.cx, y: start.y + ev.clientY - start.cy });
    };
    const up = (ev) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      rootRef.current?.classList.remove('grabbing');
      if (g.dragged || fingers.current.pinched) {
        g.lastTap = null;
        setTimeout(() => { g.dragged = false; }); // after the click that may follow, which must not open a box
        return;
      }
      if (onBox || ev.type !== 'pointerup') return;
      const tap = { t: ev.timeStamp, ...at(ev) };
      if (isDoubleTap(g.lastTap, tap)) { g.lastTap = null; toFit(); } else g.lastTap = tap;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const open = (id) => {
    if (press.current.dragged || fingers.current.pinched) return;
    onOpen(id);
  };

  const parts = new Map(graph.parts.map((p) => [p.id, p]));
  const edges = new Map(graph.edges.map((e) => [`${e.from}>${e.to}`, e]));
  const nameOf = (id) => parts.get(id)?.node.name ?? id;
  const maxWeight = Math.max(1, ...graph.edges.map((e) => e.weight));

  if (!graph.parts.length) {
    return (
      <div className="cs-focus cs-overview" style={{ left: area.left, top: area.top, width: area.width, height: area.height }}>
        <p className="cs-focus-lonely">There is no code to show here yet.</p>
      </div>
    );
  }

  const track = (kind, id) => (e) => {
    if (!rootRef.current || press.current.dragged || fingers.current.pinch) return;
    setHover({ kind, id, ...at(e) });
  };
  const leave = (id) => () => setHover((h) => (h?.id === id ? null : h));

  const hotPart = hover?.kind === 'part' ? hover.id : null;
  const hotEdge = hover?.kind === 'edge' ? hover.id : null;
  const lineClass = (l) => {
    if (hotEdge) return hotEdge === l.key ? ' on' : ' faint';
    if (!hotPart) return '';
    if (l.from === hotPart) return ' on uses';
    if (l.to === hotPart) return ' on usedby';
    return ' faint';
  };
  const tip = !hover ? null
    : hover.kind === 'part' ? partText(parts.get(hover.id), graph.edges, nameOf, { comparing })
    : edges.has(hover.id) ? edgeText(edges.get(hover.id), nameOf, {
      back: lay.lines.find((l) => l.key === hover.id)?.back,
      mutual: edges.has(`${edges.get(hover.id).to}>${edges.get(hover.id).from}`),
    }) : null;

  return (
    <div ref={rootRef} className="cs-focus cs-overview" style={{ left: area.left, top: area.top, width: area.width, height: area.height }}
         onWheel={onWheel} onPointerDown={onPointerDown} onPointerDownCapture={onTouchDown}>
      <div className="cs-focus-canvas" style={{ width: lay.width, height: lay.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        <svg className="cs-overview-lines" width={lay.width} height={lay.height}>
          <defs>
            {['', 'on', 'uses', 'usedby'].map((m) => (
              <marker key={m} id={`cs-ov-arrow${m ? `-${m}` : ''}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="11" markerHeight="11"
                      markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                <path d="M0,1 L9,5 L0,9 z" className={`cs-ov-arrowhead${m ? ` on ${m}` : ''}`} />
              </marker>
            ))}
          </defs>
          {lay.lines.map((l) => {
            const e = edges.get(l.key);
            const cls = lineClass(l);
            const m = cls.includes('uses') ? 'uses' : cls.includes('usedby') ? 'usedby' : cls.includes('on') ? 'on' : '';
            return (
              <g key={l.key}>
                <path d={l.d} className={`cs-ov-line${l.back ? ' back' : ''}${cls}`} style={{ strokeWidth: lineWidth(e.weight, maxWeight) }}
                      markerEnd={`url(#cs-ov-arrow${m ? `-${m}` : ''})`} />
                <path d={l.d} className="cs-ov-hit" style={{ strokeWidth: Math.max(12, lineWidth(e.weight, maxWeight) + 8) }}
                      onPointerMove={track('edge', l.key)} onPointerLeave={leave(l.key)} />
              </g>
            );
          })}
        </svg>
        {lay.boxes.map((b) => {
          const p = parts.get(b.id);
          const n = p.node;
          const changed = comparing && p.changed > 0;
          return (
            <div key={b.id} className={`cs-fbox subsystem cs-ov-box cs-c${colourOf(b.id)}${hotPart === b.id ? ' hot' : ''}${comparing ? (changed ? ' ov-changed' : ' ch-same') : ''}`}
                 style={{ left: b.x, top: b.y, width: OVERVIEW_BOX.w, height: OVERVIEW_BOX.h }}
                 role="button" tabIndex={0} aria-label={`${n.name}: fly into it`} data-box={b.id}
                 onClick={() => open(b.id)} onKeyDown={(ev) => { if (ev.key === 'Enter') onOpen(b.id); }}
                 onPointerMove={track('part', b.id)} onPointerLeave={leave(b.id)}>
              <div className="cs-fbox-name"><span className="cs-kind-icon subsystem">◌</span> {n.name}</div>
              <div className={`cs-fbox-desc cs-ov-desc${n.description ? '' : ' none'}`}>{n.description ?? 'Not described yet'}</div>
              <div className="cs-ov-foot">
                <span>{plural(p.files, 'file', 'files')}</span>
                {changed && <span className="cs-ov-changed">{plural(p.changed, 'file', 'files')} changed</span>}
              </div>
            </div>
          );
        })}
      </div>
      {tip && (
        <div className="cs-ov-tip" style={{
          left: hover.x + 14 + TIP_W > area.width ? Math.max(4, hover.x - TIP_W - 10) : hover.x + 14,
          top: hover.y + 16,
          maxWidth: TIP_W,
        }}>
          {tip.split('\n').map((t, i) => <div key={i} className={i ? 'muted' : ''}>{t}</div>)}
        </div>
      )}
      {moved && (
        <button className="cs-ov-fit" onClick={toFit} title="Show the overview fitted to the screen again (or double-click an empty spot)">
          ⤢ Fit
        </button>
      )}
    </div>
  );
}
