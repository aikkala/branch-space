// Run with: npm test — "Use leftover Claude allowance" (Settings): when allowance would go unused before it starts
// over, autopilot starts by itself in the ticked projects, by its usual rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  LeftoverPilot,
  chanceMark,
  cleanLeftoverSettings,
  inHours,
  leftoverChance,
  leftoverRouter,
  readLeftoverSettings,
  saveLeftoverSettings,
  startedText,
} from './leftover.js';
import { Tasks } from './tasks.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bs-leftover-'));
const H = 3600 * 1000;
const NOW = Date.UTC(2026, 11, 1, 12, 0);

/** Usage limits as limits.js keeps them. */
const limits = (five, week, status = 'allowed') => ({
  status,
  windows: {
    ...(five ? { five_hour: { used: five.used, resetsAt: NOW + five.inH * H, status: five.status ?? 'allowed' } } : {}),
    ...(week ? { seven_day: { used: week.used, resetsAt: NOW + week.inH * H, status: week.status ?? 'allowed' } } : {}),
  },
});

test('the settings are off by default, with no project ticked', () => {
  const s = cleanLeftoverSettings(null);
  assert.equal(s.on, false);
  assert.deepEqual(s.projects, []);
  assert.equal(s.hours.on, false);
  assert.equal(s.hours.from, '22:00');
  assert.equal(s.hours.to, '07:00');
});

test('settings are saved in the state folder, so they survive a restart', () => {
  const dir = tmp();
  saveLeftoverSettings(dir, { on: true, withinHours: 2, minUnused: 40 });
  saveLeftoverSettings(dir, { project: { path: '/work/a', on: true } });
  saveLeftoverSettings(dir, { project: { path: '/work/b', on: true } });
  saveLeftoverSettings(dir, { project: { path: '/work/a', on: false } });
  saveLeftoverSettings(dir, { hours: { on: true, from: '23:30', to: '6:00' } });
  const s = readLeftoverSettings(dir);
  assert.equal(s.on, true);
  assert.equal(s.withinHours, 2);
  assert.equal(s.minUnused, 40);
  assert.deepEqual(s.projects, ['/work/b']);
  assert.deepEqual(s.hours, { on: true, from: '23:30', to: '06:00' });
  assert.throws(() => saveLeftoverSettings(dir, { hours: { from: 'late' } }), /hours and minutes/);
});

test('the time window works across midnight', () => {
  const at = (h, m = 0) => new Date(2026, 11, 1, h, m);
  const night = { on: true, from: '22:00', to: '07:00' };
  assert.equal(inHours(night, at(23)), true);
  assert.equal(inHours(night, at(3)), true);
  assert.equal(inHours(night, at(7)), false);
  assert.equal(inHours(night, at(12)), false);
  const day = { on: true, from: '09:00', to: '17:00' };
  assert.equal(inHours(day, at(10)), true);
  assert.equal(inHours(day, at(18)), false);
  assert.equal(inHours({ ...night, on: false }, at(12)), true);
});

test('a chance: the 5-hour allowance starts over soon with most of it unused', () => {
  const { chance } = leftoverChance(limits({ used: 0.2, inH: 1 }, { used: 0.3, inH: 80 }), { withinHours: 1.5, minUnused: 30 }, NOW);
  assert.equal(chance.key, 'five_hour');
  assert.ok(Math.abs(chance.unused - 0.8) < 1e-9);
  assert.equal(chance.resetsAt, NOW + H);
  assert.match(startedText(chance, NOW), /80% of the 5-hour allowance was still unused/);
});

