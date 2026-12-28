import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseReadmeArgs, frameStep, README_BRANCH } from '../scripts/readme-shot.mjs';
import { seedProject, withoutFailures, FAILED_SAMPLE_BRANCHES, STOPPED_BRANCH, WORKING_BRANCH } from '../scripts/phone-tour.mjs';

test('the README picture defaults to the dark theme at 1280x800, twice as sharp, over docs/images/branch-space.png', () => {
  const o = parseReadmeArgs([]);
  assert.equal(o.theme, 'space');
  assert.equal(o.width, 1280);
  assert.equal(o.height, 800);
  assert.equal(o.scale, 2);
  assert.equal(path.relative(path.resolve(import.meta.dirname, '..'), o.out), path.join('docs', 'images', 'branch-space.png'));
  assert.equal(README_BRANCH, 'feature/farewell');
});

test('reads its options and turns down mistakes', () => {
  const o = parseReadmeArgs(['--out', '/tmp/x.png', '--theme=jungle', '--scale', '1.5', '--width', '1400']);
  assert.equal(o.out, '/tmp/x.png');
  assert.equal(o.theme, 'jungle');
  assert.equal(o.scale, 1.5);
  assert.equal(o.width, 1400);
  assert.throws(() => parseReadmeArgs(['--theme', 'neon']), /no theme "neon"/);
  assert.throws(() => parseReadmeArgs(['--width', '12.5']), /not a usable width/);
  assert.throws(() => parseReadmeArgs(['--scale', '9']), /not a usable scale/);
  assert.throws(() => parseReadmeArgs(['--port', '9222']), /Unknown option --port/);
  assert.throws(() => parseReadmeArgs(['--out']), /needs a value/);
  assert.throws(() => parseReadmeArgs(['out.png']), /Unexpected/);
});

// Zooming by f about p moves a point c to p + (c - p) * f, as the page's wheel zoom does (onWheel in web/src/App.jsx).
const zoom = (box, { f, p }) => {
  const at = (x, y) => ({ x: p.x + (x - p.x) * f, y: p.y + (y - p.y) * f });
  const a = at(box.left, box.top);
  const b = at(box.right, box.bottom);
  return { left: a.x, top: a.y, right: b.x, bottom: b.y };
};

test('one zoom about the chosen point makes a small, off-centre picture fill the room and sit in its middle', () => {
  const room = { left: 16, top: 80, right: 880, bottom: 640 };
  const box = { left: 300, top: 300, right: 600, bottom: 400 }; // 3:1, so its width decides
  const step = frameStep(box, room);
  assert.equal(step.done, false);
  const after = zoom(box, step);
  assert.ok(Math.abs(after.left - room.left) < 1e-6 && Math.abs(after.right - room.right) < 1e-6, 'fills the room from side to side');
  assert.ok(after.top > room.top && after.bottom < room.bottom, 'stays inside it top to bottom');
  assert.ok(Math.abs((after.top + after.bottom) / 2 - (room.top + room.bottom) / 2) < 1e-6, 'in the middle top to bottom');
  assert.deepEqual(frameStep(after, room), { f: 1, p: null, done: true });
});

test('a picture too big for the room is zoomed out into it; the page\'s zoom limits are kept', () => {
  const room = { left: 0, top: 0, right: 800, bottom: 600 };
  const box = { left: -500, top: -100, right: 1500, bottom: 500 };
  const after = zoom(box, frameStep(box, room));
  assert.ok(Math.abs(after.right - after.left - 800) < 1e-6);
  // At zoom 0.2, the page goes no further out than 0.15 (ZOOM in web/src/touch.js).
  assert.ok(Math.abs(frameStep(box, room, { k: 0.2 }).f - 0.75) < 1e-9);
  assert.equal(frameStep({ left: 0, top: 0, right: 10, bottom: 10 }, room, { k: 2 }).f, 1.5);
});

