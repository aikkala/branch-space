// "Discard this customisation" (start screen card and the customised copy's page): run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { discardQuestion } from '../web/src/suggestions.js';

// Everything Branch Space saves (the list of recent projects, the customisation's record and copy) goes in a
// folder of this test's own: set before the modules that read it are loaded.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-discard-')));
process.env.BRANCH_SPACE_HOME = path.join(home, 'state');
const { STATE_DIR, readRecent, rememberProject } = await import('./projects.js');
const { currentCustomisation, startCustomisation } = await import('./customise.js');
const { launcherRouter, unsentChanges } = await import('./launcher.js');
const { Suggestions } = await import('./contribute.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
async function commit(dir, file, text, message) {
  fs.writeFileSync(path.join(dir, file), text);
  await git(['add', '-A'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
}

// A fresh state folder with an installed copy of "Branch Space" (a tiny project) and a customisation of it.
async function setup() {
  fs.rmSync(STATE_DIR, { recursive: true, force: true });
  const appDir = path.join(STATE_DIR, 'app');
  fs.mkdirSync(appDir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: appDir });
  await commit(appDir, 'app.js', 'one', 'first');
  const { customisation } = await startCustomisation(appDir, { stateDir: STATE_DIR });
  rememberProject(path.join(home, 'another-project'));
  rememberProject(customisation.path);
  // Offline: following a suggestion never reaches GitHub here.
  const suggestions = new Suggestions({ stateDir: STATE_DIR, run: async () => ({ code: 1, stdout: '', stderr: 'offline' }), checkEveryMs: 1e12 });
  return { appDir, custom: customisation, suggestions };
}

async function serve(t, opts) {
  const app = express();
  app.use(express.json());
  app.use('/api/launcher', launcherRouter({ openFolder: async (p) => ({ id: 'x', name: path.basename(p) }), ...opts }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/launcher`;
  return async (url, body) => {
    const res = await fetch(base + url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
}

test('a customisation that was never suggested can be discarded: Claude stops, the copy closes, its folder and list entry go', async (t) => {
  const { appDir, custom, suggestions } = await setup();
  await commit(custom.path, 'clock.js', 'tick', 'Show a clock');
  const closed = [];
  const call = await serve(t, {
    customise: { appDir, stateDir: STATE_DIR },
    suggestions,
    closeFolder: async (p, opts) => closed.push([p, opts]),
  });

  // The start screen's card offers it, and the question knows about the change never suggested.
  const card = (await call('/customise')).body.customisation;
  assert.equal(card.inProgress, true);
  assert.equal(card.running, false);
  const facts = (await call('/customise/discard')).body;
  assert.deepEqual(facts, { exists: true, unsent: 1, waiting: false, suggested: false, running: false });

  assert.ok(readRecent().some((r) => r.path === custom.path));
  const done = await call('/customise/discard', {});
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.customisation.inProgress, false);
  assert.equal(done.body.keptAt, null);
  assert.deepEqual(closed, [[custom.path, { stopWork: true }]]);
  assert.equal(fs.existsSync(custom.path), false, 'the copy is deleted');
  assert.equal(currentCustomisation({ stateDir: STATE_DIR }), null);
  assert.deepEqual(readRecent().map((r) => r.path), [path.join(home, 'another-project')], 'the copy left the list of projects');
  assert.ok(fs.existsSync(appDir), 'the installed copy is untouched');

  // Nothing left to discard.
  assert.deepEqual((await call('/customise/discard')).body, { exists: false });
  assert.match((await call('/customise/discard', {})).body.error, /no customised copy/);
});

test('discarding is refused while Branch Space runs the customised version (or tries a branch of it)', async (t) => {
  const { appDir, custom, suggestions } = await setup();
  const closed = [];
  const call = await serve(t, {
    customise: { appDir, stateDir: STATE_DIR },
    suggestions,
    closeFolder: async (p) => closed.push(p),
    runsCustomised: () => true,
  });
  assert.equal((await call('/customise')).body.customisation.running, true);
  assert.equal((await call('/customise/discard')).body.running, true);
  const refused = await call('/customise/discard', {});
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /Go back to the official version first/);
  // The same check guards the turned-down suggestion's "Discard it".
  assert.match((await call('/suggestion/finish', { action: 'discard' })).body.error, /official version first/);
  assert.deepEqual(closed, []);
  assert.ok(fs.existsSync(custom.path));
  assert.ok(currentCustomisation({ stateDir: STATE_DIR }));
  assert.ok(readRecent().some((r) => r.path === custom.path));
});

test('a waiting suggestion is mentioned in the question, and no longer followed once the copy is discarded', async (t) => {
  const { appDir, custom, suggestions } = await setup();
  await commit(custom.path, 'clock.js', 'tick', 'Show a clock');
  const sent = (await git(['rev-parse', 'HEAD'], { cwd: custom.path })).stdout.trim();
  await commit(custom.path, 'more.js', 'x', 'Something after it was sent');
  fs.writeFileSync(path.join(STATE_DIR, 'suggestions.json'), JSON.stringify([
    { github: 'aikkala/branch-space', number: 7, url: 'https://github.com/aikkala/branch-space/pull/7', title: 'Show a clock', branch: null,
      sentSha: sent, customisationPath: custom.path, state: 'waiting', sentAt: Date.now(), checkedAt: Date.now() },
  ]));
  const call = await serve(t, { customise: { appDir, stateDir: STATE_DIR }, suggestions });
  const facts = (await call('/customise/discard')).body;
  assert.deepEqual(facts, { exists: true, unsent: 1, waiting: true, suggested: true, running: false });

  const done = await call('/customise/discard', {});
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(suggestions.current(), null);
  assert.equal(fs.existsSync(custom.path), false);
});

test('a copy outside Branch Space\'s own folder is never deleted (and stays on the list)', async (t) => {
  const { appDir, suggestions } = await setup();
  const outside = path.join(home, 'elsewhere');
  fs.rmSync(outside, { recursive: true, force: true });
  await git(['clone', '-q', appDir, outside]);
  fs.writeFileSync(path.join(STATE_DIR, 'customisation.json'), JSON.stringify({ path: outside, startedAt: Date.now(), branch: 'main' }));
  rememberProject(outside);
  const call = await serve(t, { customise: { appDir, stateDir: STATE_DIR }, suggestions });
  const done = await call('/customise/discard', {});
  assert.equal(done.body.keptAt, outside);
  assert.ok(fs.existsSync(outside));
  assert.ok(readRecent().some((r) => r.path === outside));
  assert.equal(currentCustomisation({ stateDir: STATE_DIR }), null);
});

test('changes count as unsent unless they are in the official version, the starting version or something sent', async () => {
  const { custom } = await setup();
  assert.equal(await unsentChanges(custom.path, [custom.fromVersion]), 0);
  await commit(custom.path, 'a.js', 'a', 'a');
  await git(['checkout', '-q', '-b', 'feature/b'], { cwd: custom.path });
  await commit(custom.path, 'b.js', 'b', 'b');
  assert.equal(await unsentChanges(custom.path, [custom.fromVersion]), 2);
  const tip = (await git(['rev-parse', 'HEAD'], { cwd: custom.path })).stdout.trim();
  assert.equal(await unsentChanges(custom.path, [custom.fromVersion, tip, 'f'.repeat(40)]), 0);
});

test('the question says what would be lost, in plain words', () => {
  const base = 'Throw away your customised copy of Branch Space? Its changes will be deleted from this computer.';
  assert.equal(discardQuestion({ unsent: 0 }), base);
  assert.equal(discardQuestion({ unsent: 1 }), `${base} It has 1 commit that was never suggested to the official Branch Space.`);
  assert.equal(discardQuestion({ unsent: 3, waiting: true, suggested: true }),
    `${base} It has 3 commits that were never suggested to the official Branch Space. Your suggestion is still waiting for review. Your suggestion stays on GitHub.`);
  assert.equal(discardQuestion({ suggested: true }), `${base} Your suggestion stays on GitHub.`);
});
