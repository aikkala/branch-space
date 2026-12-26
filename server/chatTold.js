// What Claude in a chat has been told already in its conversation, so the parts of the turn message that repeat from
// message to message (the task list, the other branches, where commands run, the other open projects, …) are sent in
// full only the first time and when they changed, and otherwise as one short line saying they are unchanged. A
// conversation told afresh (no `before`: a new session, a fork of the build session, the history replayed after
// --resume failed, or after Claude Code compacted it) gets everything in full again. Plain functions; Chats keeps
// the keys with the chat (`told`: { session, keys }).

import crypto from 'node:crypto';

/** A short fingerprint of what a section said, kept instead of its text. */
export const toldKey = (value) => crypto.createHash('sha1').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex').slice(0, 16);

/**
 * Which of `sections` to send in this turn. Each is { name, text, key (what counts as a change; the text when not
 * given), label (a few words for the "unchanged" line), gone (what to say once it has become empty, or '') }.
 * `before`: the keys told earlier in this conversation, or null to send everything. Returns { parts: the texts to
 * send, unchanged: the labels of those left out, keys: what is told now }.
 */
export function toldSections(sections, before = null) {
  const parts = [];
  const unchanged = [];
  const keys = {};
  for (const s of sections) {
    const was = before?.[s.name];
    if (!s.text) {
      if (before && was && s.gone) parts.push(s.gone);
      continue;
    }
    const key = toldKey(s.key ?? s.text);
    keys[s.name] = key;
    if (before && was === key) unchanged.push(s.label);
    else parts.push(s.text);
  }
  return { parts, unchanged, keys };
}

/** The one line that stands for the sections left out (their `labels`), or '' for none. */
export function unchangedLine(labels = []) {
  if (!labels.length) return '';
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels[0];
  return `(Unchanged since an earlier message in this conversation, so not repeated here: ${list}. Rely on what you were told then.)\n`;
}

/**
 * How often a conversation that continues the session that built the branch is told the chat's how-to (adding tasks,
 * issues, runs, later commands, files) in full: on its first turn, then every HOW_TO_EVERY turns. The turns between
 * get a one-line reminder instead (BUILD_REMINDER in chat.js), which is enough to keep the builder from answering
 * that it can't add tasks, since the same how-to is in the chat's system prompt too.
 */
export const HOW_TO_EVERY = 4;

/**
 * Whether this turn tells the how-to in full. `ago`: how many turns ago this conversation was last told it in full
 * (kept with the told keys as `howTo`), or null when it hasn't been (a new fork of the build session, a session told
 * afresh, or one Claude Code compacted). Returns { full, ago: the value to keep for the next turn }.
 */
export function howToTold(ago = null, every = HOW_TO_EVERY) {
  const full = ago == null || !Number.isInteger(ago) || ago + 1 >= every;
  return { full, ago: full ? 0 : ago + 1 };
}

/**
 * The task list as Claude is told it in this turn. `full`: the whole note (see taskListNote in chat.js); `tasks`: the
 * tasks it lists; `entry(task)`: the text a task has in it; `before`: the per-task keys told earlier in this
 * conversation ({ [id]: key }), or null. Returns { text, keys, same }: the whole note the first time or when that is
 * shorter, else only what changed (new tasks, changed ones, removed ones), or '' with `same` when nothing did.
 */
export function taskListTold({ full, tasks = [], entry, before = null, all = tasks }) {
  const keys = Object.fromEntries(tasks.map((t) => [String(t.id), toldKey(entry(t))]));
  if (!before) return { text: full, keys, same: false };
  const was = new Set(Object.keys(before));
  const added = tasks.filter((t) => !was.has(String(t.id)));
  const changed = tasks.filter((t) => was.has(String(t.id)) && before[String(t.id)] !== keys[String(t.id)]);
  // (A task no longer listed only because newer ones push it out of the list's window is not "removed".)
  const stillThere = new Set(all.map((t) => String(t.id)));
  const removed = [...was].filter((id) => !(id in keys) && !stillThere.has(id));
  if (!added.length && !changed.length && !removed.length) return { text: '', keys, same: true };
  const lines = ['(This project\'s task list changed since you were last told it; everything not named here is as it was:'];
  for (const t of added) lines.push(`New: ${entry(t)}`);
  for (const t of changed) lines.push(`Changed: ${entry(t)}`);
  for (const id of removed) lines.push(`- Task ${id} is no longer on the list.`);
  const diff = `${lines.join('\n')})\n`;
  return { text: diff.length < full.length ? diff : full, keys, same: false };
}
