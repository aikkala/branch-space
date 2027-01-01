// The computer's resources right now: memory, CPU and (when there is an NVIDIA card) the graphics card. It is the same
// computer for every open project, so the server keeps one reader (see index.js), which reads every few seconds while
// someone has a page open and sends the numbers to every open page (the Console's strip, see web/src/resources.js).
// Claude in the chat is told the same numbers with each message (see resourcesLine), so it can say when the computer is
// too busy for a heavy command and suggest the queue or waiting.
//
// Memory pressure (Linux only): whether the computer is swapping heavily right now, so programs wait for memory. It is
// judged from the kernel's pressure stall information (/proc/pressure/memory), or, where that is missing, from how fast
// pages are swapped in and out (/proc/vmstat), plus swap being nearly full; only when it lasts several readings (see
// pressureStep). It is never shown as an amount of swap used: on Linux that is mostly idle pages, and it stays high
// long after the pressure is over. Elsewhere (macOS, Windows, or when those files can't be read) `pressure` is null.

import os from 'node:os';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';

const GB = 1024 ** 3;
export const READ_MS = 3000; // how often the numbers are read while someone is looking
export const GPU_MS = 5000; // nvidia-smi at most this often
export const GPU_TIMEOUT_MS = 3000;
export const MISSING_RETRY_MS = 5 * 60 * 1000; // no nvidia-smi: look again only now and then
const FRESH_MS = 10000; // numbers this new are good enough for Claude

/** Total and available memory in bytes from the text of /proc/meminfo ({ total, available }), or null when it has neither. */
export function parseMeminfo(text) {
  const kb = (key) => {
    const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(text ?? '');
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = kb('MemTotal');
  if (!total) return null;
  let available = kb('MemAvailable');
  // (Very old kernels have no MemAvailable: free plus what the system can give back is close.)
  if (available == null) available = (kb('MemFree') ?? 0) + (kb('Buffers') ?? 0) + (kb('Cached') ?? 0);
  return { total, available: Math.min(available, total) };
}

/**
 * The graphics cards from nvidia-smi's output (`--query-gpu=name,memory.used,memory.total,utilization.gpu
 * --format=csv,noheader,nounits`): [{ name, used, total (bytes), busy (percent or null) }]. Lines it can't read are left out.
 */
export function parseNvidiaSmi(text) {
  const cards = [];
  for (const line of String(text ?? '').split('\n')) {
    const parts = line.split(',').map((p) => p.trim());
    if (parts.length < 4) continue;
    const [name, used, total, busy] = parts;
    const usedMb = Number(used);
    const totalMb = Number(total);
    if (!name || !Number.isFinite(usedMb) || !Number.isFinite(totalMb) || totalMb <= 0) continue;
    const busyN = Number(busy);
    cards.push({ name, used: usedMb * 1024 * 1024, total: totalMb * 1024 * 1024, busy: busy !== '' && Number.isFinite(busyN) ? busyN : null });
  }
  return cards;
}

/** Overall CPU use in percent between two readings of os.cpus(), or null when it can't tell. */
export function cpuBusy(before, after) {
  if (!before?.length || !after?.length || before.length !== after.length) return null;
  let idle = 0;
  let total = 0;
  for (let i = 0; i < after.length; i++) {
    const a = before[i].times;
    const b = after[i].times;
    for (const k of Object.keys(b)) total += b[k] - (a[k] ?? 0);
    idle += b.idle - a.idle;
  }
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round(((total - idle) / total) * 100)));
}

