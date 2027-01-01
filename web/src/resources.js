// The computer's resources in the Console's status line (ConsoleStatus.jsx) and beside a slot picker (Resources.jsx; the
// numbers come from server/resources.js, sent every few seconds while a page is open): plain words for them.

const GB = 1024 ** 3;

/** A number of bytes as GB ("12.7", "16"); with `fixed`, always one decimal place ("16.0"), as the status line shows them. */
export function gbText(bytes, { fixed = false } = {}) {
  const n = Math.round((bytes / GB) * 10) / 10;
  return fixed || !Number.isInteger(n) ? n.toFixed(1) : String(n);
}

/** Whether free memory is low (below about 10% of it, or below 1 GB); the server says so too, as `low`. */
export function lowMemory(r) {
  const m = r?.memory;
  if (!m?.total) return false;
  return m.available < m.total * 0.1 || m.available < GB;
}

/**
 * The strip's parts (beside the slot picker), the same words as the Console's status line: ["RAM 12.7/16.0 GB",
 * "CPU 64%", "VRAM 3.1/8.0 GB"] (several graphics cards: "VRAM 1 …", "VRAM 2 …"), used out of the total; [] when nothing
 * is known. A graphics card shows only when the computer has one nvidia-smi can read; its utilization is in the tooltip.
 */
export function resourceParts(r) {
  return statusParts(r, { tags: false }).map((p) => p.text);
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

/**
 * A longer explanation for the strip's tooltip: used out of the total for RAM and each graphics card (with its
 * utilization), and whether memory is under pressure (or that this computer can't tell, away from Linux).
 */
export function resourceTitle(r) {
  if (!r?.memory?.total) return '';
  const lines = [`RAM: ${gbText(Math.max(0, r.memory.total - r.memory.available))} of ${gbText(r.memory.total)} GB used`];
  if (r.cpu?.cores) lines.push(`CPU: ${r.cpu.busy != null ? `${r.cpu.busy}% busy` : 'not measured yet'} on ${r.cpu.cores} cores`);
  for (const g of r.gpus ?? []) lines.push(`${g.name}: ${gbText(g.used)} of ${gbText(g.total)} GB used${g.busy != null ? `, ${g.busy}% busy` : ''}`);
  if (r.pressure === true) lines.push('Memory pressure: swapping heavily right now');
  else if (r.pressure === false) lines.push('Memory pressure: none (not swapping heavily)');
  else lines.push('Memory pressure (swapping) is not watched on this computer: only on Linux, from /proc/pressure/memory or /proc/vmstat.');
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

// On a phone, the totals stay while the whole line is at most this many characters (see lineChars); beyond it, used only.
const SHORT_LINE_MAX = 44;
// The room between two parts, in characters (the CSS gap is 1.1em, about two characters of the line's font).
export const PART_GAP_CH = 2;

/**
 * How many characters wide a line of `parts` is drawn: each part's label, its reserved room (never its current
 * value) and its tag, with the gaps between them. It depends only on things that don't change as the numbers do.
 */
export function lineChars(parts) {
  return parts.reduce((n, p) => n + p.label.length + 1 + p.room.length + (p.tag ? 1 + p.tag.length : 0), 0) + PART_GAP_CH * Math.max(0, parts.length - 1);
}

/** Whether memory is under pressure: the computer is swapping heavily (the server says so as `pressure`, Linux only). */
export function memoryPressure(r) {
  return r?.pressure === true;
}

/**
 * The parts of the Console's status line (ConsoleStatus.jsx) and the strip beside the slot picker (Resources.jsx):
 * [{ key, label, value, room, tag, text, low, title }], e.g. "RAM 3.6/15.2 GB", "CPU 2%", "VRAM 0.7/8.0 GB" (several
 * graphics cards: "VRAM 1 …", "VRAM 2 …"): what is used, out of the total, always with one decimal for GB; [] when
 * nothing is known yet. A graphics card's utilization is not on the line (it is in resourceTitle). `label` and `value`
 * are drawn apart (the label muted); `room` is the widest `value` can ever be ("15.2/15.2 GB", "100%"), from the totals
 * alone, so each part keeps its width as the numbers change: with tabular digits, `value` has the same dots, slash and
 * unit as `room` and never more digits. `tag` ("swapping", only with `tags`) is said after the RAM part while memory is
 * under pressure. `short` (a phone): the totals stay if the whole line (lineChars) is short enough, else "RAM 3.6 GB".
 * `low` marks a part in the warning state (judged from what is free, see lowMemory, busyCpu, lowGpu, and memory
 * pressure), and `title` says why.
 */
export function statusParts(r, { short = false, tags = true } = {}) {
  if (!r?.memory?.total) return [];
  const make = (withTotals) => {
    const gbPart = (u, total) => {
      const t = gbText(total, { fixed: true });
      const rest = withTotals ? `/${t} GB` : ' GB';
      return { value: `${gbText(Math.min(Math.max(0, u), total), { fixed: true })}${rest}`, room: `${t}${rest}` };
    };
    const parts = [];
    const mem = lowMemory(r);
    const pressure = memoryPressure(r);
    parts.push({ key: 'memory', label: 'RAM', ...gbPart(r.memory.total - r.memory.available, r.memory.total), tag: tags && pressure ? 'swapping' : '', low: mem || pressure, title: memoryWarning(r) });
    if (r.cpu?.busy != null) {
      const busy = busyCpu(r);
      parts.push({ key: 'cpu', label: 'CPU', value: `${r.cpu.busy}%`, room: '100%', tag: '', low: busy, title: busy ? BUSY_CPU_WARNING : '' });
    }
    const gpus = r.gpus ?? [];
    gpus.forEach((g, i) => {
      const low = lowGpu(g);
      parts.push({ key: `gpu${i}`, label: `VRAM${gpus.length > 1 ? ` ${i + 1}` : ''}`, ...gbPart(g.used, g.total), tag: '', low, title: low ? LOW_GPU_WARNING : '' });
    });
    for (const p of parts) p.text = `${p.label} ${p.value}${p.tag ? ` ${p.tag}` : ''}`;
    return parts;
  };
  const full = make(true);
  if (!short) return full;
  return lineChars(full) <= SHORT_LINE_MAX ? full : make(false);
}

/** The warning about memory, for the strip's line under the numbers and the RAM part's hover text: one sentence, '' when none. */
export function memoryWarning(r) {
  const low = lowMemory(r);
  const pressure = memoryPressure(r);
  if (low && pressure) return LOW_MEMORY_PRESSURE_WARNING;
  if (pressure) return MEMORY_PRESSURE_WARNING;
  return low ? LOW_MEMORY_WARNING : '';
}

export const BUSY_CPU_WARNING = 'The CPU is nearly fully busy; a heavy command now would run slowly and slow other programs down.';
export const LOW_GPU_WARNING = 'The graphics card is nearly out of memory; a command that needs it now may fail with an out-of-memory error.';

export const LOW_MEMORY_WARNING = 'Your computer is running low on memory; a heavy command now may make Branch Space or other programs stop.';
export const MEMORY_PRESSURE_WARNING = 'The computer is swapping heavily: programs are waiting for memory. A heavy command now will run very slowly or be killed.';
export const LOW_MEMORY_PRESSURE_WARNING = 'Your computer is low on memory and swapping heavily: programs are waiting for memory. A heavy command now will run very slowly or be killed.';
