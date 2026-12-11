// Files Claude makes for the person (a deck, a report, a chart), with no branch: the words and lists for MadeCard.jsx and
// the Console, kept apart so they can be tested. See server/deliverables.js for the records: each has `runs`, every one
// a request of the person's with its own finished files.
import { apiUrl } from './api.js';
import { duration } from './chatRun.js';

/** The newest run of `d`, and whether Claude works on it now. */
export const lastRun = (d) => d?.runs?.at(-1) ?? null;
export const isMaking = (d) => lastRun(d)?.status === 'running';

/** How many of chat `chatId`'s files Claude is making right now (not those in the Console, which no longer belong to it). */
export const makingIn = (chatId, made = []) => (made ?? []).filter((d) => chatId && d.chat?.id === chatId && !d.tab && isMaking(d)).length;

/**
 * The runs of `made` as the Console's row of tabs takes them (see tabRuns in consoleTabs.js): like jobs, with the name
 * where a job has its command. Their ids are the ones their tab lists.
 */
export const madeRuns = (made = []) => (made ?? []).flatMap((d) => d.runs.map((r) => ({
  id: `${d.id}:${r.n}`, made: d.id, tab: d.tab, command: d.name, branch: d.branch, status: r.status === 'interrupted' ? 'stopped' : r.status, startedAt: r.startedAt, endedAt: r.endedAt,
})));

/** The run on show: the one picked, else the newest. */
export const shownRun = (d, picked) => d.runs.find((r) => r.n === picked) ?? lastRun(d);

/** The runs of `d` a change can start from: those with finished files, newest first. */
export const startable = (d) => d.runs.filter((r) => r.status === 'done').reverse();

/**
 * The run a change starts from unless the person picks another: the one on show when it finished, else the newest that
 * did; null when none has.
 */
export const changeFrom = (d, shown) => (shown?.status === 'done' ? shown.n : startable(d)[0]?.n ?? null);

/** How run `r` stands: { state: a sentence, tone: 'running' | 'ok' | 'failed' | 'off' }. */
export function runWords(r, now = Date.now()) {
  const took = r.startedAt != null ? duration((r.endedAt ?? now) - r.startedAt) : '';
  switch (r.status) {
    case 'running': return { state: r.stopping ? 'Stopping…' : `Claude is working on it (${took})`, tone: 'running' };
    case 'done': return { state: `Finished in ${took}`, tone: 'ok' };
    case 'stopped': return { state: `Stopped after ${took}`, tone: 'off' };
    case 'interrupted': return { state: 'Cut off when the app closed or restarted', tone: 'failed' };
    default: return { state: r.limit ? 'Stopped: usage limit used up' : `Didn't finish (after ${took})`, tone: 'failed' };
  }
}

/** When Claude can work again after a usage limit, in a sentence, or '' when that isn't known or is past. */
export function limitWords(limit, now = Date.now()) {
  if (!limit?.resetsAt || limit.resetsAt <= now) return '';
  const at = new Date(limit.resetsAt);
  const day = at.toDateString() === new Date(now).toDateString() ? '' : `${at.toLocaleDateString(undefined, { weekday: 'long' })} `;
  return `The limit starts over ${day ? `on ${day}` : ''}at ${at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.`;
}

/** What a run was asked and where it started from, for the line under it: "Run 3 started from run 2." or ''. */
export function fromWords(r) {
  if (r.retryOf) return `Run ${r.n} tried run ${r.retryOf} again.`;
  return r.from != null ? `Run ${r.n} started from the files of run ${r.from}.` : '';
}

/** Where a card in the chat stands: the newest message that started a run of `madeId` carries the card, the others one line. */
export const cardMessage = (messages = [], madeId) => messages.findLast((m) => m.role === 'files' && m.made === madeId && m.status === 'started')?.id ?? null;

/** The address of finished file `file` of run `n` (`show`: to show a picture in the page, else to download). */
export const madeFileUrl = (id, n, file, { show = false } = {}) =>
  apiUrl(`/api/made/${encodeURIComponent(id)}/runs/${n}/files/${String(file).split('/').map(encodeURIComponent).join('/')}${show ? '?show=1' : ''}`);
export const madePreviewUrl = (id, n, name) => apiUrl(`/api/made/${encodeURIComponent(id)}/runs/${n}/previews/${encodeURIComponent(name)}`);

/**
 * The pictures to show of run `r`: the previews Claude made of the finished files, or, without those, the finished files
 * that are pictures themselves: [{ key, url, label }].
 */
export function previewsOf(d, r) {
  if (r.previews?.length) return r.previews.map((p, i) => ({ key: p, url: madePreviewUrl(d.id, r.n, p), label: `Picture ${i + 1} of ${r.previews.length}` }));
  return (r.files ?? []).filter((f) => f.kind === 'image').map((f) => ({ key: f.path, url: madeFileUrl(d.id, r.n, f.path, { show: true }), label: f.path }));
}

/** Whether the page is on the computer Branch Space runs on, where "Open" opens the file. */
export const onThisComputer = (host = window.location.hostname) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host);
