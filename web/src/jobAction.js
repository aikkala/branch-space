// What a card looks like when Claude asks (in a ```job block, see server/chatJobActions.js) to stop a job, close or
// remove a Console tab, or take a command off the queue: plain words naming exactly which job it means (its name,
// command, branch and where it belongs, and whether it runs), what would happen, and anything in the way.

const WHAT = {
  stop: { label: 'Claude asks to stop this job:', yes: 'Stop it', doing: 'Stopping…' },
  force: { label: 'Claude asks to force stop this job:', yes: 'Force stop it', doing: 'Stopping…' },
  close: { label: 'Claude asks to close this Console tab:', yes: 'Close it', doing: 'Closing…' },
  remove: { label: 'Claude asks to remove this Console tab for good:', yes: 'Remove it', doing: 'Removing…' },
  unqueue: { label: 'Claude asks to take this off the queue:', yes: 'Take it off', doing: 'Taking it off…' },
};

/** Which of WHAT request `m` is. */
const kindOf = (m) => (m?.action === 'stop' && m.force ? 'force' : WHAT[m?.action] ? m.action : 'stop');

/** What the request asks for, in a few words ("stop", "force stop", …), for sentences. */
export function actionVerb(m) {
  return { stop: 'stop', force: 'force stop', close: 'close', remove: 'remove', unqueue: 'take off the queue' }[kindOf(m)];
}

/** A place in a line in words: "1st", "2nd", "3rd", "11th". */
const ordinal = (n) => {
  const tens = n % 100;
  const s = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${s}`;
};

/** Where the job `t` (the request's target) belongs, in plain words: this chat, a Console tab or the queue. */
export function targetWhere(t, chatBranch = null) {
  if (!t) return '';
  const from = t.chatBranch && t.chatBranch !== chatBranch ? ` (it came from the chat about ${t.chatBranch})` : '';
  if (t.tabN != null) return `Console tab ${t.tabN}${t.closed ? ', closed' : ''}${from}.`;
  if (t.kind === 'job' && (!t.chatBranch || t.chatBranch === chatBranch)) return 'A job of this chat.';
  if (t.chatBranch) return `From the chat about ${t.chatBranch}.`;
  return 'In the Console.';
}

/** How the job `t` stands, in plain words. */
export function targetState(t) {
  if (!t) return '';
  if (t.made) return t.busy ? 'Claude is still making these files.' : 'Files Claude made.';
  if (t.status === 'queued') return `Waiting in the queue${t.place ? `, ${ordinal(t.place)} in line` : ''}; not started yet.`;
  if (t.status === 'running') return t.stopping ? 'Running, asked to stop already and finishing up.' : 'Running now.';
  if (t.status === 'done') return 'Finished.';
  if (t.status === 'failed') return 'Ended with a problem.';
  if (t.status === 'stopped') return 'Stopped.';
  return '';
}

/**
 * The card for request `m` in the chat about `chatBranch`: { label, name, command, where, branch: the line naming its
 * branch (a warning when it is another branch's), state, notes: what to know before saying yes (a force stop, a tab the
 * person chose to keep), problem: what stands in the way now (then it can't be approved), result: what happened, yes,
 * doing (button words), tone: asking, ok, off or failed }.
 */
export function jobActionCard(m, chatBranch = null) {
  const what = WHAT[kindOf(m)];
  const t = m?.target ?? null;
  const other = !!t?.branch && !!chatBranch && t.branch !== chatBranch;
  const branch = t?.branch ? (other ? `This job is on another branch: ${t.branch}.` : `On branch ${t.branch}.`) : '';
  const notes = [];
  if (m?.force) notes.push('Force stop: it is ended at once, without letting it finish up or save its work. Claude asks for this only because you asked for a force stop.');
  if ((m?.action === 'close' || m?.action === 'remove') && t?.kept) notes.push('You chose to keep this tab in the Console. Say yes only if you meant this tab.');
  if (m?.action === 'remove' && t) notes.push('Its saved output goes with it; the files it made stay.');
  const base = { label: what.label, name: t?.name ?? null, command: t?.command ?? null, where: targetWhere(t, chatBranch), branch, other, state: m?.status === 'asking' ? targetState(t) : '', notes, problem: null, result: '', yes: what.yes, doing: what.doing, tone: 'asking' };
  switch (m?.status) {
    case 'asking':
      return { ...base, problem: m.gone ? 'That job isn\'t there any more.' : m.problem ?? null };
    case 'done':
      return { ...base, label: 'Done:', notes: [], result: doneText(m), tone: 'ok' };
    case 'skipped':
      return { ...base, label: 'Not done:', notes: [], result: m.note ? `Not done (${m.note}).` : 'You said no.', tone: 'off' };
    case 'failed':
      return { ...base, label: 'Not done:', notes: [], result: m.error ?? 'It couldn\'t be done.', tone: 'failed' };
    case 'unclear':
      return {
        ...base,
        label: `Claude asked to ${actionVerb(m)} “${String(m.want ?? '').replace(/^\s*["'`“”]+|["'`“”]+\s*$/g, '')}”, but it isn't clear which job that is:`,
        notes: [],
        result: `${m.why ?? ''} Nothing was done. Claude hears this with your next message, so it can ask you which one you mean.`.trim(),
        tone: 'off',
      };
    default:
      return base;
  }
}

/** What was done, once the person said yes. */
function doneText(m) {
  switch (kindOf(m)) {
    case 'stop': return 'Asked it to stop, as the Stop button does. Its card or tab shows when it has finished up.';
    case 'force': return 'Ended it at once.';
    case 'close': return 'Closed the tab. You can open it again from the Console\'s closed tabs.';
    case 'remove': return 'Removed the tab for good. The files it made are still there.';
    default: return 'Taken off the queue. It won\'t run.';
  }
}
