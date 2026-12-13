// Run with: npm test
// Moving between open projects by pushing past the top or bottom of the picture (web/src/projectPeek.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import {
  PEEK, arrivalView, arrivingFrom, edgeUnderPointer, peekProgress, peekSketch, peekWords, projectNeighbours,
  pushPastEdge, rememberArrival, takeArrival, wheelPixels,
} from '../web/src/projectPeek.js';

const A = { id: 'a', name: 'alpha' };
const B = { id: 'b', name: 'beta' };
const C = { id: 'c', name: 'gamma' };

test('the projects above and below follow the open projects list, without wrapping round', () => {
  assert.deepEqual(projectNeighbours([A, B, C], 'b'), { above: A, below: C });
  assert.deepEqual(projectNeighbours([A, B, C], 'a'), { above: null, below: B });
  assert.deepEqual(projectNeighbours([A, B, C], 'c'), { above: B, below: null });
  // Only one project open, or not in the list (yet): nothing either way.
  assert.deepEqual(projectNeighbours([A], 'a'), { above: null, below: null });
  assert.deepEqual(projectNeighbours([A, B], 'zzz'), { above: null, below: null });
  assert.deepEqual(projectNeighbours(undefined, 'a'), { above: null, below: null });
});

// A picture 200 units tall shown at zoom 1 on a screen 1000 pixels tall, its top at 300 when the pan started.
const H = 1000;
const base = { k: 1, minY: 0, maxY: 200, height: H, start: { top: 300, bottom: 500 }, threshold: 200 };
const both = { above: A, below: C };

test('panning that stays on the picture is left exactly as it was', () => {
  // Between the free points (top no lower than 400, bottom no higher than 468): untouched.
  for (const y of [300, 350, 400, 280, 268]) {
    const r = pushPastEdge({ ...base, y, neighbours: both });
    assert.equal(r.y, y);
    assert.equal(r.side, null);
    assert.equal(r.progress, 0);
  }
  // With nothing above or below (one project open), anywhere at all.
  for (const y of [900, 0, -900]) assert.equal(pushPastEdge({ ...base, y, neighbours: { above: null, below: null } }).y, y);
});

test('pushing the top down past the free point resists and fills towards the project above', () => {
  const freeTop = H * PEEK.free; // 400: above the start (300) plus the slack
  const r = pushPastEdge({ ...base, y: freeTop + 100, neighbours: both });
  assert.equal(r.side, 'above');
  assert.equal(r.over, 100);
  assert.equal(r.progress, 0.5);
  assert.equal(r.rest, freeTop);
  // The picture follows only part of the push.
  assert.equal(r.y, freeTop + 100 * PEEK.give);
  assert.ok(r.y < freeTop + 100);
  // Far enough: full.
  assert.equal(pushPastEdge({ ...base, y: freeTop + 250, neighbours: both }).progress, 1);
});

test('pushing the bottom up past the free point fills towards the project below', () => {
  const freeBottom = H * (1 - PEEK.free); // 600, but the start (500) minus the slack is higher: 468
  const limit = Math.min(freeBottom, base.start.bottom - PEEK.slack);
  const y = limit - 200 - 150; // bottom at limit - 150
  const r = pushPastEdge({ ...base, y, neighbours: both });
  assert.equal(r.side, 'below');
  assert.equal(r.over, 150);
  assert.equal(r.progress, 0.75);
  assert.equal(r.rest, y + 150);
  assert.ok(r.y > y, 'the picture is held back');
});

test('with no project on that side, pushing past the edge is plain panning', () => {
  const y = 900;
  assert.deepEqual(pushPastEdge({ ...base, y, neighbours: { above: null, below: C } }), { y, side: null, over: 0, progress: 0, rest: y });
  assert.equal(pushPastEdge({ ...base, y: -900, neighbours: { above: A, below: null } }).side, null);
});

test('a small picture already low on the screen gets a little slack before the push starts', () => {
  const start = { top: 700, bottom: 800 };
  const quiet = pushPastEdge({ ...base, maxY: 100, start, y: 700 + PEEK.slack - 1, neighbours: both });
  assert.equal(quiet.side, null);
  const pushed = pushPastEdge({ ...base, maxY: 100, start, y: 700 + PEEK.slack + 40, neighbours: both });
  assert.equal(pushed.side, 'above');
  assert.equal(pushed.over, 40);
});

test('a firmer push is needed on a touch screen', () => {
  assert.ok(PEEK.push.touch > PEEK.push.mouse);
  assert.equal(peekProgress(150, PEEK.push.mouse) > peekProgress(150, PEEK.push.touch), true);
  assert.equal(peekProgress(-5, 100), 0);
  assert.equal(peekProgress(500, 100), 1);
  assert.equal(peekProgress(10, 0), 0);
});

