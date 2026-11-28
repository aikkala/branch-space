// What a command Claude asked to run in the chat looks like there: plain words for where it is, no jargon.

/** Where the chat's commands run, in plain words (the main line's chat runs them in the project's own folder). */
export function runWhere(branch, defaultBranch) {
  return branch && branch === defaultBranch ? 'Runs in the project folder.' : `Runs in a copy of the branch ${branch}.`;
}

/** How long something took, e.g. "8 s", "2 min 5 s". */
export function duration(ms) {
  const s = Math.max(0, Math.round((ms ?? 0) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/**
 * The card's heading and what happened, for a command message `m` (`now`: the time, for how long it has run).
 * Returns { label, state, tone } where tone is one of asking, running, ok, failed, off.
 */
export function runCard(m, now = Date.now()) {
  const took = m.startedAt != null ? duration((m.endedAt ?? now) - m.startedAt) : '';
  switch (m.status) {
    case 'asking':
      return { label: 'Claude wants to run:', state: m.checking ? 'Getting ready…' : '', tone: 'asking' };
    case 'approved':
      return { label: 'Will run:', state: 'Waits for the command before it to finish.', tone: 'asking' };
    case 'running':
      if (m.stopping) return { label: 'Stopping:', state: `Stopping… the command is finishing up (${took}).`, tone: 'running' };
      return { label: 'Running:', state: `Still running… ${took}`, tone: 'running' };
    case 'done':
      return { label: 'Ran:', state: `Finished${took ? ` in ${took}` : ''}.`, tone: 'ok' };
    case 'failed':
      if (m.exitCode == null) return { label: 'Could not run:', state: m.error || 'It could not be started.', tone: 'failed' };
      return { label: 'Ran:', state: `Ended with a problem (error code ${m.exitCode})${took ? ` after ${took}` : ''}.`, tone: 'failed' };
    case 'stopped':
      return { label: 'Ran:', state: `Stopped${m.note ? `: ${m.note}` : ''}${took ? ` after ${took}` : ''}.`, tone: 'off' };
    case 'skipped':
      return { label: 'Not run:', state: m.note ? `Skipped (${m.note}).` : 'You chose to skip it.', tone: 'off' };
    default:
      return { label: 'Command:', state: '', tone: 'off' };
  }
}

/** How many lines of output there are, in words. */
export function outputLines(text) {
  const t = String(text ?? '').replace(/\n$/, '');
  if (!t) return 'no output';
  const n = t.split('\n').length;
  return `${n} line${n === 1 ? '' : 's'}`;
}
