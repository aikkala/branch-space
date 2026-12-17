// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { gatherNotes, isNone, notesIn, withNotes } from './releaseNotes.js';
import { prepareMergeNotes, systemPrompt } from './jobs.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

test('reads release notes from commit messages', () => {
  assert.deepEqual(notesIn('Add search\n\nDetails.\n\nRelease-note: You can search.\nCo-Authored-By: X <x@y>'), ['You can search.']);
  assert.deepEqual(notesIn('Fix\n\nrelease note: Lower case works too.\nRelease-Notes:   Two notes.  '), ['Lower case works too.', 'Two notes.']);
  assert.deepEqual(notesIn('Long\n\nRelease-note: It goes on\n   over two lines.\nOther: x'), ['It goes on over two lines.']);
  assert.deepEqual(notesIn('No notes here\n\nThe release notes: are not a trailer'), []);
  assert.deepEqual(notesIn('Empty\n\nRelease-note:'), []);
  assert.ok(isNone('none') && isNone('None.') && isNone('n/a') && !isNone('Nothing is broken any more'));
});

test('gathers notes: each once, "none" dropped but remembered', () => {
  assert.deepEqual(gatherNotes(['a\n\nRelease-note: One.', 'b\n\nRelease-note: none', 'c\n\nRelease-note: one']), { notes: ['One.'], said: true });
  assert.deepEqual(gatherNotes(['a\n\nRelease-note: none', 'b\n\nRelease-note: None']), { notes: [], said: true });
  assert.deepEqual(gatherNotes(['a', 'b']), { notes: [], said: false });
});

test('adds notes under a merge message\'s first line', () => {
  assert.equal(withNotes("Merge branch 'x' into main", { notes: ['One.', 'Two.'], said: true }), "Merge branch 'x' into main\n\nRelease-note: One.\nRelease-note: Two.");
  assert.equal(withNotes("Merge branch 'x' into main", { notes: [], said: true }), "Merge branch 'x' into main\n\nRelease-note: none");
  assert.equal(withNotes("Merge branch 'x' into main", { notes: [], said: false }), "Merge branch 'x' into main");
  // git's prepared message for a clash keeps its comment lines after the notes.
  assert.equal(withNotes("Merge branch 'x' into y\n\n# Conflicts:\n#\ta.txt\n", { notes: ['One.'], said: true }), "Merge branch 'x' into y\n\nRelease-note: One.\n\n# Conflicts:\n#\ta.txt\n");
});

test('Claude is told to write a release note for each task, and to keep them when fixing a clash', () => {
  const job = { kind: 'task', branch: 'feature/x', base: 'main', worktree: '/nowhere', prompt: 'do it' };
  const task = systemPrompt(job);
  assert.match(task, /Release-note: <text>/);
  assert.match(task, /Release-note: none/);
  assert.match(task, /someone who uses the app, in normal developer terms/);
  assert.match(systemPrompt({ ...job, followUp: true, earlier: [{ prompt: 'first' }] }), /Write one note for this task's own work/);
  assert.match(systemPrompt({ ...job, attempts: [{}] }), /earlier attempt already wrote this task's note/);
  const resolve = systemPrompt({ ...job, kind: 'resolve', mergeSource: 'feature/y' });
  assert.match(resolve, /git commit --no-edit/);
  assert.doesNotMatch(resolve, /Release-note: <text>/);
  assert.match(systemPrompt({ ...job, kind: 'catch-up', mergeSource: 'main' }), /needs no release note/);
});

test('a clash Claude fixes ends up with the merged work\'s notes in its merge commit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-notes-'));
  const write = async (file, text, message) => {
    fs.writeFileSync(path.join(dir, file), text);
    await git(['add', file], { cwd: dir });
    await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
  };
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await write('a.txt', '1\n', 'Start');
    await git(['checkout', '-q', '-b', 'feature/x'], { cwd: dir });
    await write('a.txt', 'feature\n', 'Change a\n\nRelease-note: The greeting is friendlier.');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await write('a.txt', 'main\n', 'Change a on main');
    const base = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();

    // As jobs.start does for a 'resolve' job: start the merge, which clashes, then prepare its message.
    await git(['merge', '--no-ff', '--no-commit', 'feature/x'], { cwd: dir, allowFail: true });
    await prepareMergeNotes(new Repo(dir), dir, base, 'feature/x');
    // Claude sorts out the clash and completes the merge, keeping the prepared message.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'both\n');
    await git(['add', 'a.txt'], { cwd: dir });
    await git([...ID, 'commit', '-q', '--no-edit'], { cwd: dir });
    const message = (await git(['log', '-1', '--format=%B'], { cwd: dir })).stdout.trim();
    // (git itself may keep its "# Conflicts" list under it.)
    assert.ok(message.startsWith("Merge branch 'feature/x'\n\nRelease-note: The greeting is friendlier."), message);

    // With no merge in progress, nothing happens.
    await prepareMergeNotes(new Repo(dir), dir, base, 'feature/x');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
