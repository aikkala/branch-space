// "Suggest this to Branch Space": run with npm test.
import { suggestOutcome } from '../web/src/suggestions.js';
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
  uniqueName,
  sameSlot,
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
  const gh = { calls: [], login: 'someone', prState: 'OPEN', prStates: {}, mergeCommits: {}, signedIn: true, installed: true, prs: 0 };
  const repoUrl = (name) => path.join(hub, `${name}.git`);
  const run = async (cmd, args, opts) => {
    // (GitHub's sign-in helper isn't there in tests: leave it out.)
    if (cmd === 'git') return runCommand('git', args.filter((a, i) => !/^credential\./.test(a) && !(a === '-c' && /^credential\./.test(args[i + 1] ?? ''))), opts);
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
      const oid = gh.mergeCommits[args[2]];
      return {
        code: 0,
        stdout: JSON.stringify({ state: gh.prStates[args[2]] ?? gh.prState, url: `https://github.com/aikkala/branch-space/pull/${args[2]}`, title: 'x', mergeCommit: oid ? { oid } : null }),
        stderr: '',
      };
    }
    return { code: 1, stdout: '', stderr: `unexpected gh ${args.join(' ')}` };
  };
  let t = 1_000_000;
  const prompts = [];
  const suggestions = new Suggestions({
    stateDir,
    run,
    repoUrl,
    now: () => t,
    wait: async () => {},
    ask: async (prompt) => {
      prompts.push(prompt);
      return JSON.stringify({ title: 'Show a clock in the top bar', body: 'Adds a clock.' });
    },
  });
  return { tmp, hub, officialBare, stateDir, appDir, custom: customisation, gh, suggestions, tick: (ms) => (t += ms), repoUrl, prompts };
}

