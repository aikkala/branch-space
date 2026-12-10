// Run with: npm test
// The order of the Console's tabs, which the person can change: kept by the server across restarts (also when the saved
// order names tabs no longer there, or misses some), told to every open page, and only about how the row looks (the tab
// on show, the jobs and the queue stay as they are); and how the page works out where a dragged tab lands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { ChatJobs } from './chatJobs.js';
import { ConsoleTabs, tidyOrder } from './consoleTabs.js';
import { queueOrder } from './runQueue.js';
import { EDGE_SPEED, dropBefore, edgeSpeed, movedOrder, openTabs, shownTab, steppedOrder } from '../web/src/consoleTabs.js';

const posix = process.platform !== 'win32';
const read = (name) => fs.readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const tab = (n, over = {}) => ({ id: `t${n}`, n, runs: [], closed: false, ...over });
const five = [tab(1), tab(2), tab(3, { closed: true }), tab(4), tab(5)];
async function until(check, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 30));
  }
}

test('a saved order loses tabs that are gone or closed and gets the missing ones at the end; server and page agree', () => {
  const cases = [
    [['t4', 't1', 't5', 't2'], ['t4', 't1', 't5', 't2'], 'a whole order is kept'],
    [['gone', 't5', 't3', 't1', 'gone2', 't2', 't4'], ['t5', 't1', 't2', 't4'], 'tabs no longer there, or closed, are skipped'],
    [['t5', 't2'], ['t5', 't2', 't1', 't4'], 'tabs it misses follow, in the order they were opened'],
    [[], ['t1', 't2', 't4', 't5'], 'no order yet: as they were opened'],
    [undefined, ['t1', 't2', 't4', 't5'], 'saved before tabs could be moved'],
  ];
  for (const [saved, want, why] of cases) {
    assert.deepEqual(tidyOrder(saved, five), want, why);
    assert.deepEqual(openTabs(five, saved).map((t) => t.id), want, `${why} (page)`);
  }
  assert.deepEqual(tidyOrder(['t5', 't5', 't1', 't5'], five), ['t5', 't1', 't2', 't4'], 'a tab listed twice counts once');
  assert.deepEqual(tidyOrder({ not: 'a list' }, five), ['t1', 't2', 't4', 't5'], 'a broken file does no harm');
});

test('moving a tab: before another, to the end, one step at a time', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(movedOrder(ids, 'd', 'b'), ['a', 'd', 'b', 'c']);
  assert.deepEqual(movedOrder(ids, 'a', 'd'), ['b', 'c', 'a', 'd']);
  assert.deepEqual(movedOrder(ids, 'a', null), ['b', 'c', 'd', 'a']);
  for (const [id, before] of [['b', 'b'], ['b', 'c'], ['d', null], ['x', 'a'], ['a', 'x']]) assert.equal(movedOrder(ids, id, before), ids, `${id} before ${before}: nothing moves`);
  assert.deepEqual(steppedOrder(ids, 'b', -1), ['b', 'a', 'c', 'd']);
  assert.deepEqual(steppedOrder(ids, 'b', 1), ['a', 'c', 'b', 'd']);
  assert.deepEqual(steppedOrder(ids, 'c', 1), ['a', 'b', 'd', 'c']);
  assert.equal(steppedOrder(ids, 'a', -1), ids);
  assert.equal(steppedOrder(ids, 'd', 1), ids);
  assert.equal(steppedOrder(ids, 'x', 1), ids);
});

test('where a dragged tab lands, and how the row slides at its ends', () => {
  const boxes = [{ id: 'a', left: 0, right: 100 }, { id: 'b', left: 104, right: 204 }, { id: 'c', left: 208, right: 308 }];
  assert.equal(dropBefore(boxes, -20), 'a');
  assert.equal(dropBefore(boxes, 49), 'a');
  assert.equal(dropBefore(boxes, 51), 'b');
  assert.equal(dropBefore(boxes, 200), 'c');
  assert.equal(dropBefore(boxes, 900), null, 'past the last one: the end');
  assert.equal(edgeSpeed(200, 0, 400), 0, 'in the middle it stays');
  assert.ok(edgeSpeed(10, 0, 400) < 0);
  assert.ok(edgeSpeed(390, 0, 400) > 0);
  assert.ok(edgeSpeed(399, 0, 400) > edgeSpeed(380, 0, 400), 'faster nearer the end');
  assert.equal(edgeSpeed(5000, 0, 400), EDGE_SPEED);
  assert.equal(edgeSpeed(-5000, 0, 400), -EDGE_SPEED);
  assert.equal(edgeSpeed(5, 0, 0), 0);
});

test('the tab on show stays the same when tabs are moved, also when none was picked', () => {
  // (Nothing picked: the newest open one, wherever it was moved; shownTab doesn't follow the order.)
  assert.equal(shownTab(five, null).id, 't5');
  assert.equal(shownTab(five, 't2').id, 't2');
  assert.match(read('Console.jsx'), /const shown = shownTab\(tabs, look\);/);
});

