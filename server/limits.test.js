// Run with: npm test — Claude's usage limits, from what the CLI prints to the top bar's wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRateLimitEvent, RateLimits, AccountLimits, signInOf } from './limits.js';
import { spawnClaude, setLimitsStore, eachLine } from './claude.js';
import { rateLimits } from './limits.js';
import { limitsView, windowText, buttonText, timeUntil } from '../web/src/limits.js';

// A real event, as Claude Code prints it.
const EVENT = {
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed_warning', resetsAt: 1795636800, rateLimitType: 'seven_day', utilization: 0.8,
    overageStatus: 'rejected', isUsingOverage: false, surpassedThreshold: 0.75,
    unifiedWindows: {
      five_hour: { utilization: 0.27, resetsAt: 1795369800, status: 'allowed' },
      seven_day: { utilization: 0.8, resetsAt: 1795636800, status: 'allowed_warning', surpassedThreshold: 0.75 },
    },
  },
};

test('reads both windows (5-hour and weekly) from a rate-limit event, with reset times in ms', () => {
  const p = parseRateLimitEvent(EVENT);
  assert.equal(p.status, 'allowed_warning');
  assert.deepEqual(p.windows.five_hour, { used: 0.27, resetsAt: 1795369800000, status: 'allowed' });
  assert.deepEqual(p.windows.seven_day, { used: 0.8, resetsAt: 1795636800000, status: 'allowed_warning' });
  assert.equal(parseRateLimitEvent({ type: 'assistant' }), null);
  assert.equal(parseRateLimitEvent(null), null);
});

test('an older event that only names one window still gives that window', () => {
  const p = parseRateLimitEvent({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 100 } });
  assert.deepEqual(p.windows, { five_hour: { used: null, resetsAt: 100000, status: 'rejected' } });
});

test('the store keeps the newest limits, ignores other lines, and announces changes', () => {
  const store = new RateLimits();
  const seen = [];
  store.on('change', (l) => seen.push(l));
  assert.equal(store.record('{"type":"assistant"}'), false);
  assert.equal(store.record('not json'), false);
  assert.equal(store.record(JSON.stringify(EVENT), 5), true);
  assert.equal(store.get().seenAt, 5);
  assert.equal(store.get().windows.five_hour.used, 0.27);
  assert.equal(seen.length, 1);
});

test('a window an event leaves out is kept until it starts over', () => {
  const store = new RateLimits();
  store.record(EVENT, 0);
  const only5h = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 1795369800 } } } };
  store.record(only5h, 1);
  assert.equal(store.get().windows.five_hour.used, 0.5);
  assert.equal(store.get().windows.seven_day.used, 0.8);
  store.record(only5h, 1795636800000 + 1); // the week has started over by now
  assert.equal(store.get().windows.seven_day, undefined);
});

test('limits are saved to a file and read back after a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-limits-'));
  const file = path.join(dir, 'sub', 'limits.json');
  const a = new RateLimits();
  a.useFile(file);
  a.record(EVENT, 7);
  const b = new RateLimits();
  b.useFile(file);
  assert.equal(b.get().seenAt, 7);
  assert.equal(b.get().windows.seven_day.used, 0.8);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('every Claude run reports its limits to the store, without taking the output from the caller', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-limits-bin-'));
  const bin = path.join(dir, 'fake-claude');
  fs.writeFileSync(bin, `#!/bin/sh\ncat >/dev/null\necho '${JSON.stringify(EVENT)}'\necho '{"type":"result","result":"ok"}'\n`, { mode: 0o755 });
  const store = new AccountLimits();
  setLimitsStore(store);
  try {
    const child = spawnClaude(['-p'], { cwd: dir, input: 'hi', bin });
    const lines = [];
    eachLine(child.stdout, (l) => lines.push(l));
    await new Promise((resolve) => child.on('close', resolve));
    assert.equal(lines.length, 2);
    assert.equal(store.get('default').windows.five_hour.used, 0.27);
  } finally {
    setLimitsStore(rateLimits);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const signIn = (dir, accountUuid, organizationUuid) =>
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid, organizationUuid, emailAddress: 'x' } }));

