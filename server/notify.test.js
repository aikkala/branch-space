// Run with: npm test — notifications (Settings → Notifications): which events are told, phone alerts, the usage limit,
// autopilot stopping, and what clicking a browser notification opens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  LimitWatch,
  NOTIFY_EVENTS,
  Notifier,
  alertLine,
  autopilotWhat,
  cleanNotifySettings,
  jobOutcome,
  notifyRouter,
  outcomeOf,
  readNotifySettings,
  saveNotifySettings,
  sendPhoneAlert,
} from './notify.js';
import { Tasks } from './tasks.js';
import { Jobs } from './jobs.js';
import {
  claimDelay,
  claimNotification,
  clickAction,
  notificationOptions,
  placeFromSearch,
  placeUrl,
} from '../web/src/notifications.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bs-notify-'));

/** A fetch that remembers what it was asked to send. */
function fakeFetch({ status = 200 } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, ...init });
    return { ok: status < 400, status, statusText: status < 400 ? 'OK' : 'Forbidden' };
  };
  fn.calls = calls;
  return fn;
}
const settle = () => new Promise((r) => setTimeout(r, 10));

test('by default questions, autopilot stopping, the usage limit and signing in are ticked, finished tasks are not', () => {
  const s = cleanNotifySettings(null);
  assert.deepEqual(s.events, { question: true, done: false, unfinished: false, autopilot: true, password: true, answer: true, limit: true, signin: true });
  assert.deepEqual(s.phone, { on: false, url: '' });
  assert.equal(NOTIFY_EVENTS.length, 8);
});

test('settings are saved for the whole app; a phone address must be a web address', () => {
  const dir = tmp();
  saveNotifySettings(dir, { events: { done: true, question: false } });
  assert.equal(readNotifySettings(dir).events.done, true);
  assert.equal(readNotifySettings(dir).events.question, false);
  assert.throws(() => saveNotifySettings(dir, { phone: { url: 'not an address' } }), /not a web address/);
  assert.throws(() => saveNotifySettings(dir, { phone: { on: true } }), /Enter the address/);
  assert.throws(() => saveNotifySettings(dir, { phone: { url: 'file:///etc/passwd' } }), /not a web address/);
  const saved = saveNotifySettings(dir, { phone: { on: true, url: 'https://ntfy.sh/my-topic' } });
  assert.deepEqual(saved.phone, { on: true, url: 'https://ntfy.sh/my-topic' });
  // Clearing the address switches phone alerts off.
  assert.deepEqual(saveNotifySettings(dir, { phone: { url: '' } }).phone, { on: false, url: '' });
});

test('the line sent says project, task title and what happened, kept short and on one line', () => {
  assert.equal(alertLine({ projectName: 'shop', title: 'Add a dark mode', what: 'Claude has a question for you' }),
    'shop: “Add a dark mode” – Claude has a question for you');
  assert.equal(alertLine({ what: 'Claude can work again' }), 'Claude can work again');
  const long = alertLine({ projectName: 'p', title: `First line\n${'x'.repeat(300)}`, what: 'done' });
  assert.ok(!long.includes('\n'));
  assert.ok(long.length <= 200);
});

test('only a task ending after running is told, once; stopping Claude by hand is not', () => {
  const job = (status, extra = {}) => ({ kind: 'task', status, ...extra });
  assert.equal(jobOutcome('running', job('question')).kind, 'question');
  assert.equal(jobOutcome('running', job('done')).kind, 'done');
  assert.equal(jobOutcome('running', job('failed')).kind, 'unfinished');
  assert.match(jobOutcome('running', job('failed', { unfinishedReason: 'x' })).what, /isn't finished/);
  assert.equal(jobOutcome('running', job('skipped')).kind, 'unfinished');
  assert.equal(jobOutcome('running', job('stopped')), null);
  assert.equal(jobOutcome('done', job('done')), null); // a later change to a finished job
  assert.equal(jobOutcome(undefined, job('done')), null);
  assert.equal(jobOutcome('running', { kind: 'catch-up', status: 'done' }), null); // autopilot's own gathering
  assert.match(outcomeOf(job('interrupted')).what, /interrupted/);
});

test('the notifier sends each event once, only when ticked, to the pages and the phone', async () => {
  const dir = tmp();
  saveNotifySettings(dir, { phone: { on: true, url: 'https://ntfy.sh/t' } });
  const fetchImpl = fakeFetch();
  const n = new Notifier({ stateDir: dir, fetchImpl, log: { error() {} } });
  const pages = [];
  n.on('notify', (e) => pages.push(e));
  const ev = { kind: 'question', key: 'q1', project: { id: 'p1', name: 'shop' }, title: 'Dark mode', what: 'Claude has a question for you', open: { branch: 'feature/dark', place: 'chat' } };
  assert.ok(n.notify(ev));
  assert.equal(n.notify(ev), null); // the same event again
  assert.equal(n.notify({ ...ev, kind: 'done', key: 'd1' }), null); // not ticked by default
  await settle();
  assert.equal(pages.length, 1);
  assert.deepEqual(pages[0].open, { branch: 'feature/dark', place: 'chat' });
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, 'https://ntfy.sh/t');
  assert.equal(fetchImpl.calls[0].method, 'POST');
  assert.equal(fetchImpl.calls[0].body, 'shop: “Dark mode” – Claude has a question for you');
});

