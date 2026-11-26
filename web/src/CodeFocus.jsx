import { useEffect, useMemo, useRef, useState } from 'react';
import { focusGraph, focusLayout, focusCurve, columnHeading, FOCUS_BOX, isSymbolKind } from './codespaceFocus.js';

/**
 * Code Space's focus view (see docs/code-space.md): instead of the whole space, a small diagram of one thing and
 * its connections. The chosen thing sits in the middle, what it uses on the right, what uses it on the left, one or
 * two steps out (`depth`). Clicking a box makes it the new middle (`onCentre(id)`); double-clicking flies back to it
 * in the space (`onOpen(id)`).
 *
 * `index`: Code Space's indexed model ({ byId, symbolLinks }); `area`: the room on screen ({ left, top, width,
 * height }); `colourOf(node)`, `changeClass(node)` and `changeTitle(node)`: the space's colours (and, when
 * comparing, new/changed/removed) so boxes look like the things they stand for.
 */
export function CodeFocus({ centreId, depth, index, area, colourOf, changeClass, changeTitle, kindIcon, onCentre, onOpen }) {
  const graph = useMemo(() => focusGraph(centreId, index.byId, { depth, symbolLinks: index.symbolLinks }), [centreId, depth, index]);
  const lay = useMemo(() => (graph ? focusLayout(graph) : null), [graph]);
  const [hover, setHover] = useState(null);
  const clickTimer = useRef(null);
  useEffect(() => () => clearTimeout(clickTimer.current), []);
  useEffect(() => setHover(null), [centreId]);
  if (!graph || !lay) return null;

  const at = new Map(lay.boxes.map((b) => [b.id, b]));
  // Shrink to fit the room (but not so far that the words can't be read: then it scrolls).
  const k = Math.max(0.55, Math.min(1, (area.width - 24) / lay.width, (area.height - 24) / lay.height));
  const lonely = lay.boxes.length === 1;
  const fileLevel = !!graph.viaFile;

  const click = (id) => {
    clearTimeout(clickTimer.current);
    if (id === centreId) return;
    // Wait a moment, so a double-click doesn't first move the box away from under the pointer.
    clickTimer.current = setTimeout(() => onCentre(id), 230);
  };
  const dblclick = (id) => {
    clearTimeout(clickTimer.current);
    onOpen(id);
  };

  const heading = (col) => {
    if (fileLevel && col === 1) return 'Its file uses';
    if (fileLevel && col === -1) return 'Uses its file';
    return columnHeading(col);
  };

  return (
    <div className="cs-focus" style={{ left: area.left, top: area.top, width: area.width, height: area.height }}>
      <div className="cs-focus-fit" style={{ width: lay.width * k, height: lay.height * k }}>
        <div className="cs-focus-canvas" style={{ width: lay.width, height: lay.height, transform: `scale(${k})` }}>
          {lay.heads.map((h) => {
            const empty = !graph.columns.get(h.col).ids.length;
            // Two steps out, an empty column says nothing; one step out, it says so plainly.
            if (!heading(h.col) || (empty && Math.abs(h.col) > 1) || lonely) return null;
            return (
              <div key={h.col} className={`cs-focus-head${Math.abs(h.col) > 1 ? ' far' : ''}`} style={{ left: h.x, top: FOCUS_BOX.pad, width: FOCUS_BOX.w }}>
                {heading(h.col)}
                {empty && <span className="cs-focus-none">Nothing else in the project</span>}
              </div>
            );
          })}
          <svg className="cs-focus-lines" width={lay.width} height={lay.height}>
            <defs>
              <marker id="cs-focus-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,1 L9,5 L0,9 z" className="cs-focus-arrowhead" />
              </marker>
              {['on', 'uses', 'usedby'].map((m) => (
                <marker key={m} id={`cs-focus-arrow-${m}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0,1 L9,5 L0,9 z" className={`cs-focus-arrowhead ${m === 'on' ? 'on' : `on ${m}`}`} />
                </marker>
              ))}
            </defs>
            {graph.edges.map((e) => {
              const a = at.get(e.a);
              const b = at.get(e.b);
              if (!a || !b) return null;
              const on = hover ? hover === e.from || hover === e.to : e.a === centreId || e.b === centreId;
              // Coloured by which way it goes from the box under the pointer (or the middle one): uses, or used by.
              const from = hover ?? centreId;
              const dir = !on ? '' : e.from === from ? 'uses' : e.to === from ? 'usedby' : 'on';
              const marker = `url(#cs-focus-arrow${on ? `-${dir}` : ''})`;
              // The arrow points at what is used.
              return (
                <path key={`${e.from}>${e.to}`} d={focusCurve(a, b)} className={`cs-focus-line${on ? ` on ${dir}` : ''}${hover && !on ? ' faint' : ''}`}
                      markerEnd={e.to === e.b ? marker : undefined} markerStart={e.to === e.a ? marker : undefined} />
              );
            })}
          </svg>
          {lay.boxes.map((b) => {
            const n = index.byId.get(b.id);
            if (!n) return null;
            const isCentre = b.id === centreId;
            const name = isSymbolKind(n.kind) && n.kind !== 'class' ? `${n.qualified ?? n.name}()` : n.qualified ?? n.name;
            const place = n.kind === 'subsystem' ? 'Part of the project'
              : isSymbolKind(n.kind) ? `in ${n.path}`
              : n.path !== n.name ? n.path.slice(0, n.path.length - n.name.length) : '';
            return (
              <div key={b.id} className={`cs-fbox ${n.kind} ${n.status ?? ''} cs-c${colourOf(n)}${isCentre ? ' centre' : ''}${hover === b.id ? ' hot' : ''}${changeClass(n)}`}
                   style={{ left: b.x, top: b.y, width: FOCUS_BOX.w, height: FOCUS_BOX.h }}
                   role="button" tabIndex={0}
                   onClick={() => click(b.id)} onDoubleClick={() => dblclick(b.id)}
                   onKeyDown={(ev) => { if (ev.key === 'Enter') onCentre(b.id); }}
                   onPointerEnter={() => setHover(b.id)} onPointerLeave={() => setHover((h) => (h === b.id ? null : h))}
                   title={`${n.path ?? n.name}${n.description ? `\n${n.description}` : ''}${changeTitle(n)}\n${isCentre ? '' : 'Click to put it in the middle. '}Double-click to see it in the space.`}>
                <div className="cs-fbox-name"><span className={`cs-kind-icon ${n.kind}`}>{kindIcon[n.kind]}</span> {name}</div>
                {place && <div className="cs-fbox-place">{place}</div>}
                <div className={`cs-fbox-desc${n.description ? '' : ' none'}`}>{n.description ?? 'Not described yet'}</div>
              </div>
            );
          })}
          {lay.more.map((m) => (
            <div key={`more${m.col}`} className="cs-fbox more" style={{ left: m.x, top: m.y, width: FOCUS_BOX.w, height: FOCUS_BOX.h }}
                 title={m.ids.map((id) => index.byId.get(id)?.path ?? id).join('\n')}>
              and {m.ids.length.toLocaleString()} more
            </div>
          ))}
        </div>
      </div>
      {lonely && (
        <p className="cs-focus-lonely">
          {fileLevel ? 'Its file doesn’t use anything else in the project, and nothing else uses it.'
            : 'It doesn’t use anything else in the project, and nothing else uses it.'}
        </p>
      )}
    </div>
  );
}