test('small helpers', () => {
  assert.equal(suggestionState('OPEN'), 'waiting');
  assert.equal(suggestionState('MERGED'), 'accepted');
  assert.equal(suggestionState('CLOSED'), 'turned-down');
  assert.equal(headBranchName('Show a clock in the top bar!'), 'suggestion/show-a-clock-in-the-top-bar');
  assert.equal(headBranchName('???', Date.UTC(2026, 10, 22)), 'suggestion/customisation-2026-11-22');
  // Long titles are cut to about 30 characters, between two words rather than in the middle of one.
  assert.equal(headBranchName('Let finished branches join the main line keeping their steps'), 'suggestion/let-finished-branches-join-the');
  assert.equal(headBranchName('Show the clock in the top bar of the page'), 'suggestion/show-the-clock-in-the-top-bar');
  assert.equal(headBranchName('A'.repeat(50)), `suggestion/${'a'.repeat(30)}`);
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
  assert.match(suggestionPrompt({ github: 'a/b', base: 'main', branch: 'feature/dark' }), /their branch `feature\/dark`/);
  assert.equal(uniqueName('suggestion/x', ['suggestion/y']), 'suggestion/x');
  assert.equal(uniqueName('suggestion/x', ['suggestion/x', 'suggestion/x-2']), 'suggestion/x-3');
  assert.equal(sameSlot({ branch: null, customisationPath: '/a' }, { customisationPath: '/b' }), true);
  assert.equal(sameSlot({ branch: 'x', customisationPath: '/a' }, { branch: 'x', customisationPath: '/a' }), true);
  assert.equal(sameSlot({ branch: 'x', customisationPath: '/a' }, { branch: 'x', customisationPath: '/b' }), false);
  assert.equal(sameSlot({ branch: 'x', customisationPath: '/a' }, { branch: null, customisationPath: '/a' }), false);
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
  const { tmp, gh, suggestions, custom, repoUrl, tick, prompts } = await setup();
  try {
    const ready = await suggestions.prepare(custom);
    assert.equal(ready.signedIn.ok, true);
    assert.equal(ready.github, 'aikkala/branch-space');
    assert.deepEqual(ready.changes, { count: 1, list: ['Show a clock in the top bar'], files: 1 });

    const draft = await suggestions.draft(custom);
    assert.match(prompts.at(-1), /Show a clock in the top bar/);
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
    assert.equal(suggestOutcome(await suggestions.prepare(custom)), 'add');
    const again = await suggestions.send(custom, { confirmed: true });
    assert.equal(again.number, 42);
    assert.equal(gh.prs, 1);
    assert.equal(await out(repoUrl('someone/branch-space'), ['rev-parse', 'suggestion/show-a-clock']), await out(custom.path, ['rev-parse', 'main']));
    assert.equal((await suggestions.prepare(custom)).unsent, false);
    // Nothing changed since: the window says so, instead of offering a second suggestion.
    const idle = await suggestions.prepare(custom);
    assert.equal(idle.waitingHere, true);
    assert.equal(suggestOutcome(idle), 'nothing-new');

    // Looked at again only now and then.
    const calls = gh.calls.length;
    suggestions.view();
    assert.equal(gh.calls.length, calls);
    tick(11 * 60_000);
    gh.prState = 'MERGED';
    suggestions.view();
    await suggestions.settled();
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

/** Make `branch` in `dir` from `from`, with one change. Resolves with its tip. */
async function branchWith(dir, branch, from, file, text, message) {
  await git(['checkout', '-q', '-b', branch, from], { cwd: dir });
  const sha = await commit(dir, file, text, message);
  await git(['checkout', '-q', 'main'], { cwd: dir });
  return sha;
}

const filesAt = async (dir, rev) => (await out(dir, ['ls-tree', '--name-only', rev])).split('\n').sort();

test('a branch is suggested on its own: only its changes, on top of the official main line', async () => {
  const { tmp, gh, suggestions, custom, repoUrl, prompts, officialBare } = await setup();
  try {
    // The customised main line has "Show a clock" (not in the official version); the branch adds a dark theme on top.
    const tip = await branchWith(custom.path, 'feature/dark', 'main', 'dark.js', 'dark', 'Add a dark theme');

    const ready = await suggestions.prepare(custom, { branch: 'feature/dark' });
    assert.equal(ready.branch, 'feature/dark');
    assert.deepEqual(ready.changes, { count: 1, list: ['Add a dark theme'], files: 1 });
    assert.equal(ready.suggestion, null);
    await suggestions.draft(custom, { branch: 'feature/dark' });
    assert.match(prompts.at(-1), /Add a dark theme/);
    assert.doesNotMatch(prompts.at(-1), /Show a clock/);

    const sent = await suggestions.send(custom, { branch: 'feature/dark', title: 'Add a dark theme', body: 'Dark.', confirmed: true });
    assert.equal(sent.branch, 'feature/dark');
    assert.equal(sent.head, 'suggestion/add-a-dark-theme');
    assert.equal(sent.sentSha, tip);
    const fork = repoUrl('someone/branch-space');
    const pushed = await out(fork, ['rev-parse', 'suggestion/add-a-dark-theme']);
    assert.equal(sent.pushedSha, pushed);
    // One commit on top of the official main line, with the branch's file and without the main line's clock.
    assert.equal(await out(fork, ['rev-parse', `${pushed}^`]), await out(officialBare, ['rev-parse', 'main']));
    assert.deepEqual(await filesAt(fork, pushed), ['app.js', 'dark.js']);
    assert.match(await out(fork, ['log', '-1', '--format=%B', pushed]), /^Add a dark theme\n\n- Add a dark theme/);

    // The whole main line can still be suggested next to it, as its own suggestion.
    const whole = await suggestions.send(custom, { title: 'Show a clock', body: '', confirmed: true });
    assert.equal(whole.branch, null);
    assert.notEqual(whole.number, sent.number);
    assert.equal(suggestions.current().number, whole.number);
    assert.equal(suggestions.forBranch(custom.path, 'feature/dark').number, sent.number);
    assert.equal(suggestions.list().length, 2);

    // New changes on the branch are offered, and added to the branch's own suggestion.
    assert.equal((await suggestions.prepare(custom, { branch: 'feature/dark' })).unsent, false);
    await git(['checkout', '-q', 'feature/dark'], { cwd: custom.path });
    const newer = await commit(custom.path, 'dark.js', 'darker', 'Make it darker');
    await git(['checkout', '-q', 'main'], { cwd: custom.path });
    assert.equal((await suggestions.prepare(custom, { branch: 'feature/dark' })).unsent, true);
    assert.equal((await suggestions.prepare(custom)).unsent, false); // the main line's suggestion didn't change
    const added = await suggestions.send(custom, { branch: 'feature/dark', confirmed: true });
    assert.equal(added.number, sent.number);
    assert.equal(added.sentSha, newer);
    assert.equal(gh.prs, 2);
    const again = await out(fork, ['rev-parse', 'suggestion/add-a-dark-theme']);
    assert.equal(await out(fork, ['show', `${again}:dark.js`]), 'darker');
    assert.deepEqual(await filesAt(fork, again), ['app.js', 'dark.js']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a branch made from the official main line is sent as it is; several are followed at once', async () => {
  const { tmp, gh, suggestions, custom, repoUrl } = await setup();
  try {
    const a = await branchWith(custom.path, 'feature/a', 'origin/main', 'a.js', 'a', 'Add a');
    const b = await branchWith(custom.path, 'feature/b', 'origin/main', 'b.js', 'b', 'Add b');
    const sentA = await suggestions.send(custom, { branch: 'feature/a', title: 'Same title', body: '', confirmed: true });
    const sentB = await suggestions.send(custom, { branch: 'feature/b', title: 'Same title', body: '', confirmed: true });
    assert.equal(sentA.pushedSha, a); // nothing to move: its own commits go as they are
    assert.equal(sentB.head, 'suggestion/same-title-2'); // each on its own branch on GitHub
    assert.equal(await out(repoUrl('someone/branch-space'), ['rev-parse', 'suggestion/same-title-2']), b);
    assert.deepEqual(suggestions.list().map((r) => [r.branch, r.number]), [['feature/a', 42], ['feature/b', 43]]);

    // Each is checked on its own; an accepted one learns how it was taken in.
    gh.prStates[43] = 'MERGED';
    gh.mergeCommits[43] = b;
    assert.equal((await suggestions.check(43)).state, 'accepted');
    assert.equal(suggestions.byNumber(43).mergedSha, b);
    assert.equal(suggestions.byNumber(42).state, 'waiting');
    // The main line has no suggestion: checking it says so.
    assert.equal(await suggestions.check(), null);

    // Turned down: sending the branch again makes a new suggestion in its place.
    gh.prStates[42] = 'CLOSED';
    await suggestions.check(42);
    const anew = await suggestions.send(custom, { branch: 'feature/a', title: 'Better title', body: '', confirmed: true });
    assert.equal(anew.number, 44);
    assert.equal(anew.state, 'waiting');
    assert.deepEqual(suggestions.list().map((r) => r.number), [43, 44]);

    suggestions.forget(43);
    assert.deepEqual(suggestions.list().map((r) => r.number), [44]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a branch that clashes with the official version is not sent, with a plain explanation', async () => {
  const { tmp, gh, suggestions, custom, officialBare } = await setup();
  try {
    // The customised main line changes app.js; so does the official version since; the branch builds on the former.
    await commit(custom.path, 'app.js', 'mine', 'Change the app');
    await branchWith(custom.path, 'feature/x', 'main', 'app.js', 'mine and more', 'Change the app more');
    const work = path.join(tmp, 'official-work');
    await git(['clone', '-q', officialBare, work]);
    await commit(work, 'app.js', 'theirs', 'Official change');
    await git(['push', '-q', 'origin', 'main'], { cwd: work });
    await assert.rejects(
      suggestions.send(custom, { branch: 'feature/x', title: 'X', body: '', confirmed: true }),
      /clash with the latest official Branch Space/,
    );
    assert.equal(gh.prs, 0);
    assert.equal(suggestions.list().length, 0);
    await assert.rejects(suggestions.prepare(custom, { branch: 'main' }), /main line/);
    await assert.rejects(suggestions.prepare(custom, { branch: 'nope' }), /no branch called nope/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

async function officialCommit(tmp, officialBare, file, text, message) {
  const work = path.join(tmp, `official-work-${Math.random().toString(36).slice(2)}`);
  await git(['clone', '-q', officialBare, work]);
  await commit(work, file, text, message);
  await git(['push', '-q', 'origin', 'main'], { cwd: work });
}

test('the whole main line is not sent when it clashes with the official main line', async () => {
  const { tmp, gh, suggestions, custom, officialBare, hub } = await setup();
  try {
    await commit(custom.path, 'app.js', 'mine', 'Change the app');
    await officialCommit(tmp, officialBare, 'app.js', 'theirs', 'Official change');
    const ready = await suggestions.prepare(custom);
    assert.equal(ready.clash, true);
    assert.equal(ready.behind, 1);
    await assert.rejects(
      suggestions.send(custom, { title: 'All', body: '', confirmed: true }),
      /Your version clashes with the latest official Branch Space.*merge that into the main line/,
    );
    assert.equal(gh.prs, 0);
    assert.equal(suggestions.list().length, 0);
    assert.equal(fs.existsSync(path.join(hub, 'someone', 'branch-space.git')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a main line that is behind the official one without clashing is sent, and prepare says so', async () => {
  const { tmp, gh, suggestions, custom, officialBare } = await setup();
  try {
    let ready = await suggestions.prepare(custom);
    assert.deepEqual([ready.behind, ready.clash], [0, false]);
    await officialCommit(tmp, officialBare, 'other.js', 'x', 'Official change elsewhere');
    ready = await suggestions.prepare(custom);
    assert.deepEqual([ready.behind, ready.clash], [1, false]);
    const sent = await suggestions.send(custom, { title: 'Show a clock', body: '', confirmed: true });
    assert.equal(sent.state, 'waiting');
    assert.equal(gh.prs, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('adding to a waiting main-line suggestion is refused once the official main line clashes', async () => {
  const { tmp, gh, suggestions, custom, officialBare, repoUrl } = await setup();
  try {
    const sent = await suggestions.send(custom, { title: 'Show a clock', body: '', confirmed: true });
    const pushed = await out(repoUrl('someone/branch-space'), ['rev-parse', sent.head]);
    await commit(custom.path, 'app.js', 'mine', 'Change the app');
    await officialCommit(tmp, officialBare, 'app.js', 'theirs', 'Official change');
    assert.equal((await suggestions.prepare(custom)).clash, true);
    await assert.rejects(suggestions.send(custom, { confirmed: true }), /Your version clashes with the latest official/);
    assert.equal(await out(repoUrl('someone/branch-space'), ['rev-parse', sent.head]), pushed);
    assert.equal(gh.prs, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the one suggestion older versions remembered is kept and followed', async () => {
  const { tmp, gh, suggestions, stateDir, custom } = await setup();
  try {
    const old = { github: 'aikkala/branch-space', number: 7, url: 'https://github.com/aikkala/branch-space/pull/7', title: 'Old', base: 'main', head: 'suggestion/old', fork: 'someone/branch-space', sentSha: 'abc', customisationPath: custom.path, sentAt: 1, updatedAt: 1, state: 'waiting', checkedAt: 1, checkError: null };
    fs.writeFileSync(path.join(stateDir, 'suggestion.json'), JSON.stringify(old));
    assert.equal(suggestions.current().number, 7);
    assert.equal(suggestions.current().branch, null);
    assert.equal(fs.existsSync(path.join(stateDir, 'suggestion.json')), false);
    assert.equal(suggestions.list().length, 1);
    assert.equal(suggestions.waiting(), true);
    // An accepted one from before is asked about once, to learn how it was taken in.
    gh.prState = 'MERGED';
    gh.mergeCommits[7] = 'f'.repeat(40);
    suggestions.view();
    await suggestions.settled();
    assert.equal(suggestions.current().mergedSha, 'f'.repeat(40));
    const calls = gh.calls.length;
    suggestions.view();
    assert.equal(gh.calls.length, calls); // only once
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('says when an accepted suggestion has arrived with an official update', async () => {
  const { tmp, gh, suggestions, custom, appDir, officialBare } = await setup();
  try {
    const tip = await branchWith(custom.path, 'feature/a', 'origin/main', 'a.js', 'a', 'Add a');
    const sent = await suggestions.send(custom, { branch: 'feature/a', title: 'Add a', body: '', confirmed: true });
    gh.prState = 'MERGED';
    gh.mergeCommits[sent.number] = tip;
    const accepted = await suggestions.check(sent.number);
    const opts = { appDir, running: 'HEAD', officialRef: 'refs/remotes/origin/main' };
    assert.equal(await suggestions.includedIn(accepted, opts), null); // not on this computer yet
    // The official repository takes it in; the app downloads the update…
    await git(['fetch', '-q', custom.path, `${tip}:refs/heads/accepted`], { cwd: officialBare });
    await git(['update-ref', 'refs/heads/main', tip], { cwd: officialBare });
    await git(['fetch', '-q', officialBare, '+refs/heads/main:refs/remotes/origin/main'], { cwd: appDir });
    suggestions.included.clear();
    assert.equal(await suggestions.includedIn(accepted, opts), 'update');
    // With releases only, the next update brings it only once a release has it.
    assert.equal(await suggestions.includedIn(accepted, { ...opts, releasesOnly: true }), null);
    await git(['tag', 'v1.0', tip], { cwd: appDir });
    suggestions.included.clear();
    assert.equal(await suggestions.includedIn(accepted, { ...opts, releasesOnly: true }), 'update');
    // …and runs it.
    await git(['merge', '-q', '--ff-only', 'origin/main'], { cwd: appDir });
    suggestions.included.clear();
    assert.equal(await suggestions.includedIn(accepted, opts), 'running');
    assert.equal(await suggestions.includedIn({ ...accepted, state: 'waiting' }, opts), null);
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

test('routes: branches are suggested and followed one by one, next to the whole main line', async (t) => {
  const { tmp, gh, suggestions, custom, stateDir, appDir } = await setup();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const call = await serve(t, { customise: { appDir, stateDir }, suggestions });
  await branchWith(custom.path, 'feature/a', 'main', 'a.js', 'a', 'Add a');

  const ready = await call('/suggestion/prepare', { branch: 'feature/a' });
  assert.deepEqual(ready.body.changes.list, ['Add a']);
  const sent = await call('/suggestion/send', { branch: 'feature/a', title: 'Add a', body: 'A', confirmed: true });
  assert.equal(sent.body.suggestion.branch, 'feature/a');
  await call('/suggestion/send', { title: 'Everything', body: '', confirmed: true });

  let info = (await call('/customise')).body.customisation;
  assert.equal(info.suggestion.title, 'Everything');
  assert.deepEqual(info.suggestions.map((r) => [r.branch, r.mine]), [['feature/a', true], [null, true]]);

  // A waiting suggestion can't be forgotten; an answered branch one can, leaving the rest.
  assert.match((await call('/suggestion/forget', { number: 42 })).body.error, /still waiting/);
  gh.prStates[42] = 'CLOSED';
  assert.equal((await call('/suggestion/check', { number: 42 })).body.suggestion.state, 'turned-down');
  assert.equal((await call('/suggestion/check', {})).body.suggestion.number, 43);
  assert.match((await call('/suggestion/forget', { number: 43 })).body.error, /own window/);
  info = (await call('/suggestion/forget', { number: 42 })).body.customisation;
  assert.deepEqual(info.suggestions.map((r) => r.number), [43]);
});