test('a phone alert the service refuses is a plain error, remembered for Settings', async () => {
  await assert.rejects(sendPhoneAlert('https://ntfy.sh/t', 'x', { fetchImpl: fakeFetch({ status: 403 }) }), /ntfy\.sh didn't take the alert/);
  const dir = tmp();
  saveNotifySettings(dir, { phone: { on: true, url: 'https://ntfy.sh/t' } });
  const n = new Notifier({ stateDir: dir, fetchImpl: fakeFetch({ status: 403 }), log: { error() {} } });
  n.notify({ kind: 'limit', key: 'l', what: 'used up' });
  await settle();
  assert.match(n.lastPhoneError, /403/);
});

test('the usage limit: used up is said once per account, and again when Claude can work again', () => {
  const dir = tmp();
  const n = new Notifier({ stateDir: dir, fetchImpl: fakeFetch() });
  const sent = [];
  n.on('notify', (e) => sent.push(e));
  const timers = [];
  const watch = new LimitWatch(n, {
    now: () => 1000,
    describe: () => ({ name: null, projects: [{ id: 'p1', name: 'shop' }] }),
    setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    clearTimer: () => {},
  });
  assert.equal(watch.hit('default', 61000), true);
  assert.equal(watch.hit('default', 61000), false); // a second job hitting it says nothing new
  watch.report('default', { status: 'rejected', resetsAt: 61000 });
  assert.equal(sent.length, 1);
  assert.match(sent[0].what, /usage limit is used up/);
  assert.match(sent[0].what, /resets at/);
  assert.equal(sent[0].project.name, 'shop');
  // At the reset time (plus a little), Claude can work again.
  assert.equal(timers.at(-1).ms, 65000);
  timers.at(-1).fn();
  assert.equal(sent.length, 2);
  assert.match(sent[1].what, /can work again/);
  // A run let through later says nothing more.
  watch.report('default', { status: 'allowed' });
  assert.equal(sent.length, 2);
  // Used up again later: said again.
  watch.report('default', { status: 'rejected', resetsAt: null });
  watch.report('default', { status: 'allowed_warning' });
  assert.equal(sent.length, 4);
});

test('autopilot says once that it stopped: done, stuck behind an unfinished task, or out of usage', async () => {
  const dir = tmp();
  const tasks = new Tasks(null, dir);
  const reasons = [];
  tasks.on('autopilotStopped', ({ reason }) => reasons.push(reason));
  tasks.autopilot.on = true;
  tasks.autopilot.gather = false;
  await tasks.tick({ startJob: async () => { throw new Error('no'); }, taken: async () => new Set() });
  assert.deepEqual(reasons, ['done']);
  await tasks.tick({ startJob: async () => {}, taken: async () => new Set() }); // off now: nothing more
  assert.deepEqual(reasons, ['done']);
  tasks.autopilot.on = true;
  tasks.stopForLimit(null);
  assert.deepEqual(reasons, ['done', 'limit']);
  assert.match(autopilotWhat('stuck'), /wait on one that didn't finish/);
  assert.match(autopilotWhat('error'), /something went wrong/);
});

test('work going on when the app stopped is noted as interrupted once, and saved so', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify([{ id: 'a', branch: 'b1', kind: 'task', status: 'running' }, { id: 'c', branch: 'b2', kind: 'task', status: 'done' }]));
  const jobs = new Jobs({ path: dir }, dir);
  assert.deepEqual(jobs.interruptedAtStart.map((j) => j.branch), ['b1']);
  const again = new Jobs({ path: dir }, dir);
  assert.deepEqual(again.interruptedAtStart, []);
  assert.equal(again.jobs.get('b1').status, 'interrupted');
});

