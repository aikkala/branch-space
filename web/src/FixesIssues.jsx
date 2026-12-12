import { fixesText } from './taskIssues.js';

/**
 * "Fixes issue #20: <its title>" for each GitHub issue a task fixes (`issues`: [{ number, url, title }], see
 * taskIssues.js), each a link to the issue on GitHub when its address is known. `note`: a quiet line after them.
 */
export function FixesIssues({ issues = [], note = null, className = '' }) {
  if (!issues.length) return null;
  return (
    <span className={`fixes-issues ${className}`.trim()}>
      {issues.map((i) => (
        <span key={i.number} className="fixes-issue">
          {i.url
            ? <a href={i.url} target="_blank" rel="noopener noreferrer" title="Open the issue on GitHub">{fixesText(i)} ↗</a>
            : fixesText(i)}
        </span>
      ))}
      {note && <span className="fixes-issues-note">{note}</span>}
    </span>
  );
}
