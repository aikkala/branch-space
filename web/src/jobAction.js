// What a card looks like when Claude asks (in a ```job block, see server/chatJobActions.js) to stop a command or job,
// close or remove a job in the Console, take one off the queue, move a waiting one to another slot or up, down or to the front
// of its own slot's line: plain words naming exactly which it means (its name,
// command, branch and where it belongs, and whether it runs), what would happen, and anything in the way. A chat's
// commands go by "Command 2", the Console's jobs by "Job 3".

// (`label` names the target, see targetName: "Claude asks to stop Job 3:"; `m` is the request.)
const WHAT = {
  stop: { label: (x) => `Claude asks to stop ${x}:`, yes: 'Stop it', doing: 'Stopping…' },
  force: { label: (x) => `Claude asks to force stop ${x}:`, yes: 'Force stop it', doing: 'Stopping…' },
  close: { label: (x) => `Claude asks to close ${x} in the Console:`, yes: 'Close it', doing: 'Closing…' },
  remove: { label: (x) => `Claude asks to remove ${x} from the Console for good:`, yes: 'Remove it', doing: 'Removing…' },
  unqueue: { label: (x) => `Claude asks to take ${x} off the queue:`, yes: 'Take it off', doing: 'Taking it off…' },
  move: { label: (x, m) => `Claude asks to move ${x} to ${m?.to ? `slot ${m.to}` : 'another slot'}:`, yes: 'Move it', doing: 'Moving…' },
  reorder: { label: (x, m) => `Claude asks to move ${x} ${dirWords(m?.dir)}:`, yes: 'Move it', doing: 'Moving…' },
};

/** Where in its line a reorder puts a job, in words: "up one place", "down one place", "to the front of its line". */
const dirWords = (dir) => ({ up: 'up one place', down: 'down one place', first: 'to the front of its line' }[dir] ?? 'in its line');

/**
 * The target `t` by the name the person sees: "Job 3" (in the Console), "Command 2" (in this chat), one waiting in the
 * queue by its place ("the 2nd job waiting in slot 1"), or "this job".
 */
export function targetName(t) {
  if (t?.tabN != null) return `Job ${t.tabN}`;
  if ((t?.kind === 'command' || t?.kind === 'job') && t.n) return `Command ${t.n}`;
  if (t?.kind === 'queue' && t.n) return `the ${ordinal(t.n)} job waiting in ${multiSlot(t) ? `slot ${t.slot ?? 1}` : 'the queue'}`;
  return t?.kind === 'command' ? 'this command' : 'this job';
}

/** Which of WHAT request `m` is. */
const kindOf = (m) => (m?.action === 'stop' && m.force ? 'force' : WHAT[m?.action] ? m.action : 'stop');

/** What the request asks for, in a few words ("stop", "force stop", …), for sentences. */
export function actionVerb(m) {
  if (kindOf(m) === 'move') return m?.to ? `move to slot ${m.to}` : 'move to another slot';
  if (kindOf(m) === 'reorder') return `move ${dirWords(m?.dir)}`;
  return { stop: 'stop', force: 'force stop', close: 'close', remove: 'remove', unqueue: 'take off the queue' }[kindOf(m)];
}

/** Request `m` done to `what`, for sentences: "stop “server”", "move “slot 1, 3rd waiting” to slot 2". */
const askedFor = (m, what) => {
  if (kindOf(m) === 'move') return `move ${what} to ${m?.to ? `slot ${m.to}` : 'another slot'}`;
  if (kindOf(m) === 'unqueue') return `take ${what} off the queue`;
  if (kindOf(m) === 'reorder') return `move ${what} ${dirWords(m?.dir)}`;
  return `${actionVerb(m)} ${what}`;
};

/** Whether the project of target `t` has several slots (or `t` waits in a slot past the first), so slots are named. */
const multiSlot = (t) => (t?.slots ?? 1) > 1 || (t?.slot ?? 1) > 1;

