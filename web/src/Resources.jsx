import { LOW_MEMORY_WARNING, lowMemory, resourceParts, resourceShort, resourceTitle } from './resources.js';

// A compact line about the computer's memory, CPU and graphics card right now (see resources.js), beside a slot picker,
// turning to the warning colour, with a plain warning under it, when free memory is low. `short`: one short line that
// opens to the full one (for a job's card in the chat; the warning still shows when memory is low).
export function Resources({ resources, short = false }) {
  const parts = resourceParts(resources);
  if (!parts.length) return null;
  const low = lowMemory(resources);
  if (short) {
    return (
      <details className={`console-resources short${low ? ' low' : ''}`} title={resourceTitle(resources)}>
        <summary className="console-resources-line">{resourceShort(resources)}</summary>
        <div className="console-resources-line">
          {parts.map((p, i) => <span key={i}>{i > 0 ? ' · ' : ''}{p}</span>)}
        </div>
        {low && <div className="console-resources-warning" role="alert">{LOW_MEMORY_WARNING}</div>}
      </details>
    );
  }
  return (
    <div className={`console-resources${low ? ' low' : ''}`} title={resourceTitle(resources)}>
      <div className="console-resources-line">
        {parts.map((p, i) => <span key={i}>{i > 0 ? ' · ' : ''}{p}</span>)}
      </div>
      {low && <div className="console-resources-warning" role="alert">{LOW_MEMORY_WARNING}</div>}
    </div>
  );
}