test('the wheel only pushes near an edge with open space and a project behind it', () => {
  const args = { top: 200, bottom: 700, height: 1000, topInset: 60, neighbours: both };
  assert.equal(edgeUnderPointer({ ...args, py: 80 }), 'above');
  assert.equal(edgeUnderPointer({ ...args, py: 40 }), null, 'under the top bar');
  assert.equal(edgeUnderPointer({ ...args, py: 500 }), null, 'the middle zooms as before');
  assert.equal(edgeUnderPointer({ ...args, py: 980 }), 'below');
  // The picture's own top is off screen: nothing to push past.
  assert.equal(edgeUnderPointer({ ...args, top: -300, py: 80 }), null);
  assert.equal(edgeUnderPointer({ ...args, bottom: 1300, py: 980 }), null);
  assert.equal(edgeUnderPointer({ ...args, neighbours: { above: null, below: null }, py: 80 }), null);
});

test('wheel distances come out in pixels', () => {
  assert.equal(wheelPixels({ deltaY: -120, deltaMode: 0 }), -120);
  assert.equal(wheelPixels({ deltaY: 3, deltaMode: 1 }), 48);
  assert.equal(wheelPixels({ deltaY: 1, deltaMode: 2 }, 900), 900);
  assert.equal(wheelPixels({}), 0);
});

test('arriving opens at the edge facing where the person came from, when the picture does not fit', () => {
  const view = { x: 10, y: -400, k: 1 }; // a picture 0..2000 tall on a 1000 pixel screen, showing its middle
  const graph = { minY: 0, maxY: 2000 };
  const fromAbove = arrivalView(view, graph, 1000, 'above', { top: 96, bottom: 72 });
  assert.equal(fromAbove.y + graph.minY, 96, 'its top just under the top bar');
  assert.equal(fromAbove.x, 10);
  const fromBelow = arrivalView(view, graph, 1000, 'below', { top: 96, bottom: 72 });
  assert.equal(fromBelow.y + graph.maxY, 1000 - 72, 'its bottom in sight');
  // A picture that fits stays as fitted.
  const fits = { x: 0, y: 300, k: 1 };
  assert.equal(arrivalView(fits, { minY: 0, maxY: 200 }, 1000, 'above'), fits);
  assert.equal(arrivalView(fits, { minY: 0, maxY: 200 }, 1000, 'below'), fits);
  assert.equal(arrivalView(view, graph, 1000, null), view);
});

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test('the note of where the person came from is used once, for the right project, while fresh', () => {
  const s = memoryStorage();
  rememberArrival(s, 'b', 'above', 1000);
  assert.equal(takeArrival(s, 'b', 2000), 'above');
  assert.equal(takeArrival(s, 'b', 2000), null, 'used up');
  rememberArrival(s, 'b', 'below', 1000);
  assert.equal(takeArrival(s, 'c', 2000), null, 'another project');
  rememberArrival(s, 'b', 'below', 1000);
  assert.equal(takeArrival(s, 'b', 1000 + 60_000), null, 'too old');
  rememberArrival(s, 'b', 'sideways', 1000);
  assert.equal(takeArrival(s, 'b', 1500), null);
  assert.equal(takeArrival(null, 'b'), null);
  assert.equal(arrivingFrom('above'), 'below');
  assert.equal(arrivingFrom('below'), 'above');
});

test('the sketch of the main line has a dot per recent step and a few branches', () => {
  const s = peekSketch({ steps: 5, branches: 2 }, 240, 36);
  assert.equal(s.dots.length, 5);
  assert.equal(s.stubs.length, 2);
  assert.ok(s.dots.every((d) => d.x >= 0 && d.x <= 240 && d.y === s.dots[0].y));
  assert.deepEqual(peekSketch({ steps: 99, branches: 99 }).dots.length, 12);
  assert.equal(peekSketch({ steps: 99, branches: 99 }).stubs.length, 4);
  const loading = peekSketch(null);
  assert.equal(loading.dots.length, 0);
  assert.equal(loading.stubs.length, 0);
  assert.match(loading.line, /^M0,/);
});

test('the strip speaks plainly', () => {
  assert.equal(peekWords({ name: 'beta', mode: 'push', progress: 0.4 }), 'Keep going to open beta');
  assert.equal(peekWords({ name: 'beta', mode: 'rest', progress: 0 }), 'Click or keep going to open beta');
  assert.equal(peekWords({ name: 'beta', mode: 'rest', progress: 0, touch: true }), 'Tap or keep pulling to open beta');
  assert.equal(peekWords({ name: 'beta', mode: 'go', progress: 1 }), 'Opening beta…');
});

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

test("a project's peek summary is its main line, its newest steps and its other branches", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-peek-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    for (let i = 0; i < 3; i++) {
      fs.writeFileSync(path.join(dir, 'a.txt'), String(i));
      await git(['add', 'a.txt'], { cwd: dir });
      await git([...ID, 'commit', '-q', '-m', `step ${i}`], { cwd: dir });
    }
    await git(['branch', 'feature'], { cwd: dir });
    await git(['branch', 'other'], { cwd: dir });
    const repo = new Repo(dir);
    assert.deepEqual(await repo.peek(), { mainLine: 'main', steps: 3, branches: 2 });
    assert.equal((await repo.peek(2)).steps, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a project with nothing in it yet still has a summary', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-peek-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    assert.deepEqual(await new Repo(dir).peek(), { mainLine: 'main', steps: 0, branches: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
