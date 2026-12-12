import { useSyncExternalStore } from 'react';
import { DEFAULT_SIZE, MAX_SIZE, MIN_SIZE, outputText, setOutputWrap, stepOutputSize, subscribeOutputText } from './outputText.js';

/** The Console's small controls for how command output looks: smaller / larger text, back to the usual size, wrap long lines. */
export function OutputTextControls() {
  const { size, wrap } = useSyncExternalStore(subscribeOutputText, outputText);
  return (
    <span className="output-text-controls">
      <button type="button" className="output-text-btn" onClick={() => stepOutputSize(-1)} disabled={size <= MIN_SIZE}
              title="Smaller text" aria-label="Smaller text">A−</button>
      <button type="button" className="output-text-btn output-text-size" onClick={() => stepOutputSize(null)} disabled={size === DEFAULT_SIZE}
              title={size === DEFAULT_SIZE ? 'Text size (the usual one)' : 'Back to the usual text size'} aria-label="Reset text size">{size}px</button>
      <button type="button" className="output-text-btn" onClick={() => stepOutputSize(1)} disabled={size >= MAX_SIZE}
              title="Larger text" aria-label="Larger text">A+</button>
      <label className="output-text-wrap" title="Wrap long lines (off: each line stays on one row and the output scrolls sideways)">
        <input type="checkbox" checked={wrap} onChange={(e) => setOutputWrap(e.target.checked)} /> Wrap long lines
      </label>
    </span>
  );
}
