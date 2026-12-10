import { useEffect, useMemo, useRef, useState } from 'react';
import { overviewGraph, overviewRows, overviewLayout, lineWidth, edgeText, partText, OVERVIEW_BOX } from './codespaceOverview.js';

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const TIP_W = 320; // the box that says what is under the pointer

/**
 * Code Space's overview (see docs/code-space.md): "how is this app put together?". The project's parts are boxes in
 * rows, parts that use others above the parts they rely on, with arrows that get thicker the more two parts are
 * linked (dashed where a loop makes a link go upwards). Pointing at a box or arrow says what is behind it; clicking a
 * box flies into that part in the space (`onOpen(id)`).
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
  // Wider than the room (a phone): start scrolled to its middle, where the rows are centred, not its empty left edge.
  useEffect(() => {
    const el = rootRef.current;
    if (el && el.scrollWidth > el.clientWidth) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, [lay, area.width]);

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

  const k = Math.max(0.72, Math.min(1, (area.width - 24) / lay.width, (area.height - 24) / lay.height));
  const track = (kind, id) => (e) => {
    const r = rootRef.current?.getBoundingClientRect();
    if (!r) return;
    setHover({ kind, id, x: e.clientX - r.left + rootRef.current.scrollLeft, y: e.clientY - r.top + rootRef.current.scrollTop });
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
    <div ref={rootRef} className="cs-focus cs-overview" style={{ left: area.left, top: area.top, width: area.width, height: area.height }}>
      <div className="cs-focus-fit" style={{ width: lay.width * k, height: lay.height * k }}>
        <div className="cs-focus-canvas" style={{ width: lay.width, height: lay.height, transform: `scale(${k})` }}>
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
                   role="button" tabIndex={0} aria-label={`${n.name}: fly into it`}
                   onClick={() => onOpen(b.id)} onKeyDown={(ev) => { if (ev.key === 'Enter') onOpen(b.id); }}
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
      </div>
      {tip && (
        <div className="cs-ov-tip" style={{
          left: hover.x + 14 + TIP_W > area.width + (rootRef.current?.scrollLeft ?? 0) ? Math.max(4, hover.x - TIP_W - 10) : hover.x + 14,
          top: hover.y + 16,
          maxWidth: TIP_W,
        }}>
          {tip.split('\n').map((t, i) => <div key={i} className={i ? 'muted' : ''}>{t}</div>)}
        </div>
      )}
    </div>
  );
}
