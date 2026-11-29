// The branch panel's "Since then, in the chat" (see SinceThen.jsx): what happened in the branch's chat after
// Claude's latest task on it finished, in a few plain words.

/** Commands from the chat: ones Claude asked to run, and ones it set up to run by itself later. */
const isCommand = (m) => m.role === 'run' || m.role === 'later';

/** When a message last changed: a command's end (or start), otherwise when it was written. */
const lastTime = (m) => m.endedAt ?? m.startedAt ?? m.at ?? 0;

/**
 * The chat activity after the job ended: `{ messages, commands, ran, reply, lastAt }`, or null when there is none
 * (or the job hasn't ended). `messages` counts everything that isn't a command; `commands` lists the commands,
 * oldest first; `ran` counts those that started; `reply` is Claude's latest reply.
 */
export function sinceThen(chat, job) {
  const ended = job?.status !== 'running' ? job?.endedAt : null;
  if (!ended || !chat?.messages?.length) return null;
  const after = chat.messages.filter((m) => (m.at ?? 0) > ended);
  if (!after.length) return null;
  const commands = after.filter(isCommand);
  const replies = after.filter((m) => m.role === 'claude' && m.text);
  return {
    messages: after.length - commands.length,
    commands,
    ran: commands.filter((m) => m.startedAt != null || m.status === 'running' || m.status === 'done').length,
    reply: replies.length ? replies[replies.length - 1] : null,
    lastAt: Math.max(...after.map(lastTime)),
  };
}

/** A time as "14:32", with the day in front when it isn't today ("28 Nov, 14:32"). */
export function clockTime(ms, now = Date.now()) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return time;
  const month = d.toLocaleString('en', { month: 'short' });
  return `${d.getDate()} ${month}${d.getFullYear() !== today.getFullYear() ? ` ${d.getFullYear()}` : ''}, ${time}`;
}

/** The one-line summary, e.g. "12 more messages · 2 commands run · last at 14:32". */
export function sinceThenLine(s, now = Date.now()) {
  if (!s) return '';
  const parts = [];
  if (s.messages) parts.push(`${s.messages} more message${s.messages === 1 ? '' : 's'}`);
  if (s.ran) parts.push(`${s.ran} command${s.ran === 1 ? '' : 's'} run`);
  const waiting = s.commands.length - s.ran;
  if (waiting > 0) parts.push(`${waiting} command${waiting === 1 ? '' : 's'} not run yet`);
  parts.push(`last at ${clockTime(s.lastAt, now)}`);
  return parts.join(' · ');
}

/**
 * How a command from the chat went, in plain words: `{ word, tone }`, tone one of ok, failed, running, asking, off.
 */
export function commandOutcome(m) {
  const later = m.role === 'later';
  switch (m.status) {
    case 'done': return { word: 'Worked', tone: 'ok' };
    case 'failed':
      return { word: m.exitCode == null ? "Couldn't start" : `Failed (error code ${m.exitCode})`, tone: 'failed' };
    case 'running': return { word: m.stopping ? 'Stopping…' : 'Still running…', tone: 'running' };
    case 'asking': return { word: 'Waiting for your OK', tone: 'asking' };
    case 'approved': return { word: 'Waiting to run', tone: 'asking' };
    case 'waiting': return { word: later ? 'Will run by itself later' : 'Waiting to run', tone: 'asking' };
    case 'stopped': return { word: 'Stopped', tone: 'off' };
    case 'skipped': return { word: 'Not run (skipped)', tone: 'off' };
    case 'cancelled': return { word: 'Not run (cancelled)', tone: 'off' };
    default: return { word: '', tone: 'off' };
  }
}