/** A place in a line in words: "1st", "2nd", "3rd", "11th". */
const ordinal = (n) => {
  const tens = n % 100;
  const s = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${s}`;
};

/** Where the target `t` belongs, in plain words: a command of this chat, a job in the Console, or the queue. */
export function targetWhere(t, chatBranch = null) {
  if (!t) return '';
  const from = t.chatBranch && t.chatBranch !== chatBranch ? ` (it came from the chat about ${t.chatBranch})` : '';
  if (t.tabN != null) return `Job ${t.tabN} in the Console${t.closed ? ', closed' : ''}${from}.`;
  if ((t.kind === 'command' || t.kind === 'job') && (!t.chatBranch || t.chatBranch === chatBranch)) return `${t.n ? `Command ${t.n}` : 'A command'} of this chat.`;
  if (t.chatBranch) return `From the chat about ${t.chatBranch}.`;
  return 'In the Console.';
}

/** How the job `t` stands, in plain words. */
export function targetState(t) {
  if (!t) return '';
  if (t.made) return t.busy ? 'Claude is still making these files.' : 'Files Claude made.';
  if (t.status === 'queued') return `Waiting in ${multiSlot(t) ? `slot ${t.slot ?? 1}` : 'the queue'}${t.place ? `, ${ordinal(t.place)} in line` : ''}; not started yet.`;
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
  const branch = t?.branch ? (other ? `This is on another branch: ${t.branch}.` : `On branch ${t.branch}.`) : '';
  const notes = [];
  if (m?.force) notes.push('Force stop: it is ended at once, without letting it finish up or save its work. Claude asks for this only because you asked for a force stop.');
  if ((m?.action === 'close' || m?.action === 'remove') && t?.kept) notes.push('You chose to keep this job in the Console. Say yes only if you meant this one.');
  if (m?.action === 'remove' && t) notes.push('Its saved output goes with it; the files it made stay.');
  if (m?.action === 'move' && t && m.to) notes.push(`It goes to the end of slot ${m.to}'s line, and no longer waits for what runs in slot ${t.slot ?? 1} now. Say yes only if it doesn't need the results of a job before it there.`);
  if (m?.action === 'reorder' && t && ['up', 'down', 'first'].includes(m.dir)) {
    const line = multiSlot(t) ? `slot ${t.slot ?? 1}'s line` : 'the line';
    notes.push(m.dir === 'first'
      ? `It goes to the front of ${line}, so it starts before the others waiting there. Say yes only if it doesn't have to wait for them.`
      : `It goes ${m.dir === 'down' ? 'down' : 'up'} one place in ${line}, so it starts ${m.dir === 'down' ? 'after' : 'before'} the job it passes there. Say yes only if that order is fine.`);
  }
  const base = { label: what.label(targetName(t), m), name: t?.name ?? null, command: t?.command ?? null, where: targetWhere(t, chatBranch), branch, other, state: m?.status === 'asking' ? targetState(t) : '', notes, problem: null, result: '', yes: what.yes, doing: what.doing, tone: 'asking' };
  switch (m?.status) {
    case 'asking':
      return { ...base, problem: m.gone ? 'It isn\'t there any more.' : m.problem ?? null };
    case 'done':
      return { ...base, label: 'Done:', notes: [], result: doneText(m), tone: 'ok' };
    case 'skipped':
      // (Left when the person wrote a new message instead: it can still be done after all, see droppedCard.)
      if (m.dropped) return { ...base, label: 'Not done:', notes: [], result: 'The chat went on without it.', tone: 'off' };
      return { ...base, label: 'Not done:', notes: [], result: m.note ? `Not done (${m.note}).` : 'You said no.', tone: 'off' };
    case 'failed':
      return { ...base, label: 'Not done:', notes: [], result: m.error ?? 'It couldn\'t be done.', tone: 'failed' };
    case 'unclear':
      return {
        ...base,
        label: `Claude asked to ${askedFor(m, `“${String(m.want ?? '').replace(/^\s*["'`“”]+|["'`“”]+\s*$/g, '')}”`)}, but it isn't clear which one that is:`,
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
    case 'stop': return 'Asked it to stop, as the Stop button does. Its card or Console job shows when it has finished up.';
    case 'force': return 'Ended it at once.';
    case 'close': return 'Closed the job. You can open it again from the Console\'s closed jobs.';
    case 'remove': return 'Removed the job from the Console for good. The files it made are still there.';
    case 'move': return `Moved it to the end of slot ${m.to}'s line.`;
    case 'reorder': return m.dir === 'first' ? 'Moved it to the front of its line.' : `Moved it ${m.dir === 'down' ? 'down' : 'up'} one place in its line.`;
    default: return 'Taken off the queue. It won\'t run.';
  }
}
