// The computer's resources right now: memory, CPU and (when there is an NVIDIA card) the graphics card. It is the same
// computer for every open project, so the server keeps one reader (see index.js), which reads every few seconds while
// someone has a page open and sends the numbers to every open page (the Console's strip, see web/src/resources.js).
// Claude in the chat is told the same numbers with each message (see resourcesLine), so it can say when the computer is
// too busy for a heavy command and suggest the queue or waiting.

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
  return `(This computer right now: ${parts.join(', ')}.${low})\n`;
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
 * or nvidia-smi failed), low, at }. The readers are given in tests.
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
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!this.active()) {
        this.lastCpus = null; // (a CPU reading over the quiet time would say little about now)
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
    if (this.platform === 'linux') {
      try {
        const m = parseMeminfo(await this.readFile('/proc/meminfo'));
        if (m) return m;
      } catch {
        /* fall back below */
      }
    }
    return { total: this.totalmem(), available: this.freemem() };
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
    const r = { memory, cpu: { busy: cpuBusy(before, cpus), cores: cpus.length }, gpus, low: memoryLow(memory), at: this.now() };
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
