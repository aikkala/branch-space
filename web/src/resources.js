// The computer's resources in the Console's status line (ConsoleStatus.jsx) and beside a slot picker (Resources.jsx; the
// numbers come from server/resources.js, sent every few seconds while a page is open): plain words for them.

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

/** Whether the CPU is nearly fully busy (90% or more), so a heavy command now would have to share it. */
export function busyCpu(r) {
  return r?.cpu?.busy != null && r.cpu.busy >= 90;
}

/** Whether graphics card `g` ({ used, total }) has little memory left (under 10% of it free). */
export function lowGpu(g) {
  return !!g?.total && g.total - g.used < g.total * 0.1;
}

/**
 * The parts of the Console's status line (ConsoleStatus.jsx): [{ key, text, low, title }], e.g. "Memory 11.6/15.2 GB
 * free", "CPU 2%", "GPU 7.4/8 GB free, 8%"; [] when nothing is known yet. `short` (a phone): the same without the totals
 * ("Memory 11.6 GB free", "GPU 7.4 GB free"). `low` marks a part that is running low (see lowMemory, busyCpu, lowGpu),
 * and `title` says why. A graphics card shows only when the computer has one nvidia-smi can read.
 */
export function statusParts(r, { short = false } = {}) {
  if (!r?.memory?.total) return [];
  const free = (avail, total) => (short ? `${gbText(avail)} GB free` : `${gbText(avail)}/${gbText(total)} GB free`);
  const parts = [];
  const mem = lowMemory(r);
  parts.push({ key: 'memory', text: `Memory ${free(r.memory.available, r.memory.total)}`, low: mem, title: mem ? LOW_MEMORY_WARNING : '' });
  if (r.cpu?.busy != null) {
    const busy = busyCpu(r);
    parts.push({ key: 'cpu', text: `CPU ${r.cpu.busy}%`, low: busy, title: busy ? BUSY_CPU_WARNING : '' });
  }
  const gpus = r.gpus ?? [];
  gpus.forEach((g, i) => {
    const low = lowGpu(g);
    const left = Math.max(0, g.total - g.used);
    parts.push({
      key: `gpu${i}`,
      text: `GPU${gpus.length > 1 ? ` ${i + 1}` : ''} ${free(left, g.total)}${!short && g.busy != null ? `, ${g.busy}%` : ''}`,
      low,
      title: low ? LOW_GPU_WARNING : '',
    });
  });
  return parts;
}

export const BUSY_CPU_WARNING = 'The CPU is nearly fully busy; a heavy command now would run slowly and slow other programs down.';
export const LOW_GPU_WARNING = 'The graphics card is nearly out of memory; a command that needs it now may fail with an out-of-memory error.';

export const LOW_MEMORY_WARNING ='Your computer is running low on memory; a heavy command now may make Branch Space or other programs stop.';