test('tells which sign-in a settings folder (or the home folder without one) uses', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-signin-'));
  const team = path.join(home, '.claude-team');
  fs.mkdirSync(team);
  try {
    assert.equal(signInOf({}, home), null);
    signIn(home, 'me', 'personal');
    signIn(team, 'me', 'team');
    assert.equal(signInOf({}, home), 'me/personal');
    assert.equal(signInOf({ CLAUDE_CONFIG_DIR: team }, home), 'me/team');
    // Signing the folder in to another subscription is noticed.
    signIn(team, 'me', 'other');
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(team, '.claude.json'), later, later);
    assert.equal(signInOf({ CLAUDE_CONFIG_DIR: team }, home), 'me/other');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("limits from another sign-in are not shown as the account's, nor mixed with its own", () => {
  const store = new RateLimits();
  store.record(EVENT, 1, 'me/team');
  assert.equal(store.get('me/team').windows.seven_day.used, 0.8);
  assert.equal(store.get(null).windows.seven_day.used, 0.8); // sign-in unknown: shown as before
  assert.equal(store.get('me/personal'), null);
  // The folder is now signed in to the personal plan: its report starts afresh, keeping nothing of the team's.
  const only5h = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1795369800 } } } };
  store.record(only5h, 2, 'me/personal');
  assert.deepEqual(Object.keys(store.get('me/personal').windows), ['five_hour']);
  // Limits saved before sign-ins were noted can't be told apart, so they aren't shown once the sign-in is known.
  const old = new RateLimits();
  old.record(EVENT, 1);
  assert.equal(old.get('me/personal'), null);
  assert.ok(old.get());
});

test('a Claude run notes the sign-in its settings folder uses with its limits', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-limits-who-'));
  const bin = path.join(dir, 'fake-claude');
  fs.writeFileSync(bin, `#!/bin/sh\ncat >/dev/null\necho '${JSON.stringify(EVENT)}'\n`, { mode: 0o755 });
  signIn(dir, 'me', 'team');
  const store = new AccountLimits();
  setLimitsStore(store);
  try {
    const child = spawnClaude(['-p'], { cwd: dir, input: 'hi', bin, env: { CLAUDE_CONFIG_DIR: dir } });
    await new Promise((resolve) => child.on('close', resolve));
    assert.equal(store.get('default', 'me/team').who, 'me/team');
    assert.equal(store.get('default', 'me/personal'), null);
  } finally {
    setLimitsStore(rateLimits);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the top bar's wording (web/src/limits.js) -----------------------------------------------------------------

const NOW = 1795369800000 - (2 * 60 + 10) * 60000; // 2 h 10 min before the 5-hour window starts over

test('the top bar shows each window as a percentage, the fullest one deciding the colour', () => {
  const store = new RateLimits();
  store.record(EVENT, NOW);
  const view = limitsView(store.get(), NOW);
  assert.deepEqual(view.windows.map((w) => [w.key, w.percent, w.level]), [['five_hour', 27, 'ok'], ['seven_day', 80, 'warning']]);
  assert.equal(view.level, 'warning');
  assert.equal(buttonText(view, NOW), 'Claude usage · 5 h 27% · week 80%');
  assert.match(windowText(view.windows[0], NOW), /^27% used · starts over in 2 h 10 min \(at .+\)$/);
});

test('a used-up limit says when Claude can work again', () => {
  const view = limitsView({ windows: { five_hour: { used: 1, resetsAt: NOW + 45 * 60000, status: 'rejected' } } }, NOW);
  assert.equal(view.level, 'blocked');
  assert.equal(buttonText(view, NOW), 'Claude limit reached · back in 45 min');
  assert.match(windowText(view.windows[0], NOW), /can't work until this starts over, in 45 min/);
});

test('a window whose reset time has passed shows as started over', () => {
  const view = limitsView({ windows: { five_hour: { used: 0.95, resetsAt: NOW - 1, status: 'allowed_warning' } } }, NOW);
  assert.equal(view.windows[0].percent, 0);
  assert.equal(view.level, 'ok');
  assert.match(windowText(view.windows[0], NOW), /Started over/);
});

test('nothing is shown before Claude has reported any limits', () => {
  assert.equal(limitsView(null), null);
  assert.equal(limitsView({ windows: {} }), null);
});

test('countdowns read naturally', () => {
  assert.equal(timeUntil(30 * 1000, 0), '1 min');
  assert.equal(timeUntil(60 * 60000, 0), '1 h');
  assert.equal(timeUntil((26 * 60) * 60000, 0), '1 day 2 h');
  assert.equal(timeUntil(3 * 24 * 60 * 60000, 0), '3 days');
});
