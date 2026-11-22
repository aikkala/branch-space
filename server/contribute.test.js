// "Suggest this to Branch Space": run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { runCommand } from './prs.js';
import {
  Suggestions,
  ghProblem,
  plainGithubError,
  suggestionState,
  headBranchName,
  forkFromOutput,
  suggestionPrompt,
  NO_GH_TEXT,
  SIGNED_OUT_TEXT,
} from './contribute.js';
import { currentCustomisation, startCustomisation } from './customise.js';
import { launcherRouter } from './launcher.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const out = async (cwd, args) => (await git(args, { cwd })).stdout.trim();

async function commit(dir, file, text, message) {
  fs.writeFileSync(path.join(dir, file), text);
  await git(['add', file], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
  return out(dir, ['rev-parse', 'HEAD']);
}

/**
 * An "official" GitHub repository (a bare repo standing in for aikkala/branch-space), the person's fork of it (made
 * when `gh repo fork` runs), an installed copy and a customisation with one change on its main line.
 */
async function setup() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-contribute-')));
  const work = path.join(tmp, 'work');
  fs.mkdirSync(work);
  await git(['init', '-q', '-b', 'main'], { cwd: work });
  await commit(work, 'app.js', 'one', 'first');
  const hub = path.join(tmp, 'github');
  const officialBare = path.join(hub, 'aikkala', 'branch-space.git');
  fs.mkdirSync(path.dirname(officialBare), { recursive: true });
  await git(['clone', '-q', '--bare', work, officialBare]);

  const stateDir = path.join(tmp, 'state');
  const appDir = path.join(stateDir, 'app');
  await git(['clone', '-q', officialBare, appDir]);
  await git(['remote', 'set-url', 'origin', 'https://github.com/aikkala/branch-space.git'], { cwd: appDir });
  await git(['fetch', '-q', officialBare, '+refs/heads/*:refs/remotes/origin/*'], { cwd: appDir });
  const { customisation } = await startCustomisation(appDir, { stateDir });
  await commit(customisation.path, 'clock.js', 'tick', 'Show a clock in the top bar');

  // A pretend GitHub: `gh` answers from `calls`/`prState`; git talks to the bare repos under `hub`.
  const gh = { calls: [], login: 'someone', prState: 'OPEN', signedIn: true, installed: true, prs: 0 };
  const repoUrl = (name) => path.join(hub, `${name}.git`);
  const run = async (cmd, args, opts) => {
    if (cmd === 'git') return runCommand('git', args.filter((a, i) => !(args[i - 1] === '-c' || a === '-c')), opts);
    if (!gh.installed) return { code: 'ENOENT', stdout: '', stderr: '' };
    gh.calls.push(args);
    const [a, b] = args;
    if (!gh.signedIn) return { code: 1, stdout: '', stderr: 'You are not logged into any GitHub hosts. To log in, run: gh auth login' };
    if (a === 'auth') return { code: 0, stdout: '', stderr: 'Logged in to github.com' };
    if (a === 'api') return { code: 0, stdout: `${gh.login}\n`, stderr: '' };
    if (a === 'repo' && b === 'fork') {
      const fork = repoUrl(`${gh.login}/branch-space`);
      if (fs.existsSync(fork)) return { code: 0, stdout: '', stderr: `! ${gh.login}/branch-space already exists\n` };
      await git(['clone', '-q', '--bare', officialBare, fork]);
      return { code: 0, stdout: '', stderr: `✓ Created fork ${gh.login}/branch-space\n` };
    }
    if (a === 'pr' && b === 'create') {
      gh.prs++;
      return { code: 0, stdout: `https://github.com/aikkala/branch-space/pull/${41 + gh.prs}\n`, stderr: '' };
    }
    if (a === 'pr' && b === 'view') {
      return { code: 0, stdout: JSON.stringify({ state: gh.prState, url: `https://github.com/aikkala/branch-space/pull/${args[2]}`, title: 'x' }), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected gh ${args.join(' ')}` };
  };
  let t = 1_000_000;
  const suggestions = new Suggestions({
    stateDir,
    run,
    repoUrl,
    now: () => t,
    wait: async () => {},
    ask: async (prompt) => {
      assert.match(prompt, /Show a clock in the top bar/);
      return JSON.stringify({ title: 'Show a clock in the top bar', body: 'Adds a clock.' });
    },
  });
  return { tmp, hub, officialBare, stateDir, appDir, custom: customisation, gh, suggestions, tick: (ms) => (t += ms), repoUrl };
}

test('small helpers', () => {
  assert.equal(suggestionState('OPEN'), 'waiting');
  assert.equal(suggestionState('MERGED'), 'accepted');
  assert.equal(suggestionState('CLOSED'), 'turned-down');
  assert.equal(headBranchName('Show a clock in the top bar!'), 'suggestion/show-a-clock-in-the-top-bar');
  assert.equal(headBranchName('???', Date.UTC(2026, 10, 22)), 'suggestion/customisation-2026-11-22');
  assert.equal(forkFromOutput('✓ Created fork someone/branch-space'), 'someone/branch-space');
  assert.equal(forkFromOutput('! someone/branch-space-1 already exists'), 'someone/branch-space-1');
  assert.equal(forkFromOutput('https://github.com/someone/my.fork.git'), 'someone/my.fork');
  assert.equal(forkFromOutput('nothing useful'), null);
  assert.deepEqual(ghProblem({ code: 'ENOENT' }), { ok: false, problem: 'missing', help: NO_GH_TEXT });
  assert.equal(ghProblem({ code: 1 }).problem, 'signed-out');
  assert.deepEqual(ghProblem({ code: 0 }), { ok: true });
  assert.equal(plainGithubError('error: not logged in, run gh auth login'), SIGNED_OUT_TEXT);
  assert.match(plainGithubError('fatal: unable to access https://x: Could not resolve host'), /^Couldn't reach GitHub/);
  const prompt = suggestionPrompt({ github: 'aikkala/branch-space', base: 'main', commits: ['Add a clock'], diffstat: ' a | 1 +', diff: '+x' });
  assert.match(prompt, /aikkala\/branch-space/);
  assert.match(prompt, /- Add a clock/);
});

test('explains plainly when GitHub isn\'t installed or nobody is signed in, and sends nothing', async () => {
  const { tmp, gh, suggestions, custom } = await setup();
  try {
    gh.installed = false;
    let ready = await suggestions.prepare(custom);
    assert.deepEqual(ready.signedIn, { ok: false, problem: 'missing', help: NO_GH_TEXT });
    assert.equal(ready.changes.count, 1);
    await assert.rejects(suggestions.send(custom, { title: 'x', confirmed: true }), (err) => err.message === NO_GH_TEXT);

    gh.installed = true;
    gh.signedIn = false;
    ready = await suggestions.prepare(custom);
    assert.equal(ready.signedIn.problem, 'signed-out');
    assert.equal(ready.signedIn.help, SIGNED_OUT_TEXT);
    await assert.rejects(suggestions.send(custom, { title: 'x', confirmed: true }), (err) => err.message === SIGNED_OUT_TEXT);
    assert.equal(gh.calls.some((c) => c[0] === 'pr' || c[0] === 'repo'), false);
    assert.equal(suggestions.current(), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('never sends without confirmation', async () => {
  const { tmp, gh, suggestions, custom } = await setup();
  try {
    await assert.rejects(suggestions.send(custom, { title: 'x' }), /confirm/);
    await assert.rejects(suggestions.send(custom, { title: 'x', confirmed: 'yes' }), /confirm/);
    assert.equal(gh.calls.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('drafts the text, makes a fork, sends the changes and opens the suggestion, then follows it', async () => {
  const { tmp, gh, suggestions, custom, repoUrl, tick } = await setup();
  try {
    const ready = await suggestions.prepare(custom);
    assert.equal(ready.signedIn.ok, true);
    assert.equal(ready.github, 'aikkala/branch-space');
    assert.deepEqual(ready.changes, { count: 1, list: ['Show a clock in the top bar'], files: 1 });

    const draft = await suggestions.draft(custom);
    assert.equal(draft.title, 'Show a clock in the top bar');
    assert.match(draft.body, /Adds a clock\.\n\n_Made with Branch Space\._/);

    const changes = [];
    suggestions.on('change', (r) => changes.push(r?.state ?? null));
    const sent = await suggestions.send(custom, { title: 'Show a clock', body: 'Edited text', confirmed: true });
    assert.equal(sent.state, 'waiting');
    assert.equal(sent.number, 42);
    assert.equal(sent.url, 'https://github.com/aikkala/branch-space/pull/42');
    assert.equal(sent.fork, 'someone/branch-space');
    assert.equal(sent.head, 'suggestion/show-a-clock');
    assert.equal(sent.customisationPath, custom.path);
    // The fork has the customisation's main line on the suggestion's branch.
    const mainSha = await out(custom.path, ['rev-parse', 'main']);
    assert.equal(await out(repoUrl('someone/branch-space'), ['rev-parse', 'suggestion/show-a-clock']), mainSha);
    assert.equal(sent.sentSha, mainSha);
    const create = gh.calls.find((c) => c[0] === 'pr' && c[1] === 'create');
    assert.deepEqual(create.slice(2, 10), ['--repo', 'aikkala/branch-space', '--base', 'main', '--head', 'someone:suggestion/show-a-clock', '--title', 'Show a clock']);
    assert.equal(create[create.indexOf('--body') + 1], 'Edited text');
    assert.equal(suggestions.waiting(), true);

    // Changes made after sending can be added to the waiting suggestion (no second one is opened).
    await commit(custom.path, 'clock.js', 'tick tock', 'Make the clock tick');
    assert.equal((await suggestions.prepare(custom)).unsent, true);
    const again = await suggestions.send(custom, { confirmed: true });
    assert.equal(again.number, 42);
    assert.equal(gh.prs, 1);
    assert.equal(await out(repoUrl('someone/branch-space'), ['rev-parse', 'suggestion/show-a-clock']), await out(custom.path, ['rev-parse', 'main']));
    assert.equal((await suggestions.prepare(custom)).unsent, false);

    // Looked at again only now and then.
    const calls = gh.calls.length;
    suggestions.view();
    assert.equal(gh.calls.length, calls);
    tick(11 * 60_000);
    gh.prState = 'MERGED';
    suggestions.view();
    await suggestions.checking;
    assert.equal(suggestions.current().state, 'accepted');
    assert.equal(suggestions.waiting(), false);
    assert.deepEqual(changes, ['waiting', 'waiting', 'accepted']);

    gh.prState = 'CLOSED';
    assert.equal((await suggestions.check()).state, 'turned-down');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the official repository\'s owner sends from the official repository itself', async () => {
  const { tmp, gh, suggestions, custom, officialBare } = await setup();
  try {
    gh.login = 'aikkala';
    const sent = await suggestions.send(custom, { title: 'Show a clock', body: '', confirmed: true });
    assert.equal(sent.fork, 'aikkala/branch-space');
    assert.equal(gh.calls.some((c) => c[0] === 'repo'), false);
    assert.equal(await out(officialBare, ['rev-parse', 'suggestion/show-a-clock']), await out(custom.path, ['rev-parse', 'main']));
    const create = gh.calls.find((c) => c[0] === 'pr' && c[1] === 'create');
    assert.equal(create[create.indexOf('--head') + 1], 'suggestion/show-a-clock');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('says there is nothing to send before any change is made', async () => {
  const { tmp, suggestions, stateDir, appDir } = await setup();
  try {
    // A second, untouched copy.
    const other = path.join(stateDir, 'other');
    await git(['clone', '-q', appDir, other]);
    await git(['remote', 'set-url', 'origin', 'https://github.com/aikkala/branch-space.git'], { cwd: other });
    const custom = { path: other, branch: 'main' };
    assert.equal((await suggestions.prepare(custom)).changes.count, 0);
    await assert.rejects(suggestions.draft(custom), /no changes/);
    await assert.rejects(suggestions.send(custom, { title: 'x', confirmed: true }), /no changes/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/** The launcher's routes on a test server. */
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

test('routes: the customise button knows a suggestion is waiting; after the answer, keep, discard or start anew', async (t) => {
  const { tmp, gh, suggestions, custom, stateDir, appDir } = await setup();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const closed = [];
  let customised = false;
  const call = await serve(t, {
    customise: { appDir, stateDir },
    suggestions,
    closeFolder: async (p) => closed.push(p),
    runsCustomised: () => customised,
  });

  assert.equal((await call('/suggestion/send', { title: 'x' })).status, 400);
  assert.equal(gh.calls.length, 0);
  const sent = await call('/suggestion/send', { title: 'Show a clock', body: 'Text', confirmed: true });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.suggestion.state, 'waiting');

  let info = (await call('/customise')).body.customisation;
  assert.equal(info.inProgress, true);
  assert.equal(info.suggestion.state, 'waiting');

  // Can't finish before it's accepted.
  assert.match((await call('/suggestion/finish', { action: 'new' })).body.error, /not been accepted/);

  // Turned down, but kept: the customisation stays, the suggestion is no longer followed.
  gh.prState = 'CLOSED';
  assert.equal((await call('/suggestion/check', {})).body.suggestion.state, 'turned-down');
  info = (await call('/suggestion/finish', { action: 'keep' })).body.customisation;
  assert.equal(info.inProgress, true);
  assert.equal(info.suggestion, undefined);
  assert.ok(fs.existsSync(custom.path));

  // Discarding while the app runs it is refused.
  customised = true;
  assert.match((await call('/suggestion/finish', { action: 'discard' })).body.error, /official version first/);
  customised = false;
  const discarded = await call('/suggestion/finish', { action: 'discard' });
  assert.equal(discarded.status, 200);
  assert.equal(discarded.body.customisation.inProgress, false);
  assert.equal(fs.existsSync(custom.path), false);
  assert.deepEqual(closed, [custom.path]);
  assert.equal(currentCustomisation({ stateDir }), null);
});

test('routes: once accepted, a new customisation can start (the old copy is removed if everything was sent)', async (t) => {
  const { tmp, gh, suggestions, custom, stateDir, appDir } = await setup();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const call = await serve(t, { customise: { appDir, stateDir }, suggestions });
  await call('/suggestion/send', { title: 'Show a clock', body: 'Text', confirmed: true });
  gh.prState = 'MERGED';
  await call('/suggestion/check', {});
  const done = await call('/suggestion/finish', { action: 'new' });
  assert.equal(done.status, 200);
  assert.equal(done.body.keptAt, null);
  assert.equal(fs.existsSync(custom.path), false);
  assert.equal(suggestions.current(), null);
  const fresh = await call('/customise', {});
  assert.equal(fresh.body.created, true);
});

test('routes: starting a new customisation stops showing an answered suggestion, but not a waiting one', async (t) => {
  const { tmp, gh, suggestions, stateDir, appDir } = await setup();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const call = await serve(t, { customise: { appDir, stateDir }, suggestions });
  await call('/suggestion/send', { title: 'Show a clock', body: 'Text', confirmed: true });
  await call('/customise', { fresh: true });
  assert.equal(suggestions.current().state, 'waiting'); // still followed
  gh.prState = 'CLOSED';
  await call('/suggestion/check', {});
  await call('/customise', { fresh: true });
  assert.equal(suggestions.current(), null);
});

test('routes: an accepted customisation with unsent changes is kept on disk', async (t) => {
  const { tmp, gh, suggestions, custom, stateDir, appDir } = await setup();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const call = await serve(t, { customise: { appDir, stateDir }, suggestions });
  await call('/suggestion/send', { title: 'Show a clock', body: 'Text', confirmed: true });
  await commit(custom.path, 'more.js', 'x', 'Something else');
  gh.prState = 'MERGED';
  await call('/suggestion/check', {});
  const done = await call('/suggestion/finish', { action: 'new' });
  assert.equal(done.body.keptAt, custom.path);
  assert.ok(fs.existsSync(custom.path));
  assert.equal(currentCustomisation({ stateDir }), null);
});

test('routes: starting afresh sets the customisation in progress aside', async (t) => {
  const { tmp, stateDir, appDir, custom, suggestions } = await setup();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const closed = [];
  const call = await serve(t, { customise: { appDir, stateDir }, suggestions, closeFolder: async (p) => closed.push(p) });
  const same = await call('/customise', {});
  assert.equal(same.body.created, false);
  const fresh = await call('/customise', { fresh: true });
  assert.equal(fresh.body.created, true);
  assert.notEqual(fresh.body.path, custom.path);
  assert.ok(fs.existsSync(custom.path)); // set aside, not deleted
  assert.deepEqual(closed, [custom.path]);
});
