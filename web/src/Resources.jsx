import { LOW_MEMORY_WARNING, lowMemory, resourceParts, resourceTitle } from './resources.js';

// A compact line in the Console about the computer's memory, CPU and graphics card right now (see resources.js),
// turning to the warning colour, with a plain warning under it, when free memory is low.
export function Resources({ resources }) {
  const parts = resourceParts(resources);
  if (!parts.length) return null;
  const low = lowMemory(resources);
  return (
    <div className={`console-resources${low ? ' low' : ''}`} title={resourceTitle(resources)}>
      <div className="console-resources-line">
        {parts.map((p, i) => <span key={i}>{i > 0 ? ' · ' : ''}{p}</span>)}
      </div>
      {low && <div className="console-resources-warning" role="alert">{LOW_MEMORY_WARNING}</div>}
    </div>
  );
}