test('a picture of the right size but in the wrong place asks to be moved some other way', () => {
  const room = { left: 0, top: 0, right: 800, bottom: 600 };
  assert.deepEqual(frameStep({ left: 100, top: 0, right: 900, bottom: 300 }, room), { f: null, p: null, done: false });
});

// The README's picture uses the tour's test copy with `noFailures` (startTestCopy): the branches the tour shows out of
// usage or stopped are plain finished ones there; the tour's own sample keeps those states, as its screens check them.

function seeded(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-seed-'));
  try {
    seedProject(dir, opts);
    const jobs = JSON.parse(fs.readFileSync(path.join(dir, 'jobs.json'), 'utf8'));
    const { tasks } = JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8'));
    return { job: (b) => jobs.find((j) => j.branch === b), task: (b) => tasks.find((t) => t.branch === b || t.resumeFrom === b), jobs, tasks };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the tour sample keeps its out-of-usage and stopped branches', () => {
  assert.deepEqual(FAILED_SAMPLE_BRANCHES, ['feature/excited', STOPPED_BRANCH]);
  const s = seeded();
  assert.equal(s.job('feature/excited').status, 'limit');
  assert.ok(s.job('feature/excited').usageLimit);
  assert.equal(s.job(STOPPED_BRANCH).status, 'stopped');
  assert.equal(s.task('feature/excited').status, 'waiting');
  assert.equal(s.task('feature/excited').resumeFrom, 'feature/excited');
  assert.equal(s.task(STOPPED_BRANCH).status, 'failed');
  assert.equal(s.job(WORKING_BRANCH).status, 'running');
});

test('with noFailures those two are finished, and the rest of the sample is the same', () => {
  const tour = seeded();
  const readme = seeded({ noFailures: true });
  for (const b of FAILED_SAMPLE_BRANCHES) {
    const job = readme.job(b);
    assert.equal(job.status, 'done', b);
    assert.equal(job.activity, 'Finished');
    assert.ok(job.summary, `${b} has a summary`);
    assert.equal(job.usageLimit, undefined);
    assert.equal(job.plan.done, job.plan.total);
    assert.ok(job.plan.steps.every((st) => st.done));
    const task = readme.task(b);
    assert.equal(task.status, 'done', b);
    assert.equal(task.branch, b);
    assert.equal(task.resumeFrom, undefined);
    assert.equal(task.note, null);
  }
  // Claude is still working on WORKING_BRANCH, feature/farewell is finished, and the other tasks are untouched.
  const others = (list, key) => list.filter((x) => !FAILED_SAMPLE_BRANCHES.includes(x.branch ?? x.resumeFrom)).map((x) => ({ ...x, [key]: undefined }));
  assert.equal(readme.job(WORKING_BRANCH).status, 'running');
  assert.equal(readme.job('feature/farewell').status, 'done');
  assert.deepEqual(others(readme.tasks, 'createdAt').map((t) => [t.id, t.status]), others(tour.tasks, 'createdAt').map((t) => [t.id, t.status]));
  assert.equal(readme.jobs.length, tour.jobs.length);
});

test('withoutFailures leaves other branches and its input alone', () => {
  const jobs = [{ branch: 'feature/a', status: 'limit' }, { branch: STOPPED_BRANCH, status: 'stopped', plan: { steps: [{ text: 'x', done: false }], done: 0, total: 1 } }];
  const tasks = [{ id: '1', branch: null, resumeFrom: 'feature/excited', status: 'waiting', note: 'n' }];
  const out = withoutFailures({ jobs, tasks });
  assert.equal(out.jobs[0], jobs[0]);
  assert.equal(out.jobs[1].status, 'done');
  assert.deepEqual(out.jobs[1].plan, { steps: [{ text: 'x', done: true }], done: 1, total: 1 });
  assert.equal(jobs[1].status, 'stopped');
  assert.equal(out.tasks[0].branch, 'feature/excited');
  assert.equal(tasks[0].status, 'waiting');
});