test('the routes: settings, a test alert, and the live stream for the pages', async () => {
  const dir = tmp();
  const fetchImpl = fakeFetch();
  const n = new Notifier({ stateDir: dir, fetchImpl });
  const app = express();
  app.use('/api/notifications', notifyRouter(n));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/notifications`;
  try {
    const got = await (await fetch(base)).json();
    assert.equal(got.events.length, 8);
    const bad = await fetch(`${base}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(bad.status, 400);
    const ok = await fetch(`${base}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://ntfy.sh/x' }) });
    assert.equal(ok.status, 200);
    assert.match(fetchImpl.calls[0].body, /test alert/);
    const saved = await (await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: { done: true } }) })).json();
    assert.equal(saved.settings.events.done, true);

    const controller = new AbortController();
    const res = await fetch(`${base}/stream`, { signal: controller.signal });
    const reader = res.body.getReader();
    await reader.read(); // ": connected"
    n.notify({ kind: 'done', key: 'k', project: { id: 'p', name: 'shop' }, title: 'T', what: 'Claude finished this task' });
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    assert.match(text, /^data: /);
    assert.equal(JSON.parse(text.slice(6)).line, 'shop: “T” – Claude finished this task');
    controller.abort();
  } finally {
    server.close();
  }
});

test('in the browser: one tab shows each notification, and clicking it opens the right place', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(claimNotification('a', storage), true);
  assert.equal(claimNotification('a', storage), false); // another tab already showed it
  const n = { id: 'x', project: { id: 'p1', name: 'shop' }, title: 'Dark mode', what: 'Claude has a question for you', open: { branch: 'feature/dark', place: 'chat' } };
  assert.equal(claimDelay(n, 'p1'), 0); // the tab showing that project shows it
  assert.ok(claimDelay(n, 'p2') > 0);
  assert.deepEqual(notificationOptions(n), { title: 'shop · Branch Space', body: '“Dark mode” – Claude has a question for you', tag: 'branch-space-x' });
  assert.equal(clickAction(n, 'p1'), 'here');
  assert.equal(clickAction(n, 'p2'), 'open');
  assert.equal(clickAction(n, null), 'go');
  assert.equal(clickAction({ id: 'y', what: 'Claude can work again' }, 'p1'), 'focus');
  const url = placeUrl('p1', n.open);
  assert.equal(url, '/p/p1/?branch=feature%2Fdark&open=chat');
  assert.deepEqual(placeFromSearch(url.slice(url.indexOf('?'))), { branch: 'feature/dark', place: 'chat' });
  assert.deepEqual(placeFromSearch('?open=tasks'), { branch: null, place: 'tasks' });
  assert.deepEqual(placeFromSearch('?branch=main'), { branch: 'main', place: 'branch' }); // "look at this branch" links
  assert.equal(placeFromSearch(''), null);
  assert.equal(placeFromSearch('?open=chat'), null);
});

test('a console waiting for the password has a plain line, with the command kept short', async () => {
  const { passwordWhat } = await import('./notify.js');
  assert.equal(passwordWhat('sudo apt install foo'), 'the command “sudo apt install foo” is waiting for your password');
  assert.match(passwordWhat('sudo ' + 'x'.repeat(200)), /…” is waiting/);
  assert.equal(passwordWhat(''), 'a command is waiting for your password');
});

test('a job waiting for an answer has a plain line, with the command kept short', async () => {
  const { answerWhat } = await import('./notify.js');
  assert.equal(answerWhat('apt upgrade'), 'the command “apt upgrade” seems to be waiting for your answer');
  assert.match(answerWhat('npx ' + 'x'.repeat(200)), /…” seems to be waiting/);
  assert.equal(answerWhat('  '), 'a command seems to be waiting for your answer');
});
