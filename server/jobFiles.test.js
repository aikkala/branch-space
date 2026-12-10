// Run with: npm test
// Which files a job made (server/jobFiles.js), and moving them to the computer's bin with its Console tab: only new files
// the job's own processes were seen writing count as made by it, everything else new only "appeared while it ran"; a file
// that was there before, is git's, changed since, or lies outside the folder is never offered; everything is checked
// again right before; and when the bin can't be used nothing is deleted. Every test uses a bin of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatJobs } from './chatJobs.js';
import { ConsoleTabs } from './consoleTabs.js';
import { JobFiles, listFolder, lookAt, overlaps, trackedFiles } from './jobFiles.js';
import { binFor, moveToBin } from './recycleBin.js';

const linux = process.platform === 'linux' && fs.existsSync(`/proc/${process.pid}/task/${process.pid}/children`);
const needsLinux = { skip: !linux && 'needs Linux with /proc', timeout: 60000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// (Plenty of time for the lists, so a busy computer doesn't make them "too slow" here.)
const ROOMY = { beforeMs: 20_000, afterMs: 20_000, watchMs: 40 };

/** A project folder with one file in git and one ignored, a data folder, jobs, the Console and a bin. */
function setUp({ files = {}, ...opts } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-jobfiles-')));
  const repo = path.join(dir, 'repo');
  const data = path.join(dir, 'data');
  const bin = path.join(dir, 'share');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'kept.txt'), 'in git\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '*.log\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  fs.writeFileSync(path.join(repo, 'before.txt'), 'was here before\n');
  const jobs = new ChatJobs(data, { pty: false, files: { ...ROOMY, bin: { env: { XDG_DATA_HOME: bin } }, ...files }, ...opts });
  const tabs = new ConsoleTabs(data, jobs);
  const at = (p) => path.join(repo, p);
  const binned = () => (fs.existsSync(path.join(bin, 'Trash', 'files')) ? fs.readdirSync(path.join(bin, 'Trash', 'files')).sort() : []);
  return { dir, repo, data, bin, git, jobs, tabs, at, binned, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** Start `command` (as the next run of `tab`, or in a new tab); returns { id, tab, end: waits until its record is there }. */
function run(s, command, tab = null) {
  const id = tab ?? s.tabs.newId();
  const j = s.jobs.start({ command, folder: s.repo, branch: 'main', tab: id, source: 'person' });
  if (tab) s.tabs.addRun(id, j.id);
  else s.tabs.open({ id, jobId: j.id });
  return {
    id: j.id,
    tab: id,
    /** Wait until it printed `text`. */
    async says(text) {
      for (let i = 0; i < 1000; i++) {
        if (s.jobs.tailText(j.id).includes(text)) return;
        await sleep(10);
      }
      throw new Error(`it never printed ${text}`);
    },
    async end() {
      for (let i = 0; i < 2000 && s.jobs.get(j.id).status === 'running'; i++) await sleep(10);
      await s.jobs.files.settled([j.id]);
      return s.jobs.get(j.id);
    },
  };
}

const paths = (list) => list.map((f) => f.path).sort();
const keysOf = (offer, ...names) => [...offer.made, ...offer.appeared].filter((f) => names.includes(f.path)).map((f) => f.key);
/** Writes `name` slowly enough to be seen. */
const slowly = (name, text = 'x') => `{ printf ${text}; sleep 0.4; printf ${text}; } > ${name}`;

test('a folder is listed without tools\' folders, virtual environments and caches, and links are never followed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-jobfiles-'));
  try {
    for (const p of ['a/b', '.git', 'node_modules/x', 'myenv/lib', 'build-cache', 'conda/conda-meta']) fs.mkdirSync(path.join(dir, p), { recursive: true });
    for (const p of ['one.txt', 'a/two.csv', 'a/b/three', '.git/HEAD', 'node_modules/x/i.js', 'myenv/pyvenv.cfg', 'myenv/lib/p.py', 'build-cache/CACHEDIR.TAG', 'build-cache/big', 'conda/python']) fs.writeFileSync(path.join(dir, p), '1');
    fs.symlinkSync(os.tmpdir(), path.join(dir, 'elsewhere'));
    const all = await listFolder(dir, { maxMs: 10_000 });
    assert.equal(all.why, null);
    assert.deepEqual([...all.names].sort(), ['a/b/three', 'a/two.csv', 'elsewhere', 'one.txt'], 'the link itself, nothing behind it');
    assert.deepEqual([...all.skipped].sort(), ['.git', 'build-cache', 'conda', 'myenv', 'node_modules']);
    assert.equal((await listFolder(dir, { maxEntries: 3, maxMs: 10_000 })).why, 'big');
    assert.equal((await listFolder(path.join(dir, 'nowhere'))).why, 'gone');
    assert.ok(overlaps(dir, path.join(dir, 'a')) && overlaps(path.join(dir, 'a'), dir) && !overlaps(path.join(dir, 'a'), path.join(dir, 'ab')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only new files the job itself (or a program it started) was seen writing are made by it; all others only appeared while it ran', needsLinux, async () => {
  const s = setUp();
  try {
    fs.writeFileSync(path.join(s.dir, 'old-photo.jpg'), 'made long before');
    await sleep(60);
    // A child process writes one; one is written under another name and renamed; one is ignored by git; a quick one is
    // gone in a blink; and two files that were there before are written to and read.
    const r = run(s, [
      'echo going', 'mkdir -p out', `bash -c '${slowly('out/model.bin')}'`, `${slowly('table.tmp')}`, 'mv table.tmp table.csv', slowly('run.log'),
      slowly('before.txt'), 'exec 5< appeared.txt; sleep 0.4', 'echo done',
    ].join('; '));
    await r.says('going');
    fs.writeFileSync(s.at('appeared.txt'), 'the person made this');
    fs.renameSync(path.join(s.dir, 'old-photo.jpg'), s.at('old-photo.jpg'));
    fs.renameSync(s.at('kept.txt'), s.at('renamed-by-person.txt'));
    assert.equal((await r.end()).status, 'done');
    const offer = await s.tabs.files(r.tab);
    assert.deepEqual(paths(offer.made), ['out/model.bin', 'run.log', 'table.csv']);
    assert.deepEqual(paths(offer.appeared), ['appeared.txt'], 'reading it doesn\'t make it the job\'s; files moved there or renamed existed before');
    assert.deepEqual(offer.made.map((f) => f.size), [2, 2, 2]);
    assert.deepEqual(offer.folders, [s.repo]);
    assert.deepEqual(offer.runs, [{ n: 1, why: null, others: { jobs: [], claude: false }, unwatched: false }]);
    assert.equal(offer.bin, null);
    assert.equal(fs.existsSync(s.bin), false, 'looking doesn\'t make a bin');
  } finally {
    s.done();
  }
});

test('where open files can\'t be looked at, every new file only "appeared", and the run says so', { timeout: 60000 }, async () => {
  const s = setUp({ files: { proc: '/nowhere' } });
  try {
    const r = run(s, slowly('made.bin'));
    await r.end();
    const offer = await s.tabs.files(r.tab);
    assert.deepEqual([paths(offer.made), paths(offer.appeared)], [[], ['made.bin']]);
    assert.equal(offer.runs[0].unwatched, true);
  } finally {
    s.done();
  }
});

test('someone else\'s new file under the name of one the job wrote isn\'t taken for the job\'s', needsLinux, async () => {
  const s = setUp();
  try {
    const r = run(s, `${slowly('result.txt')}; ${slowly('mine.txt')}; echo written; sleep 0.5`);
    await r.says('written');
    fs.writeFileSync(path.join(s.dir, 'theirs'), 'someone else\'s');
    fs.renameSync(path.join(s.dir, 'theirs'), s.at('result.txt'));
    await r.end();
    const offer = await s.tabs.files(r.tab);
    assert.deepEqual([paths(offer.made), paths(offer.appeared)], [['mine.txt'], ['result.txt']]);
  } finally {
    s.done();
  }
});

test('an open file is known by its number on the disk, not its name (a container may show a name that is another file here), and reading doesn\'t count', needsLinux, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-jobfiles-')));
  const w = fs.openSync(path.join(dir, 'written'), 'w');
  const r = fs.openSync(path.join(dir, 'written'), 'r');
  try {
    const files = new JobFiles(null);
    const here = files.writing(`/proc/${process.pid}`, String(w), `${dir}/`);
    const st = fs.statSync(path.join(dir, 'written'));
    assert.equal(here, `${st.dev}:${st.ino}:${st.birthtimeMs}`);
    assert.equal(files.writing(`/proc/${process.pid}`, String(r), `${dir}/`), null);
    assert.equal(files.writing(`/proc/${process.pid}`, String(w), '/elsewhere/'), null);
  } finally {
    fs.closeSync(w);
    fs.closeSync(r);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('files changed after the run ended, git\'s files, and files gone since are left out', needsLinux, async () => {
  const s = setUp();
  try {
    const r = run(s, ['a', 'b', 'c', 'd', 'e'].map((n) => slowly(`${n}.out`)).join('; '));
    await r.end();
    assert.deepEqual(paths((await s.tabs.files(r.tab)).made), ['a.out', 'b.out', 'c.out', 'd.out', 'e.out']);
    await sleep(30);
    fs.writeFileSync(s.at('a.out'), 'edited');
    // (Same size, and its time of change put back: still noticed.)
    const was = fs.statSync(s.at('b.out'));
    fs.writeFileSync(s.at('b.out'), 'yy');
    fs.utimesSync(s.at('b.out'), was.atime, was.mtime);
    s.git('add', 'c.out');
    fs.rmSync(s.at('d.out'));
    const offer = await s.tabs.files(r.tab);
    assert.deepEqual(paths(offer.made), ['e.out']);
    assert.deepEqual(offer.leftOut, { changed: 2, tracked: 1 });
  } finally {
    s.done();
  }
});

test('a project of its own inside the folder: what its git keeps isn\'t offered either; with a broken git nothing is', async () => {
  const s = setUp();
  try {
    fs.mkdirSync(s.at('sub/in'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: s.at('sub') });
    fs.writeFileSync(s.at('sub/in/lib.js'), '1');
    fs.writeFileSync(s.at('sub/in/out [1].txt'), '1');
    execFileSync('git', ['add', 'in/lib.js'], { cwd: s.at('sub') });
    const { tracked, unsure } = await trackedFiles(s.repo, ['kept.txt', 'before.txt', 'sub/in/lib.js', 'sub/in/out [1].txt']);
    assert.deepEqual([[...tracked].sort(), [...unsure]], [['kept.txt', 'sub/in/lib.js'], []]);
    fs.writeFileSync(s.at('.git/index'), 'broken');
    assert.deepEqual([...(await trackedFiles(s.repo, ['before.txt'])).unsure], ['before.txt']);
    const plain = path.join(s.dir, 'plain');
    fs.mkdirSync(plain);
    assert.deepEqual([...(await trackedFiles(plain, ['x'])).unsure], [], 'no project at all: git keeps nothing');
  } finally {
    s.done();
  }
});

test('links never lead outside the folder: not a link the job made, nor a folder swapped for a link afterwards', needsLinux, async () => {
  const s = setUp();
  try {
    const outside = path.join(s.dir, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'precious.txt'), 'mine');
    const r = run(s, `ln -s ${outside} linked; ln -s ${outside}/precious.txt precious.txt; mkdir res; ${slowly('res/data.txt')}; ${slowly('linked/new.txt')}`);
    await r.end();
    const offer = await s.tabs.files(r.tab);
    assert.deepEqual([paths(offer.made), paths(offer.appeared)], [['res/data.txt'], []]);
    // The same file, now reached through a link: its folder was moved out and a link put in its place.
    fs.renameSync(s.at('res'), path.join(outside, 'res'));
    fs.symlinkSync(path.join(outside, 'res'), s.at('res'));
    s.tabs.close(r.tab);
    assert.deepEqual((await s.tabs.files(r.tab)).made, []);
    const res = await s.tabs.removeWithFiles(r.tab, keysOf(offer, 'res/data.txt'));
    assert.deepEqual(res, { moved: [], kept: [{ path: 'res/data.txt', why: 'link' }], gone: 0, removed: [] });
    assert.equal(fs.readFileSync(path.join(outside, 'res/data.txt'), 'utf8'), 'xx');
    assert.deepEqual(s.binned(), []);
    // A record saying something else than plain names inside the folder is never followed.
    const state = { size: 4 };
    for (const p of ['../outside/precious.txt', '/etc/hosts', 'a/../../x', '.git/config', '', 'linked/../../outside/precious.txt']) assert.equal(lookAt({ root: s.repo, path: p, state }), 'link', p);
  } finally {
    s.done();
  }
});

test('several runs in one tab: files of all of them, each once; a later run seen writing a file keeps it, anyone else changing it doesn\'t', needsLinux, async () => {
  const s = setUp();
  try {
    const one = run(s, `${slowly('again.txt')}; ${slowly('edited.txt')}; ${slowly('between.txt')}; ${slowly('quick.txt')}; ${slowly('first.txt')}`);
    await one.end();
    await sleep(30);
    fs.appendFileSync(s.at('between.txt'), ' my notes');
    // The second run adds to some of them; meanwhile someone else writes to one, and one is written too quickly to see.
    const two = run(s, `echo going; ${slowly('second.txt')}; { sleep 0.4; printf more; } >> again.txt; { sleep 0.4; printf more; } >> between.txt; echo done`, one.tab);
    await two.says('going');
    fs.writeFileSync(s.at('edited.txt'), 'by the person');
    await two.end();
    const offer = await s.tabs.files(one.tab);
    assert.deepEqual(offer.made.map((f) => [f.path, f.run, f.size]), [['again.txt', 1, 6], ['first.txt', 1, 2], ['quick.txt', 1, 2], ['second.txt', 2, 2]]);
    assert.deepEqual(offer.appeared, []);
    assert.equal(offer.leftOut.changed, 2, 'edited by the person during, or between, the runs');
    // Changed after the last run as well: out.
    await sleep(30);
    fs.appendFileSync(s.at('again.txt'), '!');
    assert.deepEqual(paths((await s.tabs.files(one.tab)).made), ['first.txt', 'quick.txt', 'second.txt']);
    // Another tab's job writing it doesn't count as this tab's.
    const other = run(s, '{ sleep 0.4; printf more; } >> first.txt');
    await other.end();
    assert.deepEqual(paths((await s.tabs.files(one.tab)).made), ['quick.txt', 'second.txt']);
    assert.deepEqual(paths((await s.tabs.files(other.tab)).made), []);
  } finally {
    s.done();
  }
});

test('when another job or Claude was at work in the same folder during a run, it says so', { timeout: 60000 }, async () => {
  let building = false;
  const s = setUp({ files: { claudeIn: () => building } });
  try {
    const a = run(s, 'echo going; sleep 0.8');
    await a.says('going');
    const b = run(s, 'sleep 0.1');
    building = true;
    await sleep(200);
    building = false;
    await a.end();
    await b.end();
    assert.deepEqual((await s.tabs.files(a.tab)).runs[0].others, { jobs: ['sleep 0.1'], claude: true });
    assert.deepEqual((await s.tabs.files(b.tab)).runs[0].others.jobs, ['echo going; sleep 0.8']);
    const c = run(s, 'true');
    await c.end();
    assert.deepEqual((await s.tabs.files(c.tab)).runs[0].others, { jobs: [], claude: false });
  } finally {
    s.done();
  }
});

test('an incomplete record offers no files of that run and says why; jobs from before records were kept too', { timeout: 60000 }, async () => {
  const s = setUp();
  try {
    const why = async (tab) => {
      const o = await s.tabs.files(tab);
      return [o.made.length + o.appeared.length, ...o.runs.map((r) => r.why)];
    };
    // Too many files to compare; too many new ones; and a list that took too long.
    const { files } = s.jobs;
    const runWith = async (limits) => {
      const usual = { maxEntries: files.maxEntries, maxNew: files.maxNew, beforeMs: files.beforeMs };
      Object.assign(files, limits);
      const r = run(s, 'echo a > new-$RANDOM-a; echo b > new-$RANDOM-b');
      await r.end();
      Object.assign(files, usual);
      return r;
    };
    assert.deepEqual(await why((await runWith({ maxEntries: 2 })).tab), [0, 'big']);
    assert.deepEqual(await why((await runWith({ maxNew: 1 })).tab), [0, 'many']);
    const slow = await runWith({ beforeMs: -1 });
    assert.deepEqual(await why(slow.tab), [0, 'slow']);
    assert.equal(s.jobs.get(slow.id).status, 'done', 'the job itself ran all the same');
    // A good run in the same tab still offers its own.
    const good = run(s, 'echo hi > good.txt', slow.tab);
    await good.end();
    const offer = await s.tabs.files(slow.tab);
    assert.deepEqual([...paths(offer.made), ...paths(offer.appeared)], ['good.txt']);
    assert.deepEqual(offer.runs.map((r) => r.why), ['slow', null]);
    // Its record lost or damaged (the app stopped while it ran, say).
    fs.writeFileSync(files.file(good.id), '{"v":1,"root":"/x","files":');
    assert.deepEqual(await why(slow.tab), [0, 'slow', 'missing']);
    fs.rmSync(files.file(good.id));
    assert.deepEqual(await why(slow.tab), [0, 'slow', 'missing']);
    // Run by an older Branch Space.
    for (const j of s.jobs.items.values()) delete j.recorded;
    assert.deepEqual(await why(slow.tab), [0, 'old', 'old']);
    s.tabs.close(slow.tab);
    assert.equal(s.tabs.remove(slow.tab), slow.tab, 'the normal removal works as ever');
  } finally {
    s.done();
  }
});

test('the picked files go to the bin, with what "Restore" needs, and then the tab goes; folders stay', needsLinux, async () => {
  const s = setUp();
  try {
    const r = run(s, `echo going; mkdir "my out"; ${slowly('"my out/täble 100%.csv"')}; ${slowly('b.bin')}; ${slowly('c.bin')}`);
    await r.says('going');
    fs.writeFileSync(s.at('someone-else.txt'), '1');
    await r.end();
    await assert.rejects(s.tabs.removeWithFiles(r.tab, []), /Close this tab first/);
    s.tabs.close(r.tab);
    const offer = await s.tabs.files(r.tab);
    const res = await s.tabs.removeWithFiles(r.tab, keysOf(offer, 'my out/täble 100%.csv', 'b.bin'));
    assert.deepEqual([paths(res.moved), res.moved.map((m) => m.size)], [['b.bin', 'my out/täble 100%.csv'], [2, 2]]);
    assert.deepEqual([res.kept, res.gone, res.removed], [[], 0, [r.tab]]);
    assert.deepEqual(s.binned(), ['b.bin', 'täble 100%.csv']);
    const info = fs.readFileSync(path.join(s.bin, 'Trash/info/täble 100%.csv.trashinfo'), 'utf8');
    assert.match(info, /^\[Trash Info\]\nPath=.*\/repo\/my%20out\/t%C3%A4ble%20100%25\.csv\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/);
    assert.ok(fs.existsSync(s.at('my out')), 'the folder stays');
    for (const p of ['c.bin', 'someone-else.txt', 'before.txt', 'kept.txt']) assert.ok(fs.existsSync(s.at(p)), p);
    assert.equal(s.tabs.get(r.tab), null);
    assert.equal(s.jobs.get(r.id), null);
    await sleep(50);
    assert.equal(fs.existsSync(s.jobs.files.file(r.id)), false, 'its record goes with it');
  } finally {
    s.done();
  }
});

test('everything is checked again right before: what changed since the list was shown stays, and so does the tab', needsLinux, async () => {
  const s = setUp();
  try {
    const r = run(s, ['a', 'b', 'c', 'd'].map((n) => slowly(`${n}.out`)).join('; '));
    await r.end();
    s.tabs.close(r.tab);
    const offer = await s.tabs.files(r.tab);
    const keys = keysOf(offer, 'a.out', 'b.out', 'c.out', 'd.out');
    await sleep(30);
    fs.appendFileSync(s.at('a.out'), 'edited since');
    s.git('add', 'b.out');
    fs.rmSync(s.at('c.out'));
    const res = await s.tabs.removeWithFiles(r.tab, keys);
    assert.deepEqual(res, { moved: [{ path: 'd.out', size: 2 }], kept: [{ path: 'a.out', why: 'changed' }, { path: 'b.out', why: 'tracked' }], gone: 1, removed: [] });
    assert.deepEqual(s.binned(), ['d.out']);
    assert.ok(s.tabs.get(r.tab), 'the tab stays, to try again');
    // Trying again with nothing left to move removes it.
    assert.deepEqual((await s.tabs.files(r.tab)).made, []);
    s.tabs.remove(r.tab);
    assert.ok(fs.existsSync(s.at('a.out')) && fs.existsSync(s.at('b.out')));
  } finally {
    s.done();
  }
});

test('a path from the page is never followed: only what the record holds can be picked', needsLinux, async () => {
  const s = setUp();
  try {
    const r = run(s, slowly('a.out'));
    const other = run(s, slowly('b.out'));
    await r.end();
    await other.end();
    s.tabs.close(r.tab);
    const [good] = keysOf(await s.tabs.files(r.tab), 'a.out');
    const [elsewhere] = keysOf(await s.tabs.files(other.tab), 'b.out');
    for (const bad of [s.at('before.txt'), 'before.txt', '../outside', `${r.id}:99`, elsewhere]) {
      await assert.rejects(s.tabs.removeWithFiles(r.tab, [good, bad]), /isn't on this tab's list any more. Nothing was deleted/, bad);
    }
    assert.ok(fs.existsSync(s.at('a.out')) && fs.existsSync(s.at('b.out')));
    assert.deepEqual(s.binned(), []);
  } finally {
    s.done();
  }
});

test('nothing is deleted while a job runs, or Claude works, in that folder', needsLinux, async () => {
  let building = false;
  const s = setUp({ files: { claudeIn: () => building } });
  try {
    const r = run(s, slowly('a.out'));
    await r.end();
    s.tabs.close(r.tab);
    const keys = keysOf(await s.tabs.files(r.tab), 'a.out');
    building = true;
    await assert.rejects(s.tabs.removeWithFiles(r.tab, keys), /Claude is working in the folder[^]*Nothing was deleted/);
    building = false;
    const busy = run(s, 'echo going; sleep 30');
    await busy.says('going');
    await assert.rejects(s.tabs.removeWithFiles(r.tab, keys), /A job is running in the folder[^]*Nothing was deleted/);
    assert.ok(fs.existsSync(s.at('a.out')) && s.tabs.get(r.tab));
    s.jobs.force(busy.id);
    await busy.end();
    assert.deepEqual((await s.tabs.removeWithFiles(r.tab, keys)).removed, [r.tab]);
    assert.deepEqual(s.binned(), ['a.out']);
  } finally {
    s.done();
  }
});

test('when the bin can\'t be used nothing is deleted, and it says so', needsLinux, async () => {
  const s = setUp();
  try {
    const r = run(s, `${slowly('a.out')}; ${slowly('b.out')}`);
    await r.end();
    s.tabs.close(r.tab);
    // (A file where the bin's folder should be.)
    fs.writeFileSync(s.bin, 'not a folder');
    const offer = await s.tabs.files(r.tab);
    assert.match(offer.bin, /bin can't be used right now/);
    await assert.rejects(s.tabs.removeWithFiles(r.tab, keysOf(offer, 'a.out', 'b.out')), /bin can't be used right now[^]*Nothing was deleted/);
    assert.ok(fs.existsSync(s.at('a.out')) && fs.existsSync(s.at('b.out')) && s.tabs.get(r.tab));
    // On Windows: a disk without the person's own Recycle Bin folder.
    assert.throws(() => binFor(s.repo, { platform: 'win32', sid: 'S-1-5-21-1-2-3-1001', top: s.dir }), /no Recycle Bin[^]*File Explorer/);
  } finally {
    s.done();
  }
});

test('on Windows the picked files go to the Recycle Bin of their disk, with the note "Restore" needs', needsLinux, async () => {
  // (Windows' own folders, made here in a test folder standing in for the disk: Linux runs the same steps.)
  const sid = 'S-1-5-21-1-2-3-1001';
  const s = setUp();
  const recycle = path.join(s.dir, '$Recycle.Bin', sid);
  s.jobs.files.bin = { platform: 'win32', sid, top: s.dir };
  try {
    const r = run(s, `${slowly('a.out')}; ${slowly('b.csv')}`);
    await r.end();
    s.tabs.close(r.tab);
    const offer = await s.tabs.files(r.tab);
    assert.match(offer.bin, /no Recycle Bin/, 'Windows makes that folder, never Branch Space');
    await assert.rejects(s.tabs.removeWithFiles(r.tab, keysOf(offer, 'a.out')), /no Recycle Bin[^]*Nothing was deleted/);
    assert.equal(fs.existsSync(recycle), false);
    fs.mkdirSync(recycle, { recursive: true });
    const ready = await s.tabs.files(r.tab);
    assert.equal(ready.bin, null);
    const res = await s.tabs.removeWithFiles(r.tab, keysOf(ready, 'a.out'));
    assert.deepEqual([res.moved, res.removed], [[{ path: 'a.out', size: 2 }], [r.tab]]);
    const names = fs.readdirSync(recycle).sort();
    assert.equal(names.length, 2);
    assert.match(names[0], /^\$I[A-Z0-9]{6}\.out$/);
    assert.equal(names[1], `$R${names[0].slice(2)}`);
    assert.equal(fs.readFileSync(path.join(recycle, names[1]), 'utf8'), 'xx');
    const note = fs.readFileSync(path.join(recycle, names[0]));
    assert.equal(note.subarray(28, note.length - 2).toString('utf16le'), s.at('a.out'));
    assert.ok(!fs.existsSync(s.at('a.out')) && fs.existsSync(s.at('b.csv')));
  } finally {
    s.done();
  }
});

test('a file that can\'t be moved stays, is reported, and keeps the tab; the others go', { ...needsLinux, skip: needsLinux.skip || (process.getuid() === 0 && 'root may move anything') }, async () => {
  const s = setUp();
  try {
    const r = run(s, `mkdir locked; ${slowly('locked/a.out')}; ${slowly('b.out')}`);
    await r.end();
    s.tabs.close(r.tab);
    fs.chmodSync(s.at('locked'), 0o555);
    const offer = await s.tabs.files(r.tab);
    const res = await s.tabs.removeWithFiles(r.tab, keysOf(offer, 'locked/a.out', 'b.out'));
    assert.deepEqual(res, { moved: [{ path: 'b.out', size: 2 }], kept: [{ path: 'locked/a.out', why: 'locked' }], gone: 0, removed: [] });
    assert.deepEqual(fs.readdirSync(path.join(s.bin, 'Trash/info')), ['b.out.trashinfo'], 'no note left for the one that stayed');
    fs.chmodSync(s.at('locked'), 0o755);
    const again = await s.tabs.files(r.tab);
    assert.deepEqual((await s.tabs.removeWithFiles(r.tab, keysOf(again, 'locked/a.out'))).removed, [r.tab]);
    assert.deepEqual(s.binned(), ['a.out', 'b.out']);
  } finally {
    if (fs.existsSync(s.at('locked'))) fs.chmodSync(s.at('locked'), 0o755);
    s.done();
  }
});

test('files in the bin keep apart when they have the same name, and one already there is never replaced', { skip: process.platform === 'win32' && 'the Linux and Mac bins' }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-bin-')));
  try {
    const opts = { platform: 'linux', env: { XDG_DATA_HOME: path.join(dir, 'share') }, home: path.join(dir, 'home') };
    const put = (name, text, o = opts) => {
      fs.writeFileSync(path.join(dir, name), text);
      return path.basename(moveToBin(path.join(dir, name), binFor(dir, o)));
    };
    assert.deepEqual([put('out.txt', '1'), put('out.txt', '2'), put('.env', '3'), put('.env', '4')], ['out.txt', 'out.2.txt', '.env', '.env.2']);
    // (Left there by another program, without a note.)
    fs.writeFileSync(path.join(dir, 'share/Trash/files/plain'), 'theirs');
    assert.equal(put('plain', 'ours'), 'plain.2');
    assert.equal(fs.readFileSync(path.join(dir, 'share/Trash/files/plain'), 'utf8'), 'theirs');
    assert.equal(fs.existsSync(path.join(dir, 'share/Trash/info/plain.trashinfo')), false);
    const long = `${'ü'.repeat(124)}.txt`;
    assert.ok(Buffer.byteLength(`${put(long, '5')}.trashinfo`) <= 255);
    // A bin of a snap's own, which the desktop never shows, isn't used.
    const home = path.join(dir, 'home');
    assert.equal(binFor(dir, { make: false, platform: 'linux', home, env: { XDG_DATA_HOME: path.join(home, 'snap/code/1/.local/share') } }).files, path.join(home, '.local/share/Trash/files'));
    // On a Mac: the person's own bin, without notes.
    assert.equal(put('mac.txt', '6', { platform: 'darwin', home: path.join(dir, 'home') }), 'mac.txt');
    assert.equal(fs.readFileSync(path.join(dir, 'home/.Trash/mac.txt'), 'utf8'), '6');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Remove", "Remove all" and the clearing of old closed tabs never touch the files', needsLinux, async () => {
  const s = setUp();
  let keep = 40;
  s.tabs.keepClosed = () => keep;
  try {
    const all = [];
    for (const n of ['a', 'b', 'c', 'd']) {
      const r = run(s, slowly(`${n}.out`));
      await r.end();
      s.tabs.close(r.tab);
      all.push(r);
    }
    s.tabs.remove(all[0].tab);
    keep = 2;
    s.tabs.tidy();
    assert.equal(s.tabs.get(all[1].tab), null, 'cleared by itself');
    assert.equal(s.tabs.removeClosed().length, 2);
    await sleep(50);
    for (const n of ['a', 'b', 'c', 'd']) assert.ok(fs.existsSync(s.at(`${n}.out`)), n);
    assert.equal(fs.existsSync(s.bin), false);
  } finally {
    s.done();
  }
});

test('a job stopped before its program has started ends without having run', { timeout: 60000 }, async () => {
  const s = setUp();
  try {
    const r = run(s, 'echo ran > ran.txt');
    s.jobs.stop(r.id);
    assert.equal((await r.end()).status, 'stopped');
    await sleep(100);
    assert.equal(fs.existsSync(s.at('ran.txt')), false);
    const offer = await s.tabs.files(r.tab);
    assert.deepEqual([offer.made, offer.appeared, offer.runs[0].why], [[], [], null]);
  } finally {
    s.done();
  }
});
