import { memoryWarning, resourceShort, resourceTitle, statusParts } from './resources.js';

// A compact line about the computer's memory, CPU and graphics card right now (see resources.js), beside a slot picker,
// turning to the warning colour, with a plain warning under it, when free memory is low or memory is under pressure
// (swapping). `short`: one short line that opens to the full one (for a job's card in the chat; the warning still shows).
export function Resources({ resources, short = false }) {
  const parts = statusParts(resources, { tags: false });
  if (!parts.length) return null;
  const warning = memoryWarning(resources);
  const line = (
    <div className="console-resources-line">
      <LoadParts parts={parts} />
    </div>
  );
  const warn = warning && <div className="console-resources-warning" role="alert">{warning}</div>;
  if (short) {
    return (
      <details className={`console-resources short${warning ? ' low' : ''}`} title={resourceTitle(resources)}>
        <summary className="console-resources-line">{resourceShort(resources)}</summary>
        {line}
        {warn}
      </details>
    );
  }
  return (
    <div className={`console-resources${warning ? ' low' : ''}`} title={resourceTitle(resources)}>
      {line}
      {warn}
    </div>
  );
}

/**
 * The parts of a resource line (statusParts), shared by this strip and the Console's status line: each a muted label
 * right next to its value, the value in a cell as wide as the widest it can ever be (its `room`, drawn invisibly in the
 * same cell), so the line never changes width as the numbers change; the parts apart by a wider gap than anything
 * inside one. `titles`: each part in the warning state says why when pointed at.
 */
export function LoadParts({ parts, titles = false }) {
  return (
    <span className="load-parts">
      {parts.map((p) => (
        <span key={p.key} className={`load-part${p.low ? ' low' : ''}`} title={(titles && p.title) || undefined}>
          <span className="load-label">{p.label}</span>{' '}
          <span className="load-value">
            <span>{p.value}{p.tag && <span className="load-tag"> {p.tag}</span>}</span>
            <span className="load-room" aria-hidden="true">{p.room}{p.tag && <span className="load-tag"> {p.tag}</span>}</span>
          </span>
        </span>
      ))}
    </span>
  );
}
