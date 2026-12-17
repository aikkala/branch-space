// The Console's strip of the computer's resources (see Resources.jsx and server/resources.js): plain words for the
// numbers the server sends every few seconds while a page is open.

const GB = 1024 ** 3;

/** A number of bytes as GB ("12.7", "16"). */
export function gbText(bytes) {
  const n = Math.round((bytes / GB) * 10) / 10;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** Whether free memory is low (below about 10% of it, or below 1 GB); the server says so too, as `low`. */
export function lowMemory(r) {
  const m = r?.memory;
  if (!m?.total) return false;
  return m.available < m.total * 0.1 || m.available < GB;
}

/**
 * The strip's parts, e.g. ["Memory 12.7 of 16 GB used", "CPU 64%", "GPU 3.1 of 8 GB"], or [] when nothing is known.
 * A graphics card shows only when the computer has one nvidia-smi can read.
 */
export function resourceParts(r) {
  if (!r?.memory?.total) return [];
  const parts = [`Memory ${gbText(r.memory.total - r.memory.available)} of ${gbText(r.memory.total)} GB used`];
  if (r.cpu?.busy != null) parts.push(`CPU ${r.cpu.busy}%`);
  const gpus = r.gpus ?? [];
  gpus.forEach((g, i) => parts.push(`GPU${gpus.length > 1 ? ` ${i + 1}` : ''} ${gbText(g.used)} of ${gbText(g.total)} GB`));
  return parts;
}

/**
 * One short line for a job's card, where the full strip would take too much room: "Computer now: 67% of memory free,
 * CPU 25% busy" ('' when nothing is known). The graphics card and the exact numbers are in the strip it opens to.
 */
export function resourceShort(r) {
  if (!r?.memory?.total) return '';
  const free = Math.round((r.memory.available / r.memory.total) * 100);
  return `Computer now: ${free}% of memory free${r.cpu?.busy != null ? `, CPU ${r.cpu.busy}% busy` : ''}`;
}

/** A longer explanation for the strip's tooltip. */
export function resourceTitle(r) {
  if (!r?.memory?.total) return '';
  const lines = [`Memory: ${gbText(r.memory.available)} GB of ${gbText(r.memory.total)} GB free`];
  if (r.cpu?.cores) lines.push(`CPU: ${r.cpu.busy != null ? `${r.cpu.busy}% busy` : 'not measured yet'} on ${r.cpu.cores} cores`);
  for (const g of r.gpus ?? []) lines.push(`${g.name}: ${gbText(g.used)} of ${gbText(g.total)} GB used${g.busy != null ? `, ${g.busy}% busy` : ''}`);
  lines.push('Claude in the chat sees these numbers too.');
  return lines.join('\n');
}

export const LOW_MEMORY_WARNING = 'Your computer is running low on memory; a heavy command now may make Branch Space or other programs stop.';
