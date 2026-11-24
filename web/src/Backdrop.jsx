import { useMemo } from 'react';
import { Starfield } from './Starfield.jsx';

// What is drawn behind the picture, for the chosen theme (themes.js): stars, a jungle, a circuit board or a brick
// tunnel. Each moves a little as the picture is panned, so panning feels like moving through it.

const W = 3000;
const H = 2000;
const wrap = (v, size) => ((v % size) + size) % size;

export function Backdrop({ kind = 'stars', view }) {
  if (kind === 'jungle') return <Jungle view={view} />;
  if (kind === 'circuit') return <Circuit view={view} />;
  if (kind === 'bricks') return <Bricks view={view} />;
  return <Starfield view={view} />;
}

const LEAF = 'M0,0 C18,-22 58,-26 90,0 C58,26 18,22 0,0 Z';

function Jungle({ view }) {
  const { fronds, flies } = useMemo(
    () => ({
      fronds: Array.from({ length: 46 }, () => ({
        x: Math.random() * W,
        y: Math.random() * H,
        s: Math.random() * 1.6 + 0.6,
        a: Math.random() * 360,
        depth: Math.random() * 0.15 + 0.03,
      })),
      flies: Array.from({ length: 70 }, () => ({
        x: Math.random() * W,
        y: Math.random() * H,
        r: Math.random() * 1.4 + 0.6,
        delay: Math.random() * 6,
        depth: Math.random() * 0.3 + 0.1,
      })),
    }),
    [],
  );
  return (
    <svg className="stars backdrop-jungle">
      {fronds.map((f, i) => (
        <path key={i} className="frond" d={LEAF}
              transform={`translate(${wrap(f.x + view.x * f.depth, W)},${wrap(f.y + view.y * f.depth, H)}) rotate(${f.a}) scale(${f.s})`} />
      ))}
      {flies.map((f, i) => (
        <circle key={i} className="firefly" r={f.r} style={{ animationDelay: `${f.delay}s` }}
                cx={wrap(f.x + view.x * f.depth, W)} cy={wrap(f.y + view.y * f.depth, H)} />
      ))}
    </svg>
  );
}

function Circuit({ view }) {
  const depth = 0.2;
  const shift = `translate(${view.x * depth},${view.y * depth})`;
  return (
    <svg className="stars backdrop-circuit">
      <defs>
        <pattern id="pcb" width="160" height="160" patternUnits="userSpaceOnUse" patternTransform={shift}>
          <path className="pcb-trace" d="M0,40 H50 L70,60 H160 M40,0 V20 L60,40 M110,60 V110 L130,130 H160 M0,120 H40 L60,140 V160 M90,160 V140 L110,120" />
          <circle className="pcb-via" cx="50" cy="40" r="3.5" />
          <circle className="pcb-via" cx="110" cy="110" r="3.5" />
          <circle className="pcb-via" cx="40" cy="120" r="3.5" />
          <rect className="pcb-chip" x="88" y="12" width="30" height="20" rx="2" />
          <circle className="pcb-dot" cx="20" cy="80" r="1.2" />
          <circle className="pcb-dot" cx="140" cy="20" r="1.2" />
          <circle className="pcb-dot" cx="80" cy="100" r="1.2" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#pcb)" />
    </svg>
  );
}

function Bricks({ view }) {
  const depth = 0.15;
  const drops = useMemo(
    () => Array.from({ length: 22 }, () => ({ x: Math.random() * W, delay: Math.random() * 5, dur: Math.random() * 3 + 3 })),
    [],
  );
  return (
    <svg className="stars backdrop-bricks">
      <defs>
        <pattern id="bricks" width="96" height="48" patternUnits="userSpaceOnUse"
                 patternTransform={`translate(${view.x * depth},${view.y * depth})`}>
          <rect className="brick" x="1" y="1" width="46" height="22" rx="2" />
          <rect className="brick" x="49" y="1" width="46" height="22" rx="2" />
          <rect className="brick" x="-23" y="25" width="46" height="22" rx="2" />
          <rect className="brick" x="25" y="25" width="46" height="22" rx="2" />
          <rect className="brick" x="73" y="25" width="46" height="22" rx="2" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#bricks)" />
      {drops.map((d, i) => (
        <circle key={i} className="drip" r={2} cx={wrap(d.x + view.x * depth, W)} cy={0}
                style={{ animationDelay: `${d.delay}s`, animationDuration: `${d.dur}s` }} />
      ))}
    </svg>
  );
}