test('the order is kept across a restart; new and reopened tabs go at the end', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-order-'));
  const file = path.join(dir, 'console-tabs.json');
  try {
    const jobs = new ChatJobs(dir, { pty: false });
    const tabs = new ConsoleTabs(dir, jobs);
    const add = async (to = tabs, j = jobs) => {
      const job = j.start({ command: 'echo hi', folder: dir, branch: 'main', source: 'person' });
      await until(() => j.get(job.id).status !== 'running');
      return to.open({ jobId: job.id }).id;
    };
    const [a, b, c] = [await add(), await add(), await add()];
    assert.deepEqual(tabs.order, [a, b, c]);
    const told = [];
    tabs.on('order', (o) => told.push(o));
    assert.deepEqual(tabs.move(c, a), [c, a, b]);
    tabs.move(c, a);
    tabs.move(c, c);
    assert.deepEqual(told, [[c, a, b]], 'told once: moving it to where it is changes nothing');
    assert.deepEqual(tabs.list().map((t) => t.n), [1, 2, 3], 'the numbers stay');
    const d = await add();
    assert.deepEqual(tabs.order, [c, a, b, d], 'a new one at the end');
    tabs.close(c);
    assert.deepEqual(tabs.order, [a, b, d]);
    assert.throws(() => tabs.move(c, a), /closed/);
    assert.throws(() => tabs.move(a, c), /closed/);
    assert.throws(() => tabs.move('nope'), /isn't there/);
    tabs.reopen(c);
    assert.deepEqual(tabs.order, [a, b, d, c], 'opened again: at the end, not its old place');
    tabs.move(d, a);
    // A closed tab that gets a new run opens again, at the end too.
    tabs.close(a);
    const again = jobs.start({ command: 'echo again', folder: dir, branch: 'main', source: 'person', tab: a });
    tabs.addRun(a, again.id);
    await until(() => jobs.get(again.id).status !== 'running');
    assert.deepEqual(tabs.order, [d, b, c, a]);

    const restart = () => new ConsoleTabs(dir, new ChatJobs(dir, { pty: false }));
    await until(() => [a, b, c, d].every((id) => restart().get(id)));
    assert.deepEqual(restart().order, [d, b, c, a]);
    // A saved order naming a tab that is gone and missing two.
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...saved, order: ['t-gone', c, b] }));
    assert.deepEqual(restart().order, [c, b, a, d]);
    // Saved by a version that knew no order.
    fs.writeFileSync(file, JSON.stringify({ ...saved, order: undefined }));
    assert.deepEqual(restart().order, [a, b, c, d]);
    jobs.endAll();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('through the app: moving a tab is told to every open page and leaves running and queued jobs alone', { skip: !posix && 'needs a POSIX shell', timeout: 60000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-order-')));
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first'], { cwd: repoDir });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = (u) => `http://127.0.0.1:${server.address().port}/api${u}`;
    const post = async (u, body = {}) => {
      const res = await fetch(url(u), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    const state = async () => (await fetch(url('/state'))).json();
    // Two open pages.
    const pages = [[], []];
    for (const got of pages) project.addClient({ readyState: 1, send: (m) => got.push(JSON.parse(m)), on() {}, close() {} });

    const made = [];
    for (const [command, queue] of [['sleep 30', true], ['echo q1', true], ['echo q2', true], ['sleep 31', false]]) {
      const { status, data } = await post('/console/jobs', { command, branch: 'main', queue });
      assert.equal(status, 200, data.error);
      made.push(data.tab.id);
    }
    const jobs = project.chats.jobs;
    const how = () => jobs.list().map((j) => [j.command, j.status]).sort();
    await until(() => jobs.list().filter((j) => j.status === 'running').length === 2);
    const before = how();
    const line = queueOrder(jobs.list()).map((j) => j.command);
    assert.deepEqual(line, ['echo q1', 'echo q2']);
    assert.deepEqual((await state()).consoleOrder, made);

    const [one, q1, q2, two] = made;
    const want = [q2, one, q1, two];
    const { status, data } = await post(`/console/tabs/${q2}/move`, { before: one });
    assert.equal(status, 200, data.error);
    assert.deepEqual(data.order, want);
    for (const got of pages) assert.deepEqual(got.filter((m) => m.type === 'consoleOrder').map((m) => m.order), [want]);
    assert.deepEqual((await state()).consoleOrder, want);
    assert.deepEqual(how(), before, 'every job goes on as it was');
    assert.deepEqual(queueOrder(jobs.list()).map((j) => j.command), line, 'and the queue runs in the same order');
    // Without `before`: to the end. A tab that isn't there is refused in plain words.
    assert.deepEqual((await post(`/console/tabs/${one}/move`)).data.order, [q2, q1, two, one]);
    assert.equal((await post(`/console/tabs/${one}/move`, { before: 'gone' })).status, 400);
    assert.deepEqual((await state()).consoleOrder, [q2, q1, two, one]);
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    await new Promise((r) => (server ? server.close(r) : r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page offers dragging, a keyboard shortcut and a press and hold; "+ New job" and "Closed" stay after the tabs', () => {
  const row = read('ConsoleTabRow.jsx');
  assert.match(row, /Ctrl\+Shift\+Left or Right/, 'the tooltip names the shortcut');
  assert.match(row, /Move left/);
  assert.match(row, /Move right/);
  assert.match(row, /pointerType === 'touch'/, 'a finger slides the row instead of dragging');
  assert.match(read('TouchTips.jsx'), /\[data-hold-menu\]/);
  assert.doesNotMatch(row, /New job|Closed \(/);
  const panel = read('Console.jsx');
  assert.ok(panel.indexOf('<ConsoleTabRow') < panel.indexOf('+ New job</button>'));
  assert.match(read('styles.css'), /background: var\(--c-console-drop\)/);
});
