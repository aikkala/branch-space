import { useMemo } from 'react';

// Static stars with slight parallax, so panning feels like moving through space.
export function Starfield({ view }) {
  const stars = useMemo(
    () =>
      Array.from({ length: 260 }, () => ({
        x: Math.random() * 3000,
        y: Math.random() * 2000,
        r: Math.random() * 1.2 + 0.2,
        o: Math.random() * 0.6 + 0.15,
        depth: Math.random() * 0.25 + 0.05,
      })),
    [],
  );
  return (
    <svg className="stars">
      {stars.map((s, i) => {
        const x = (((s.x + view.x * s.depth) % 3000) + 3000) % 3000;
        const y = (((s.y + view.y * s.depth) % 2000) + 2000) % 2000;
        return <circle key={i} cx={x} cy={y} r={s.r} opacity={s.o} />;
      })}
    </svg>
  );
}