/** The `some avg10` value of /proc/pressure/memory (the share of the last 10 s some task waited for memory, in percent), or null. */
export function parsePsi(text) {
  const m = /^some\b.*\bavg10=([\d.]+)/m.exec(text ?? '');
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** The pages swapped in and out since the computer started, from /proc/vmstat ({ pswpin, pswpout }), or null. */
export function parseVmstat(text) {
  const n = (key) => {
    const m = new RegExp(`^${key}\\s+(\\d+)`, 'm').exec(text ?? '');
    return m ? Number(m[1]) : null;
  };
  const pswpin = n('pswpin');
  const pswpout = n('pswpout');
  return pswpin == null || pswpout == null ? null : { pswpin, pswpout };
}

/** Swap's size and what is free of it in bytes, from /proc/meminfo ({ total, free }), or null when it doesn't say. */
export function parseSwap(text) {
  const kb = (key) => {
    const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(text ?? '');
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = kb('SwapTotal');
  const free = kb('SwapFree');
  return total == null || free == null ? null : { total, free };
}

// When one reading counts as memory pressure (a reading is every READ_MS, 3 s):
// - PSI: some task waited for memory at least 10% of the last 10 s (`some avg10` >= 10). A computer that merely has a
//   lot in swap stays near 0; a few percent come and go when a big program starts, so 10 is clearly beyond that.
// - Without PSI: at least 256 pages a second swapped in and out together (about 1 MB/s with 4 KB pages), kept up
//   between two readings: a busy disk cache never does that, thrashing does.
// - Either way: swap is in use and nearly full (under 5% of it free, or under 64 MB): the computer has nowhere left to
//   put memory.
export const PSI_SOME_AVG10 = 10;
export const SWAP_PAGES_PER_S = 256;
const SWAP_FULL_SHARE = 0.05;
const SWAP_FULL_BYTES = 64 * 1024 ** 2;
// The warning starts after this many readings in a row with pressure (about 9 s), and ends after this many without
// (about 15 s), so it doesn't flicker on a short burst or at the edge of a threshold.
export const PRESSURE_ON_READINGS = 3;
export const PRESSURE_OFF_READINGS = 5;

/**
 * Whether one reading shows memory pressure: `psi` (some avg10, or null), `swapRate` (pages swapped in and out per
 * second since the last reading, or null) and `swap` ({ total, free } or null).
 */
export function pressureSignal({ psi = null, swapRate = null, swap = null } = {}) {
  if (psi != null && psi >= PSI_SOME_AVG10) return true;
  if (psi == null && swapRate != null && swapRate >= SWAP_PAGES_PER_S) return true;
  // (Swap "in use": more than half of it, so a tiny swap area with little in it doesn't count as full.)
  if (swap?.total > 0 && swap.total - swap.free > swap.total / 2 && swap.free < Math.max(swap.total * SWAP_FULL_SHARE, SWAP_FULL_BYTES)) return true;
  return false;
}

/**
 * The hysteresis: the next { on, streak } after a reading whose signal is `signal` (true, false, or null when it
 * can't be measured, which clears it). `on` changes only after PRESSURE_ON_READINGS readings in a row that say so (to
 * turn on) or PRESSURE_OFF_READINGS (to turn off); `streak` counts the readings so far that disagree with `on`.
 */
export function pressureStep(state, signal) {
  if (signal == null) return { on: false, streak: 0 };
  const on = !!state?.on;
  if (signal === on) return { on, streak: 0 };
  const streak = (state?.streak ?? 0) + 1;
  return streak >= (on ? PRESSURE_OFF_READINGS : PRESSURE_ON_READINGS) ? { on: signal, streak: 0 } : { on, streak };
}

/** Whether free memory is low: below about 10% of it, or below 1 GB. */
export function memoryLow(memory) {
  if (!memory?.total) return false;
  return memory.available < memory.total * 0.1 || memory.available < GB;
}

/** A number of bytes as GB for a sentence ("3.3", "16"). */
export function gb(bytes) {
  const n = Math.round((bytes / GB) * 10) / 10;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * The one line Claude in the chat is told about the computer with each message, or '' when nothing is known, e.g.
 * "(This computer right now: memory 3.3 of 16 GB free, CPU 40% busy on 8 cores, graphics card 2.1 of 8 GB free.)"
 */
export function resourcesLine(r) {
  if (!r?.memory) return '';
  const parts = [`memory ${gb(r.memory.available)} of ${gb(r.memory.total)} GB free`];
  if (r.cpu?.busy != null) parts.push(`CPU ${r.cpu.busy}% busy on ${r.cpu.cores} cores`);
  else if (r.cpu?.cores) parts.push(`${r.cpu.cores} CPU cores`);
  const gpus = r.gpus ?? [];
  gpus.forEach((g, i) => {
    const label = gpus.length > 1 ? `graphics card ${i + 1} (${g.name})` : 'graphics card';
    parts.push(`${label} ${gb(Math.max(0, g.total - g.used))} of ${gb(g.total)} GB free${g.busy != null ? `, ${g.busy}% busy` : ''}`);
  });
  const low = memoryLow(r.memory) ? ' Memory is low right now.' : '';
  const pressure = r.pressure ? ' Memory is under pressure (swapping) right now.' : '';
  return `(This computer right now: ${parts.join(', ')}.${low}${pressure})\n`;
}

/** Runs nvidia-smi: its output, or rejects (not there, failed or took too long). */
function runNvidiaSmi(timeout) {
  return new Promise((resolve, reject) => {
    execFile('nvidia-smi', ['--query-gpu=name,memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'], { timeout, windowsHide: true }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

/**
 * The shared reader. `active()`: whether someone is looking (pages open); it reads only then. Emits 'update' with each
 * new reading: { memory: { total, available }, cpu: { busy, cores }, gpus: [...] (empty when there is no NVIDIA card
 * or nvidia-smi failed), low, pressure (true while the computer is swapping heavily, see pressureStep; null where it
 * can't be told: away from Linux, or without /proc/pressure/memory and /proc/vmstat), at }. The readers are given in tests.
 */
export class Resources extends EventEmitter {
  constructor({ active = () => true, readMs = READ_MS, gpuMs = GPU_MS, gpuTimeoutMs = GPU_TIMEOUT_MS, platform = process.platform, readFile = (f) => fs.promises.readFile(f, 'utf8'), cpus = () => os.cpus(), totalmem = () => os.totalmem(), freemem = () => os.freemem(), nvidiaSmi = runNvidiaSmi, now = () => Date.now() } = {}) {
    super();
    Object.assign(this, { active, readMs, gpuMs, gpuTimeoutMs, platform, readFile, cpus, totalmem, freemem, nvidiaSmi, now });
    this.latest = null;
    this.lastCpus = null;
    this.gpus = [];
    this.gpuAt = -Infinity;
    this.gpuMissingAt = null;
    this.gpuReading = null;
    this.timer = null;
    this.meminfo = null; // the last text of /proc/meminfo (for swap)
    this.lastVmstat = null; // { pswpin, pswpout, at }: to compare the next reading with (without PSI)
    this.pressureState = { on: false, streak: 0 };
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!this.active()) {
        this.lastCpus = null; // (a CPU reading over the quiet time would say little about now)
        this.lastVmstat = null; // (nor a swap rate)
        this.pressureState = { on: false, streak: 0 };
        return;
      }
      this.read().catch(() => {});
    }, this.readMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  async memory() {
    this.meminfo = null;
    if (this.platform === 'linux') {
      try {
        const text = await this.readFile('/proc/meminfo');
        this.meminfo = text;
        const m = parseMeminfo(text);
        if (m) return m;
      } catch {
        /* fall back below */
      }
    }
    return { total: this.totalmem(), available: this.freemem() };
  }

  /**
   * Whether this reading shows memory pressure (see pressureSignal): true or false, or null where it can't be told
   * (away from Linux, or when neither /proc/pressure/memory nor /proc/vmstat can be read). Call after memory().
   */
  async pressureNow() {
    if (this.platform !== 'linux') return null;
    const read = async (f) => {
      try {
        return await this.readFile(f);
      } catch {
        return null;
      }
    };
    const psi = parsePsi(await read('/proc/pressure/memory'));
    let swapRate = null;
    if (psi == null) {
      const v = parseVmstat(await read('/proc/vmstat'));
      if (!v) return null;
      const t = this.now();
      const prev = this.lastVmstat;
      this.lastVmstat = { ...v, at: t };
      if (prev && t > prev.at) swapRate = (Math.max(0, v.pswpin - prev.pswpin) + Math.max(0, v.pswpout - prev.pswpout)) / ((t - prev.at) / 1000);
    }
    return pressureSignal({ psi, swapRate, swap: parseSwap(this.meminfo) });
  }

  /** The graphics cards, read again only every few seconds; [] when there is no nvidia-smi or it failed. */
  async graphics() {
    const t = this.now();
    if (this.gpuMissingAt != null && t - this.gpuMissingAt < MISSING_RETRY_MS) return [];
    if (t - this.gpuAt < this.gpuMs) return this.gpus;
    if (this.gpuReading) return this.gpuReading;
    this.gpuAt = t;
    this.gpuReading = (async () => {
      try {
        this.gpus = parseNvidiaSmi(await this.nvidiaSmi(this.gpuTimeoutMs));
        this.gpuMissingAt = null;
      } catch (err) {
        this.gpus = [];
        if (err?.code === 'ENOENT') this.gpuMissingAt = this.now();
      }
      return this.gpus;
    })().finally(() => {
      this.gpuReading = null;
    });
    return this.gpuReading;
  }

  /** Reads everything now, keeps it as `latest` and emits 'update'. */
  async read() {
    const before = this.lastCpus;
    const cpus = this.cpus();
    this.lastCpus = cpus;
    const [memory, gpus] = await Promise.all([this.memory(), this.graphics()]);
    const signal = await this.pressureNow();
    this.pressureState = pressureStep(this.pressureState, signal);
    const pressure = signal == null ? null : this.pressureState.on;
    const r = { memory, cpu: { busy: cpuBusy(before, cpus), cores: cpus.length }, gpus, low: memoryLow(memory), pressure, at: this.now() };
    this.latest = r;
    this.emit('update', r);
    return r;
  }

  /** Numbers new enough for Claude: the latest ones, or read now (with a short CPU sample when there is none to compare). */
  async fresh() {
    if (this.latest && this.now() - this.latest.at < FRESH_MS && this.latest.cpu.busy != null) return this.latest;
    try {
      if (!this.lastCpus) {
        this.lastCpus = this.cpus();
        await new Promise((r) => setTimeout(r, 500));
      }
      return await this.read();
    } catch {
      return this.latest;
    }
  }
}