test('no chance when the reset is far off, too little is unused, or nothing is known', () => {
  const opts = { withinHours: 1.5, minUnused: 30 };
  assert.ok(leftoverChance(limits({ used: 0.2, inH: 3 }, { used: 0.3, inH: 80 }), opts, NOW).reason);
  assert.ok(leftoverChance(limits({ used: 0.9, inH: 1 }, { used: 0.3, inH: 80 }), opts, NOW).reason);
  assert.match(leftoverChance(null, opts, NOW).reason, /hasn't reported/);
});

test('no chance while a limit is used up, or when the weekly allowance is itself nearly used up', () => {
  const opts = { withinHours: 1.5, minUnused: 30 };
  assert.match(leftoverChance(limits({ used: 0.2, inH: 1 }, { used: 1, inH: 80, status: 'rejected' }, 'rejected'), opts, NOW).reason, /used up/);
  assert.ok(leftoverChance(limits({ used: 0.2, inH: 1 }, { used: 0.9, inH: 80 }), opts, NOW).reason);
  // …unless the weekly one starts over soon too: then both are spare.
  assert.equal(leftoverChance(limits({ used: 0.2, inH: 1 }, { used: 0.9, inH: 1.2 }), opts, NOW).chance.key, 'five_hour');
});

test('the weekly allowance counts too', () => {
  const { chance } = leftoverChance(limits({ used: 0.95, inH: 4 }, { used: 0.4, inH: 1 }), { withinHours: 2, minUnused: 50 }, NOW);
  // The 5-hour window is 95% used but resets after the horizon: the weekly is the leftover, if the 5-hour has room.
  assert.equal(chance, undefined);
  const ok = leftoverChance(limits({ used: 0.3, inH: 4 }, { used: 0.4, inH: 1 }), { withinHours: 2, minUnused: 50 }, NOW).chance;
  assert.equal(ok.key, 'seven_day');
  assert.equal(ok.name, 'the weekly allowance');
});

/** A pilot with fake limits and a fake project starter. */
function pilotFor(dir, { limitsNow, result = 'started', now = NOW, apiKey = false } = {}) {
  const starts = [];
  const pilot = new LeftoverPilot({
    stateDir: dir,
    limitsFor: () => limitsNow,
    start: async (folder, chance) => {
      starts.push({ folder, chance });
      return typeof result === 'function' ? result(folder) : result;
    },
    apiKey: () => apiKey,
    now: () => now,
    log: { error() {} },
  });
  return { pilot, starts };
}

test('starts autopilot only in ticked projects, only when switched on', async () => {
  const dir = tmp();
  const { pilot, starts } = pilotFor(dir, { limitsNow: limits({ used: 0.1, inH: 1 }, { used: 0.2, inH: 90 }) });
  saveLeftoverSettings(dir, { project: { path: '/work/a', on: true } });
  await pilot.check();
  assert.equal(starts.length, 0, 'off by default');
  saveLeftoverSettings(dir, { on: true });
  await pilot.check();
  assert.deepEqual(starts.map((s) => s.folder), ['/work/a']);
  assert.equal(pilot.lastStarts.length, 1);
});

test('once started for an allowance it does not start again (also after a restart) until that allowance starts over', async () => {
  const dir = tmp();
  saveLeftoverSettings(dir, { on: true, project: { path: '/work/a', on: true } });
  const now = limits({ used: 0.1, inH: 1 }, { used: 0.2, inH: 90 });
  const first = pilotFor(dir, { limitsNow: now });
  await first.pilot.check();
  assert.equal(first.starts.length, 1);
  // The person stopped autopilot; a restarted app looks again a minute later.
  const again = pilotFor(dir, { limitsNow: now });
  await again.pilot.check();
  assert.equal(again.starts.length, 0);
  assert.equal(readLeftoverSettings(dir).started['/work/a'], chanceMark(first.starts[0].chance));
  // The next 5-hour window, about to start over too: a new chance.
  const next = pilotFor(dir, { limitsNow: limits({ used: 0.1, inH: 1 }, { used: 0.2, inH: 90 }), now: NOW + 5 * H });
  next.pilot.limitsFor = () => ({ windows: { five_hour: { used: 0.1, resetsAt: NOW + 6 * H } } });
  await next.pilot.check();
  assert.equal(next.starts.length, 1);
});

test('with no waiting tasks it tries again later', async () => {
  const dir = tmp();
  saveLeftoverSettings(dir, { on: true, project: { path: '/work/a', on: true } });
  let result = 'nothing';
  const { pilot, starts } = pilotFor(dir, { limitsNow: limits({ used: 0.1, inH: 1 }, null), result: () => result });
  await pilot.check();
  result = 'started';
  await pilot.check();
  assert.equal(starts.length, 2);
  assert.equal(pilot.lastStarts.length, 1);
});

test('does nothing when Claude uses an API key, or outside the chosen hours', async () => {
  const dir = tmp();
  saveLeftoverSettings(dir, { on: true, project: { path: '/work/a', on: true } });
  const key = pilotFor(dir, { limitsNow: limits({ used: 0.1, inH: 1 }, null), apiKey: true });
  await key.pilot.check();
  assert.equal(key.starts.length, 0);
  const noon = new Date(2026, 11, 1, 12, 0).getTime();
  saveLeftoverSettings(dir, { hours: { on: true, from: '22:00', to: '07:00' } });
  const day = pilotFor(dir, { limitsNow: { windows: { five_hour: { used: 0.1, resetsAt: noon + H } } }, now: noon });
  await day.pilot.check();
  assert.equal(day.starts.length, 0);
});

test('Tasks.startForLeftover switches autopilot on with its usual choices and says why; a manual change clears that', () => {
  const tasks = new Tasks(null, tmp());
  assert.equal(tasks.startForLeftover({ text: 'why' }), false, 'nothing to build');
  tasks.add({ prompt: 'Build a thing', base: 'main' });
  tasks.setAutopilot({ maxParallel: 2, gather: false });
  assert.equal(tasks.startForLeftover({ key: 'five_hour', text: 'why' }), true);
  assert.equal(tasks.autopilot.on, true);
  assert.equal(tasks.autopilot.only, null);
  assert.equal(tasks.autopilot.maxParallel, 2);
  assert.equal(tasks.autopilot.gather, false);
  assert.equal(tasks.autopilot.leftover.text, 'why');
  assert.equal(tasks.startForLeftover({ text: 'again' }), false, 'already on');
  // Kept with the task list, so the message shows again after a restart.
  assert.equal(JSON.parse(fs.readFileSync(tasks.file, 'utf8')).autopilot.leftover.key, 'five_hour');
  tasks.setAutopilot({ on: false });
  assert.equal(tasks.autopilot.leftover, null);
});

test('the Settings route lists open and recent projects, says when an API key is used, and saves changes', async () => {
  const dir = tmp();
  const pilot = new LeftoverPilot({ stateDir: dir, limitsFor: () => null, start: async () => 'nothing', apiKey: () => true });
  const app = express();
  app.use('/api/leftover', leftoverRouter(pilot, { projects: () => [{ path: '/work/a', name: 'a', open: true }, { path: '/work/b', name: 'b', open: false }] }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/leftover`;
  try {
    const got = await (await fetch(base)).json();
    assert.equal(got.apiKey, true);
    assert.equal(got.settings.on, false);
    assert.equal(got.settings.started, undefined);
    assert.deepEqual(got.projects.map((p) => p.name), ['a', 'b']);
    const saved = await (await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: { path: '/work/b', on: true } }) })).json();
    assert.deepEqual(saved.settings.projects, ['/work/b']);
    const bad = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hours: { to: '25:00' } }) });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});

test("the page sends Settings' leftover requests to the app, not to the project it shows", async () => {
  const { apiUrl } = await import('../web/src/api.js');
  assert.equal(apiUrl('/api/leftover', 'alpha-1'), '/api/leftover');
});
