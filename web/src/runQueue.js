// The project's queue on the page (see server/runQueue.js): jobs (heavy or long runs) lined up to run one at a time, each
// starting by itself when the one before it has ended. A queued job has status 'queued'; the page works out its place in
// the line from every job it has, and says it in plain words in the Console (or on an older command card queued there).

/** The jobs waiting in the queue, the next to start first. */
export function queueOrder(jobs = []) {
  return jobs.filter((j) => j?.status === 'queued').sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0) || String(a.id).localeCompare(String(b.id)));
}

/** Job `id`'s place in the queue (1: next to start), or null when it doesn't wait there. */
export function queuePlace(jobs = [], id) {
  const at = queueOrder(jobs).findIndex((j) => j.id === id);
  return at < 0 ? null : at + 1;
}

/** A place in a line in words: "1st", "2nd", "3rd", "11th". */
export function ordinal(n) {
  const k = Math.abs(Math.trunc(Number(n) || 0));
  const tens = k % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[k % 10] ?? 'th';
  return `${k}${suffix}`;
}

/**
 * How a queued job `id` stands, for its card or tab: "Waiting: 2nd in line. …", or '' when it doesn't wait in the queue
 * (`jobs`: every job the page has).
 */
export function queueWords(jobs = [], id) {
  const place = queuePlace(jobs, id);
  if (!place) return '';
  const busy = jobs.some((j) => j?.queue && j.status === 'running');
  if (place === 1) return `Waiting: next in line. ${busy ? 'It starts by itself when the queued job running now ends.' : 'It is about to start.'}`;
  return `Waiting: ${ordinal(place)} in line. It starts by itself when the queued jobs before it have ended.`;
}

/** How many commands wait in the queue, and whether one from it runs: { waiting, running }. */
export function queueCount(jobs = []) {
  return { waiting: queueOrder(jobs).length, running: jobs.some((j) => j?.queue && j.status === 'running') };
}

/** Whether queued job `id` can move `to` ('up', 'down' or 'first') in the line. */
export function canMove(jobs = [], id, to) {
  const at = queueOrder(jobs).findIndex((j) => j.id === id);
  if (at < 0) return false;
  return to === 'down' ? at < queueOrder(jobs).length - 1 : at > 0;
}

/** Whether the queue is empty: no queued command runs or waits in it (`jobs`: every job the page has). */
export function queueEmpty(jobs = []) {
  return !jobs.some((j) => j?.queue && j.status === 'running') && queueOrder(jobs).length === 0;
}

/** The queue's count for the top bar: "Queue: 3 waiting", or '' when nothing waits (a running one shows in the Console). */
export function queueLabel(jobs = []) {
  const { waiting } = queueCount(jobs);
  return waiting ? `Queue: ${waiting} waiting` : '';
}
