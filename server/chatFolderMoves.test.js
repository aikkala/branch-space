// Run with: npm test
// The folder a branch's chat reads in follows the branch: before each reply it is moved to the branch's tip when it is
// the chat's own copy, and Claude is told once that the branch moved since its last reply; a folder a job or command
// uses, or with changes of its own, is left as it is and Claude is told it may be stale (see Chats.prepareFolder).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, folderNews } from './chat.js';

const posix = process.platform !== 'win32';
const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', msg], { cwd });
const head = async (cwd, ref = 'HEAD') => (await git(['rev-parse', ref], { cwd })).stdout.trim();

/** A project on main, and a stand-in for `claude` that logs each run's folder, its HEAD, its arguments and its input. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-foldermoves-'));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "pwd: $(pwd)"; echo "head: $(git rev-parse HEAD)"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
printf '%s\\n' '{"type":"result","result":"reply '$n'","session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return { dir, repoDir, fake, data: path.join(dir, 'data') };
}

const runsLog = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
const field = (run, name) => run.match(new RegExp(`^${name}: (.*)$`, 'm'))?.[1];

function idle(chats, branch, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      chats.off('chat', listen);
      fn(value);
    };
    const listen = (b) => {
      if (b === branch && chats.viewOf(branch).status === 'idle') done(resolve, chats.viewOf(branch));
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 1500)}`)), ms);
    chats.on('chat', listen);
  });
}

async function say(chats, text) {
  const done = idle(chats, 'main');
  await chats.send(text, 'main');
  const view = await done;
  assert.equal(view.error, null, 'the reply came');
  return view;
}

test('the note on a moved folder says how far the branch moved; a folder left behind says it may be stale', () => {
  assert.equal(folderNews({ branch: 'main', seen: 'aaaaaaa111', head: 'aaaaaaa111' }), '', 'nothing moved');
  assert.equal(folderNews({ branch: 'main', seen: null, head: 'bbbbbbb222' }), '', 'no earlier reply to compare with');
  assert.equal(
    folderNews({ branch: 'main', seen: 'aaaaaaa111', head: 'bbbbbbb222', count: 3 }),
    '(`main` moved from aaaaaaa to bbbbbbb since your last reply (3 commits); your folder has the new version, so files you read before may have changed.)\n',
  );
  assert.match(folderNews({ branch: 'main', seen: 'aaaaaaa111', head: 'bbbbbbb222', count: 1 }), /\(1 commit\)/);
  assert.match(folderNews({ branch: 'main', seen: 'aaaaaaa111', head: 'bbbbbbb222', count: 2, ahead: false }), /history was rewritten/);
  assert.equal(
    folderNews({ branch: 'feature/x', kept: 'command', head: 'aaaaaaa111', sha: 'bbbbbbb222', count: 2 }),
    "(Your folder is at aaaaaaa while `feature/x` is at bbbbbbb (2 commits newer); it wasn't updated because a command still runs there, so its files may be out of date.)\n",
  );
  assert.match(folderNews({ branch: 'main', kept: 'job', head: 'a1', sha: 'b2', projectFolder: '/p' }), /a Claude job is working there.*The project folder \/p has `main` checked out: read the up-to-date code there\./);
  assert.equal(folderNews({ branch: 'main', kept: 'changes', head: 'a1', sha: 'a1' }), '', 'left as it is, but not behind');
});

test('after a commit lands on the branch, the chat\'s folder is at the new tip and Claude hears it moved once', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, repoDir, fake, data } = await setup();
  try {
    const chats = new Chats(new Repo(repoDir), data, { bin: fake });
    const before = await head(repoDir);
    await say(chats, 'is it merged?');
    await commit(repoDir, 'merged feature/x');
    const after = await head(repoDir);
    await say(chats, 'and now?');
    await say(chats, 'thanks');
    const [first, second, third] = runsLog(dir);
    assert.equal(field(first, 'head'), before);
    assert.equal(field(second, 'head'), after, 'the folder was moved to the branch\'s new tip');
    assert.equal(field(second, 'pwd'), field(first, 'pwd'), 'the same folder, so the session can be resumed there');
    assert.match(second, /--resume s1/, 'the same Claude session goes on');
    assert.doesNotMatch(first, /moved from/);
    assert.ok(second.includes(`(\`main\` moved from ${before.slice(0, 7)} to ${after.slice(0, 7)} since your last reply (1 commit); your folder has the new version, so files you read before may have changed.)`), second);
    assert.doesNotMatch(third, /moved from|out of date/, 'told once, not again');
    assert.equal(chats.get('main').seenSha, after);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nothing happens to a folder already at the branch\'s tip, and Claude is told nothing about it', { timeout: 20000 }, async () => {
  const { dir, repoDir, data } = await setup();
  try {
    const chats = new Chats(new Repo(repoDir), data, {});
    const sha = await head(repoDir);
    const folder = path.join(dir, 'copy');
    await chats.checkout(folder, sha);
    let checkouts = 0;
    const real = chats.checkout.bind(chats);
    chats.checkout = (...a) => {
      checkouts += 1;
      return real(...a);
    };
    const prepared = await chats.prepareFolder('main', folder, sha);
    assert.deepEqual(prepared, { head: sha, kept: null, own: true });
    assert.equal(checkouts, 0, 'not checked out again');
    assert.deepEqual(await chats.folderNewsFor('main', { seen: sha, prepared, sha }), { note: '', readsProject: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a folder a command runs in is not touched: Claude reads it as it is and is told it is behind the branch', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const { dir, repoDir, fake, data } = await setup();
  try {
    const chats = new Chats(new Repo(repoDir), data, { bin: fake });
    await say(chats, 'hello');
    const folder = field(runsLog(dir)[0], 'pwd');
    const old = await head(repoDir);
    // (The chat's copy is there again, at the old commit, and a command runs in it.)
    await chats.checkout(folder, old);
    const job = chats.jobs.start({ command: 'sleep 30', folder, branch: 'main' });
    await commit(repoDir, 'newer');
    const now = await head(repoDir);
    try {
      await say(chats, 'what does it do now?');
    } finally {
      chats.jobs.stop(job.id);
    }
    const second = runsLog(dir)[1];
    assert.equal(field(second, 'head'), old, 'left at its commit');
    assert.ok(second.includes(`(Your folder is at ${old.slice(0, 7)} while \`main\` is at ${now.slice(0, 7)} (1 commit newer); it wasn't updated because a command still runs there`), second);
    assert.ok(second.includes(`The project folder ${repoDir} has \`main\` checked out: read the up-to-date code there.`), 'pointed at the project folder');
    assert.match(second, new RegExp(`--add-dir ${repoDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`), 'which it may read');
    assert.ok(fs.existsSync(folder), 'not removed after the reply either');
    assert.equal(await head(folder), old);
    assert.doesNotMatch(second, /moved from/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a folder with changes of its own, or one a Claude job works in, is left as it is', { timeout: 20000 }, async () => {
  const { dir, repoDir, data } = await setup();
  try {
    const old = await head(repoDir);
    const folder = path.join(dir, 'copy');
    let live = null;
    const chats = new Chats(new Repo(repoDir), data, { building: () => live });
    await chats.checkout(folder, old);
    await commit(repoDir, 'newer');
    const sha = await head(repoDir);

    fs.writeFileSync(path.join(folder, 'notes.txt'), 'mine');
    assert.deepEqual(await chats.prepareFolder('main', folder, sha), { head: old, kept: 'changes', own: false });
    assert.equal(fs.readFileSync(path.join(folder, 'notes.txt'), 'utf8'), 'mine');
    fs.rmSync(path.join(folder, 'notes.txt'));

    live = { folder };
    const prepared = await chats.prepareFolder('main', folder, sha);
    assert.deepEqual(prepared, { head: old, kept: 'job', own: false });
    assert.equal(await head(folder), old);
    const { note, readsProject } = await chats.folderNewsFor('main', { seen: old, prepared, sha });
    assert.match(note, /it wasn't updated because a Claude job is working there/);
    assert.equal(readsProject, repoDir);

    assert.deepEqual(await chats.prepareFolder('main', repoDir, old), { head: sha, kept: 'project', own: false }, 'never the project folder itself');

    live = null;
    assert.deepEqual(await chats.prepareFolder('main', folder, sha), { head: sha, kept: null, own: true }, 'moved once free again');
    assert.equal(await head(folder), sha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
