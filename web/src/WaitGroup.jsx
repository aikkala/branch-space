/**
 * Buttons greyed out for a while (Claude still works on the branch, say) with the reason right beside them: when
 * `reason` is given, the buttons sit in one quiet box with the reason as its first line, so it reads as being about
 * them rather than as small print further down. Without a reason, just the buttons.
 */
export function WaitGroup({ reason, className = '', children }) {
  if (!reason) return children;
  return (
    <div className={`wait-group ${className}`.trim()}>
      <p className="wait-reason"><span aria-hidden="true">⏳</span> {reason}</p>
      {children}
    </div>
  );
}
