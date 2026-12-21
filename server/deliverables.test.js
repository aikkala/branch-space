// Run with: npm test
// Files Claude makes for the person, with no branch (server/deliverables.js), with a stand-in for Claude: nothing runs before
// the person approves it, the project stays as it was, every run keeps its own files, runs can start from any earlier
// one, what happens when one fails, is stopped or is cut off by a restart, the Console's limits, and which files can be opened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { attachmentPath, attachmentsDir, saveAttachment } from './attachments.js';
import { Chats } from './chat.js';
import { ChatJobs } from './chatJobs.js';
import { ConsoleTabs, MAX_RUNS } from './consoleTabs.js';
import { Deliverables, findHelpers, folderName, whyNotFinished } from './deliverables.js';
import { git } from './git.js';
import { spawnSync } from 'node:child_process';
import { openProject } from './project.js';
import { RunDeps } from './runDeps.js';
import { Repo } from './repo.js';

const posix = process.platform !== 'win32';
const opts = { skip: !posix && 'needs a POSIX shell', timeout: 60_000 };
const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

async function until(check, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('timed out');
}

/**
 * A stand-in for the claude CLI. In a chat it answers with chat.txt. Making files, it does what `does.js` says (a module
 * body with fs, path, say(text), end(text, { isError, code }), args, input), in its scratch folder. Every start is logged.
 */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = __dirname;
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', (d) => { input += d; }).on('end', () => {
  const making = fs.existsSync('files') && fs.existsSync('project');
  const at = path.join(dir, 'runs.json');
  const runs = fs.existsSync(at) ? JSON.parse(fs.readFileSync(at, 'utf8')) : [];
  const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null;
  const session = 's' + (runs.length + 1);
  const files = making ? Object.fromEntries(fs.readdirSync('files').map((f) => [f, fs.readFileSync(path.join('files', f), 'utf8')])) : null;
  runs.push({ making, cwd: process.cwd(), resume, fork: args.includes('--fork-session'), session, input, files, work: making ? fs.readdirSync('work') : null, system: args[args.indexOf('--append-system-prompt') + 1], tools: args[args.indexOf('--allowedTools') + 1], blocked: args.includes('--disallowedTools') ? args[args.indexOf('--disallowedTools') + 1] : null, pip: process.env.PIP_REQUIRE_VIRTUALENV });
  fs.writeFileSync(at, JSON.stringify(runs));
  const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\\n');
  if (fs.existsSync(path.join(dir, 'no-resume')) && resume) { console.error('No conversation found'); process.exit(1); }
  out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-test' });
  const say = (...content) => out({ type: 'assistant', message: { content: content.map((c) => (typeof c === 'string' ? { type: 'text', text: c } : { type: 'tool_use', id: 't' + Math.random(), ...c })) } });
  const end = (text, { isError = false, code = 0 } = {}) => { out({ type: 'result', result: text, is_error: isError, session_id: session, total_cost_usd: 0.1 }); process.exitCode = code; };
  if (!making) return end(fs.existsSync(path.join(dir, 'chat.txt')) ? fs.readFileSync(path.join(dir, 'chat.txt'), 'utf8') : 'ok');
  new Function('fs', 'path', 'say', 'end', 'args', 'input', 'require', fs.readFileSync(path.join(dir, 'does.js'), 'utf8'))(fs, path, say, end, args, input, require);
});
`;

const LOOK = "say({ name: 'Read', input: { file_path: process.cwd() + '/previews/slide-01.png' } });";
/** Writes what was asked into the deck, keeps a script, makes a preview, looks at it and says so. */
const MAKES = `
  const asked = /"""\\n([\\s\\S]*?)\\n"""/.exec(input)?.[1] ?? input.split('\\n\\n')[1];
  fs.appendFileSync('files/deck.pptx', asked + '\\n');
  fs.writeFileSync('work/make.js', '// ' + asked);
  fs.writeFileSync('previews/slide-01.png', 'png');
  ${LOOK}
  end('Made it: ' + asked + '\\nCHECKED: I looked at every slide.');
`;

async function setup({ does = MAKES, ...more } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-made-')));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'numbers.csv'), 'a,1\n');
  fs.writeFileSync(path.join(repoDir, '.gitignore'), 'data/\n');
  await git(['add', '.'], { cwd: repoDir });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const t = {
    dir, repoDir, dataDir, bin, repo: new Repo(repoDir), opened: [],
    does: (code) => fs.writeFileSync(path.join(dir, 'does.js'), code),
    reply: (text) => fs.writeFileSync(path.join(dir, 'chat.txt'), text),
    runs: () => (fs.existsSync(path.join(dir, 'runs.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'runs.json'), 'utf8')) : []),
    made: (extra = {}) => new Deliverables(t.repo, dataDir, {
      bin, helpers: () => ({ office: null, pdf: null, browser: null }), binOptions: { platform: 'linux', env: { XDG_DATA_HOME: path.join(dir, 'xdg') }, home: dir },
      opener: { open: async (f) => t.opened.push(['open', f]), show: async (f) => t.opened.push(['show', f]) }, ...more, ...extra,
    }),
    /** The text of file `name` of run `n`. */
    read: (d, n, name = 'deck.pptx') => fs.readFileSync(path.join(d.folder, `Run ${n}`, name), 'utf8'),
    /** Wait for the newest run of `id` to end and be put away. */
    ended: async (made, id) => {
      await until(() => !made.isRunning(id));
      await made.settling.get(id);
      return made.get(id);
    },
    end: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
  };
  t.does(does);
  return t;
}

const OFFER = 'I can make that.\n\n```make-files\nName: Q4 deck\n\nTen slides from numbers.csv\n```';

test('nothing runs before the person presses Start on the card, and declining makes nothing; Start approves the request once', opts, async () => {
  const t = await setup();
  try {
    const made = t.made();
    const chats = new Chats(t.repo, t.dataDir, { bin: t.bin, made });
    const settle = (b) => until(() => chats.viewOf(b).status === 'idle');
    const cards = () => chats.viewOf('main').messages.filter((m) => m.role === 'files');
    t.reply(OFFER);
    await chats.send('Make me a deck', 'main', { defaultBranch: 'main' });
    await settle('main');
    const [card] = cards();
    assert.equal(card.status, 'asking');
    assert.equal(card.name, 'Q4 deck');
    assert.equal(card.prompt, 'Ten slides from numbers.csv');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(t.runs().filter((r) => r.making).length, 0, 'no Claude was started for it');
    assert.equal(made.list().length, 0);
    assert.ok(!fs.existsSync(path.join(t.dataDir, 'made')), 'nor any folder made');
    // (The chat's own Claude stays read-only.)
    assert.ok(!t.runs()[0].tools.includes('Bash') && !t.runs()[0].tools.includes('Write'));

    await chats.declineFiles('main', card.id);
    assert.equal(cards()[0].status, 'declined');
    await assert.rejects(chats.startFiles('main', card.id), /already dealt with/);
    await chats.send('Try again', 'main', { defaultBranch: 'main' });
    await settle('main');
    assert.match(t.runs().at(-1).input, /chose not to have these made: "Q4 deck"/);
    assert.equal(made.list().length, 0);

    const again = cards()[1];
    await chats.startFiles('main', again.id);
    await assert.rejects(chats.startFiles('main', again.id), /already dealt with/, 'one press, one run');
    const [d] = made.list();
    assert.equal(cards()[1].made, d.id);
    const done = await t.ended(made, d.id);
    assert.equal(done.runs.length, 1);
    assert.equal(done.runs[0].status, 'done');
    const run = t.runs().find((r) => r.making);
    assert.match(run.tools, /Bash/);
    assert.match(run.tools, /Write/);
    assert.equal(run.blocked, 'ScheduleWakeup,CronCreate,CronDelete,Monitor', 'no timer or watcher keeps Claude open after the files are made');
    assert.equal(run.pip, '1', 'pip can\'t install into the person\'s own Python');

    // Asked for in the chat: Claude is told its number, and a change is a card of its own, then run 2 of the same files.
    t.reply('Sure.\n\n```make-files\nChange: 1\n\nMake it shorter\n```');
    await chats.send('Shorter please', 'main', { defaultBranch: 'main' });
    await settle('main');
    assert.match(t.runs().at(-1).input, /1\. "Q4 deck" \(in this chat, from branch `main`\)/);
    assert.equal(made.get(d.id).runs.length, 1, 'still waits for Start');
    await chats.startFiles('main', cards()[2].id);
    const two = await t.ended(made, d.id);
    assert.equal(made.list().length, 1);
    assert.deepEqual(two.runs.map((r) => [r.n, r.request, r.from, r.by]), [[1, 'Ten slides from numbers.csv', null, 'chat'], [2, 'Make it shorter', 1, 'chat']]);

    // One that isn't there, or a run without files, makes a card that says so and can't be started.
    const none = chats.filesMessage('main', { name: '', prompt: 'x', change: 9 });
    assert.equal(none.status, 'failed');
    assert.match(chats.filesMessage('main', { name: '', prompt: 'x', change: 1, fromRun: 7 }).error, /run 7/);
  } finally {
    t.end();
  }
});

test('the project stays exactly as it was, whatever Claude does in its copy: no branch, commit, change or worktree', opts, async () => {
  const t = await setup({
    does: `
    const git = (...a) => require('node:child_process').execFileSync('git', ['-c', 'user.name=C', '-c', 'user.email=c@example.com', ...a], { cwd: 'project', encoding: 'utf8' });
    fs.writeFileSync('work/seen.txt', fs.readFileSync('project/numbers.csv', 'utf8') + fs.readFileSync('project/data/big.txt', 'utf8'));
    fs.writeFileSync('project/numbers.csv', 'changed');
    fs.writeFileSync('project/data/big.txt', 'changed');
    git('checkout', '-q', '-b', 'sneaky'); git('commit', '-qam', 'oops'); git('tag', 'v9'); git('update-ref', 'refs/heads/main', 'HEAD');
    fs.writeFileSync('work/remotes.txt', git('remote'));
    fs.copyFileSync('work/seen.txt', 'files/report.txt');
    end('Made a report.\\nNOT-CHECKED: there is nothing to see in a text file.');`,
  });
  try {
    fs.mkdirSync(path.join(t.repoDir, 'data'));
    fs.writeFileSync(path.join(t.repoDir, 'data/big.txt'), 'real data\n');
    // (A folder the person shares with branch copies by a link: here it is copied, so the real one can't be written to.)
    fs.writeFileSync(path.join(t.dataDir, 'bring-along.json'), JSON.stringify({ items: [{ path: 'data', mode: 'share' }] }));
    fs.writeFileSync(path.join(t.repoDir, 'unsaved.txt'), 'mine');
    const state = async () => {
      const ask = async (...a) => (await git(a, { cwd: t.repoDir })).stdout;
      return [await ask('for-each-ref'), await ask('rev-parse', 'HEAD'), await ask('status', '--porcelain'), await ask('worktree', 'list'), await ask('stash', 'list')].join('\n---\n');
    };
    const before = await state();
    const made = t.made();
    const d = made.create({ name: 'Report', prompt: 'A report', branch: 'main' });
    const done = await t.ended(made, d.id);
    assert.equal(done.runs[0].status, 'done', done.runs[0].error);
    assert.equal(t.read(d, 1, 'report.txt'), 'a,1\nreal data\n', 'it could read and use the copy');
    assert.equal(await state(), before);
    assert.equal(fs.readFileSync(path.join(t.repoDir, 'numbers.csv'), 'utf8'), 'a,1\n');
    assert.equal(fs.readFileSync(path.join(t.repoDir, 'data/big.txt'), 'utf8'), 'real data\n');
    const kept = path.join(t.dataDir, 'made/kept', d.id, 'run-1/work');
    assert.equal(fs.readFileSync(path.join(kept, 'remotes.txt'), 'utf8'), '', 'the copy has no way back to the project');
    const [run] = t.runs();
    assert.ok(!run.cwd.startsWith(t.repoDir) && run.cwd.startsWith(path.join(t.dataDir, 'made')));
    assert.ok(!fs.existsSync(run.cwd), 'the scratch folder is tidied up');
    assert.ok(!d.folder.startsWith(t.repoDir));
    assert.equal(done.runs[0].notChecked, 'there is nothing to see in a text file.');
  } finally {
    t.end();
  }
});

test('every run keeps its own files; a run starts from the latest, or from the one picked, and goes on from that run\'s conversation', opts, async () => {
  const t = await setup();
  try {
    const made = t.made();
    const { id } = made.create({ name: 'Deck', prompt: 'one', branch: 'main' });
    await t.ended(made, id);
    made.change(id, { request: 'two' });
    assert.throws(() => made.change(id, { request: 'meanwhile' }), /still working/, 'one run at a time');
    assert.throws(() => made.retry(id, 1), /still working/);
    await t.ended(made, id);
    made.change(id, { request: 'three' });
    const d = await t.ended(made, id);
    assert.deepEqual([1, 2, 3].map((n) => t.read(d, n)), ['one\n', 'one\ntwo\n', 'one\ntwo\nthree\n']);

    // "Go back to run 1 and only …": its files, its conversation (a copy of it), and what it kept.
    made.change(id, { request: 'four', from: 1 });
    const back = await t.ended(made, id);
    assert.equal(t.read(back, 4), 'one\nfour\n');
    assert.deepEqual([1, 2, 3].map((n) => t.read(d, n)), ['one\n', 'one\ntwo\n', 'one\ntwo\nthree\n'], 'the earlier ones are untouched');
    const runs = t.runs();
    assert.deepEqual(runs.map((r) => [r.resume, r.fork]), [[null, false], ['s1', true], ['s2', true], ['s1', true]]);
    assert.equal(new Set(runs.map((r) => r.cwd)).size, 1, 'the same folder, or Claude wouldn\'t find its conversation');
    assert.deepEqual(runs[3].files, { 'deck.pptx': 'one\n' });
    assert.deepEqual(runs[3].work, ['make.js']);
    assert.match(runs[3].input, /went back to run 1 on purpose/);
    assert.deepEqual(back.runs.map((r) => [r.n, r.from, r.resumed]), [[1, null, undefined], [2, 1, true], [3, 2, true], [4, 1, true]]);
    assert.throws(() => made.change(id, { request: 'x', from: 8 }), /no run 8/);
    assert.throws(() => made.change(id, { request: '  ' }), /Write what/);

    // The conversation can't be opened any more: a fresh one is told what led here, and the files are still its start.
    fs.writeFileSync(path.join(t.dir, 'no-resume'), '');
    made.change(id, { request: 'five', from: 2 });
    const fresh = await t.ended(made, id);
    assert.equal(fresh.runs[4].status, 'done', fresh.runs[4].error);
    assert.equal(fresh.runs[4].resumed, false);
    const last = t.runs().at(-1);
    assert.equal(last.resume, null);
    assert.match(last.input, /Run 1, asked for:\n"""\none\n"""[\s\S]*Run 2, asked for:\n"""\ntwo\n"""/);
    assert.doesNotMatch(last.input, /three/);
    assert.deepEqual(last.files, { 'deck.pptx': 'one\ntwo\n' });
  } finally {
    t.end();
  }
});

test('files attached to a change go to Claude with it, stay readable in later runs, and are named again to a fresh conversation', opts, async () => {
  // (The stand-in also keeps what it was started with, to see which folders it may read.)
  const t = await setup({ does: `fs.writeFileSync('work/args.json', JSON.stringify(args));${MAKES}` });
  try {
    const made = t.made();
    const addedDirs = () => {
      const kept = JSON.parse(fs.readFileSync(path.join(made.kept(made.items.get(id), made.get(id).runs.length), 'work', 'args.json'), 'utf8'));
      return kept.filter((_, i) => kept[i - 1] === '--add-dir');
    };
    const { id } = made.create({ name: 'Deck', prompt: 'one', branch: 'main' });
    await t.ended(made, id);
    assert.deepEqual(addedDirs(), []);

    const logo = saveAttachment(t.dataDir, { name: 'logo.png', type: 'image/png', data: Buffer.from('png') });
    made.change(id, { request: 'use this logo', attachments: [logo] });
    const d = await t.ended(made, id);
    assert.deepEqual(d.runs[1].attachments, [logo]);
    assert.ok(t.runs().at(-1).input.includes(attachmentPath(t.dataDir, logo)));
    assert.deepEqual(addedDirs(), [attachmentsDir(t.dataDir)]);

    // The conversation goes on, so Claude knows the file already: it only has to be able to read it again.
    made.change(id, { request: 'make the logo bigger' });
    await t.ended(made, id);
    assert.ok(!t.runs().at(-1).input.includes('logo.png'));
    assert.deepEqual(addedDirs(), [attachmentsDir(t.dataDir)]);

    fs.writeFileSync(path.join(t.dir, 'no-resume'), '');
    made.change(id, { request: 'move it left' });
    await t.ended(made, id);
    assert.match(t.runs().at(-1).input, /attached these files to earlier requests/);
    assert.ok(t.runs().at(-1).input.includes(attachmentPath(t.dataDir, logo)));
  } finally {
    t.end();
  }
});

test('a run that fails or is stopped says why, leaves earlier files alone, and "Try again" carries on from what it had', opts, async () => {
  const t = await setup();
  try {
    const made = t.made();
    const { id } = made.create({ name: 'Deck', prompt: 'one', branch: 'main' });
    await t.ended(made, id);

    const half = "fs.writeFileSync('files/deck.pptx', 'half'); fs.writeFileSync('work/notes.txt', 'so far'); say('Half way');";
    t.does(`${half} end("You've hit your usage limit · resets 11pm", { isError: true, code: 1 });`);
    made.change(id, { request: 'two' });
    let d = await t.ended(made, id);
    assert.equal(d.runs[1].status, 'failed');
    assert.match(d.runs[1].error, /usage limit is used up/);
    assert.ok(d.runs[1].limit.resetsAt > Date.now());
    assert.deepEqual(d.runs[1].files, []);
    assert.ok(!fs.existsSync(path.join(d.folder, 'Run 2')), 'half a deck isn\'t handed over');
    assert.equal(t.read(d, 1), 'one\n');

    t.does(`${half} setInterval(() => {}, 1000);`);
    made.retry(id, 2);
    await until(() => made.get(id).runs[2].activity === 'Half way');
    assert.deepEqual(t.runs().at(-1).files, { 'deck.pptx': 'half' });
    assert.deepEqual(t.runs().at(-1).work.sort(), ['make.js', 'notes.txt']);
    assert.match(t.runs().at(-1).input, /the usage limit was used up/);
    made.stop(id);
    d = await t.ended(made, id);
    assert.equal(d.runs[2].status, 'stopped');
    assert.match(d.runs[2].error, /You stopped/);
    assert.equal(d.runs[2].retryOf, 2);

    // A change without saying from where starts from the latest *finished* run.
    t.does(MAKES);
    made.change(id, { request: 'three' });
    d = await t.ended(made, id);
    assert.equal(d.runs[3].from, 1);
    assert.equal(t.read(d, 4), 'one\nthree\n');
    assert.throws(() => made.change(id, { request: 'x', from: 2 }), /Run 2 has no finished files/);
    assert.throws(() => made.retry(id, 1), /finished/);

    // Ended without a file, because something is missing: it says what is needed.
    t.does("end('I could not make it.\\nNEEDS: A font file from you.');");
    made.change(id, { request: 'four' });
    d = await t.ended(made, id);
    assert.equal(d.runs[4].status, 'failed');
    assert.equal(d.runs[4].needs, 'A font file from you.');
    assert.match(d.runs[4].error, /missing/);
    assert.ok(!fs.existsSync(path.join(d.folder, 'Run 5')), 'the files it started from aren\'t passed off as a result');
    // Ended without a file at all, or without changing anything: said too.
    t.does("fs.rmSync('files/deck.pptx'); end('Hm.');");
    made.change(id, { request: 'five' });
    assert.match((await t.ended(made, id)).runs[5].error, /without making a file/);
    t.does("end('Nothing to change.\\nNOT-CHECKED: no need');");
    made.change(id, { request: 'six' });
    assert.deepEqual((await t.ended(made, id)).runs[6].problems, ['Nothing in the files is different from run 4.']);
    assert.equal(t.read(d, 4), 'one\nthree\n');
  } finally {
    t.end();
  }
});

test('stopping while the copy is still being made works too, and why a run didn\'t finish is told plainly', opts, async () => {
  const t = await setup();
  try {
    const made = t.made();
    const { id } = made.create({ name: 'Deck', prompt: 'one', branch: 'main' });
    made.stop(id);
    const d = await t.ended(made, id);
    assert.equal(d.runs[0].status, 'stopped');
    assert.equal(t.runs().length, 0);
    assert.match(whyNotFinished('API Error: 529 overloaded_error').error, /too busy/);
    assert.equal(whyNotFinished('API Error: 529 overloaded_error').limit, null);
    assert.equal(whyNotFinished("You've reached your Opus weekly limit").limit.model, 'opus');
    assert.match(whyNotFinished('', { exitCode: 3 }).error, /exit code 3/);
    const broken = t.made({ bin: path.join(t.dir, 'not-there') });
    const other = broken.create({ name: 'Deck', prompt: 'one', branch: 'main' });
    assert.match((await t.ended(broken, other.id)).runs[0].error, /couldn't be started on this computer/);
  } finally {
    t.end();
  }
});

test('finished files survive a restart of the app; a run it cut off says so and can be tried again', opts, async () => {
  const t = await setup();
  try {
    const first = t.made();
    const { id } = first.create({ name: 'Deck', prompt: 'one', branch: 'main', chat: { id: 'c1', branch: 'main' } });
    await t.ended(first, id);
    t.does("fs.writeFileSync('files/deck.pptx', 'half'); fs.writeFileSync('work/notes.txt', 'x'); say('Half way'); setInterval(() => {}, 1000);");
    first.change(id, { request: 'two' });
    await until(() => first.get(id).runs[1].activity === 'Half way');
    const { pid } = first.items.get(id).runs[1];
    first.removeAllListeners();

    // The app comes back (the old one is simply gone, its Claude still at it).
    const made = t.made();
    const d = made.get(id);
    assert.deepEqual(d.runs.map((r) => r.status), ['done', 'interrupted']);
    assert.match(d.runs[1].error, /closed or restarted/);
    assert.equal(made.isRunning(id), false);
    assert.equal(t.read(d, 1), 'one\n');
    assert.equal(made.fileOf(id, 1, 'deck.pptx'), path.join(d.folder, 'Run 1', 'deck.pptx'));
    await until(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    });
    await made.settling.get(id);
    await until(() => !first.isRunning(id)); // (so the old one is out of the way of the new in this test)
    t.does(MAKES);
    fs.mkdirSync(path.join(t.dataDir, 'made/kept', id, 'run-2/files'), { recursive: true });
    fs.writeFileSync(path.join(t.dataDir, 'made/kept', id, 'run-2/files/deck.pptx'), 'half\n');
    made.retry(id, 2);
    const after = await t.ended(made, id);
    assert.equal(after.runs[2].status, 'done', after.runs[2].error);
    assert.equal(t.read(after, 3), 'half\ntwo\n');
    assert.match(t.runs().at(-1).input, /the app was closed/);
    assert.deepEqual(t.made().get(id).runs.map((r) => r.status), ['done', 'interrupted', 'done']);
  } finally {
    t.end();
  }
});

test('in the Console: later runs go in the same tab, and no limit ever drops a run or a closed tab with finished files', opts, async () => {
  const t = await setup();
  try {
    const made = t.made();
    const jobs = new ChatJobs(t.dataDir, { pty: false });
    const tabs = new ConsoleTabs(t.dataDir, jobs, { made, keepClosed: () => 0 });
    const { id } = made.create({ name: 'Deck', prompt: 'one', branch: 'main' });
    const tab = tabs.openMade(id);
    assert.equal(tab.made, id);
    assert.equal(tab.name, 'Deck');
    assert.equal(made.get(id).tab, tab.id);
    assert.throws(() => tabs.close(tab.id), /still running/);
    await t.ended(made, id);
    assert.equal(tabs.openMade(id).id, tab.id, 'one tab each');

    // (Many runs: most put on the record by hand, as making them all would take long.)
    const d = made.items.get(id);
    for (let n = 2; n <= MAX_RUNS + 5; n++) {
      fs.cpSync(path.join(t.dataDir, 'made/files', d.folder, 'Run 1'), path.join(t.dataDir, 'made/files', d.folder, `Run ${n}`), { recursive: true });
      d.runs.push({ ...d.runs[0], n, from: n - 1 });
    }
    tabs.close(tab.id);
    tabs.tidy();
    assert.equal(tabs.get(tab.id)?.closed, true, 'closed, over the limit of closed tabs, and still there');
    made.change(id, { request: 'more' });
    assert.equal(tabs.get(tab.id).closed, false, 'a new run opens its tab again');
    await t.ended(made, id);
    const runs = tabs.get(tab.id).runs;
    assert.equal(runs.length, MAX_RUNS + 6);
    assert.equal(runs[0], `${id}:1`);
    assert.ok(fs.existsSync(made.fileOf(id, 1, 'deck.pptx')));

    tabs.close(tab.id);
    assert.deepEqual(tabs.removeClosed(), [], '"Remove all" leaves it');
    assert.throws(() => tabs.remove(tab.id), /asked about them/);
    tabs.drop(tab.id);
    assert.ok(tabs.get(tab.id));
    // After a restart too.
    const again = t.made();
    const kept = new ConsoleTabs(t.dataDir, new ChatJobs(t.dataDir, { pty: false }), { made: again, keepClosed: () => 0 });
    kept.tidy();
    assert.equal(kept.get(tab.id).runs.length, MAX_RUNS + 6);
  } finally {
    t.end();
  }
});

test('files are only opened, shown or sent when they are on the run\'s own record, and really there', opts, async () => {
  const t = await setup({
    does: `fs.mkdirSync('files/charts'); fs.writeFileSync('files/charts/a.png', 'png'); fs.writeFileSync('files/deck.pptx', 'deck');
      fs.symlinkSync('/etc/hostname', 'files/out.txt'); fs.writeFileSync('work/source.txt', 'inside'); fs.symlinkSync(process.cwd() + '/work/source.txt', 'files/in.txt');
      fs.writeFileSync('previews/slide-01.png', 'png'); fs.writeFileSync('previews/page.html', '<script>'); ${LOOK} end('Done.\\nCHECKED: yes');`,
  });
  try {
    const made = t.made();
    const { id } = made.create({ name: 'Deck', prompt: 'one', branch: 'main' });
    const d = await t.ended(made, id);
    assert.deepEqual(d.runs[0].files.map((f) => [f.path, f.kind]), [['charts/a.png', 'image'], ['deck.pptx', 'slides'], ['in.txt', 'text']], 'a link out of the scratch folder isn\'t handed over');
    assert.equal(t.read(d, 1, 'in.txt'), 'inside');
    assert.deepEqual(d.runs[0].previews, ['slide-01.png']);

    const run = path.join(d.folder, 'Run 1');
    await made.open(id, 1, 'deck.pptx');
    await made.show(id, 1, 'charts/a.png');
    assert.deepEqual(t.opened, [['open', path.join(run, 'deck.pptx')], ['show', path.join(run, 'charts', 'a.png')]]);

    fs.writeFileSync(path.join(run, 'added.txt'), 'put there later');
    for (const name of ['added.txt', '../../../made-files.json', '/etc/hostname', './deck.pptx', 'charts', '', null, 7]) {
      assert.equal(made.fileOf(id, 1, name), null, String(name));
      await assert.rejects(made.open(id, 1, name), /isn't there any more/);
    }
    await assert.rejects(made.open(id, 2, 'deck.pptx'), /no run 2/);
    await assert.rejects(made.open('other', 1, 'deck.pptx'), /removed/);
    assert.equal(made.previewOf(id, 1, 'page.html'), null);
    assert.equal(made.previewOf(id, 1, '../run-1/slide-01.png'), null);
    assert.ok(made.previewOf(id, 1, 'slide-01.png'));
    // On the record, but now a link to somewhere else (or reached through one): no.
    fs.rmSync(path.join(run, 'deck.pptx'));
    fs.symlinkSync('/etc/hostname', path.join(run, 'deck.pptx'));
    fs.renameSync(path.join(run, 'charts'), path.join(t.dir, 'elsewhere'));
    fs.symlinkSync(path.join(t.dir, 'elsewhere'), path.join(run, 'charts'));
    assert.equal(made.fileOf(id, 1, 'deck.pptx'), null);
    assert.equal(made.fileOf(id, 1, 'charts/a.png'), null);
    assert.equal(t.opened.length, 2);
  } finally {
    t.end();
  }
});

test('whether Claude looked at the result is never said better than it was', opts, async () => {
  const t = await setup({ does: "fs.writeFileSync('files/deck.pptx', 'x'); end('Done.\\nCHECKED: looks great');" });
  try {
    const made = t.made({ helpers: undefined });
    const { id } = made.create({ name: 'Deck', prompt: 'one', branch: 'main' });
    let r = (await t.ended(made, id)).runs[0];
    assert.equal(r.checked, undefined);
    assert.match(r.notChecked, /didn't see it open a picture/);
    t.does("fs.writeFileSync('files/deck.pptx', 'y'); end('Done.');");
    made.change(id, { request: 'two' });
    r = (await t.ended(made, id)).runs[1];
    assert.match(r.notChecked, /didn't say whether/);
    t.does("fs.writeFileSync('files/deck.pptx', 'z'); end('Done.\\nNOT-CHECKED: LibreOffice is missing\\nKNOWN-PROBLEM: Slide 2 is crowded');");
    made.change(id, { request: 'three' });
    r = (await t.ended(made, id)).runs[2];
    assert.equal(r.notChecked, 'LibreOffice is missing');
    assert.deepEqual(r.problems, ['Slide 2 is crowded']);
    assert.equal(r.summary, 'Done.');
    fs.writeFileSync(path.join(t.dir, 'pdftoppm'), '');
    assert.equal(findHelpers({ PATH: t.dir }).pdf, path.join(t.dir, 'pdftoppm'));
  } finally {
    t.end();
  }
});

test('removing one for good: the ticked files go to the bin, the others stay on the computer, the rest of it goes', opts, async () => {
  const t = await setup();
  try {
    const made = t.made();
    const jobs = new ChatJobs(t.dataDir, { pty: false });
    const tabs = new ConsoleTabs(t.dataDir, jobs, { made });
    const { id } = made.create({ name: 'Q4 "deck"', prompt: 'one', branch: 'main' });
    await t.ended(made, id);
    made.change(id, { request: 'two' });
    const d = await t.ended(made, id);
    // The person worked on the first one since.
    fs.writeFileSync(path.join(d.folder, 'Run 1/deck.pptx'), 'edited by hand');
    const offer = await made.offer(id);
    assert.deepEqual(offer.made.map((f) => f.key), ['2:deck.pptx']);
    assert.deepEqual(offer.appeared.map((f) => f.key), ['1:deck.pptx'], 'changed since, so not ticked by itself');
    assert.equal(offer.bin, null);

    const tab = tabs.openMade(id);
    await assert.rejects(tabs.removeWithFiles(tab.id, []), /Close this tab first/);
    tabs.close(tab.id);
    assert.deepEqual(await tabs.files(tab.id), offer);
    await assert.rejects(tabs.removeWithFiles(tab.id, ['../x']), /Nothing was deleted/);
    assert.ok(made.get(id));
    const res = await tabs.removeWithFiles(tab.id, ['2:deck.pptx']);
    assert.deepEqual(res.removed, [tab.id]);
    assert.deepEqual(res.moved, [{ path: 'deck.pptx', size: 8 }]);
    assert.equal(res.left, 1);
    assert.equal(fs.readFileSync(path.join(t.dir, 'xdg/Trash/files/deck.pptx'), 'utf8'), 'one\ntwo\n');
    assert.equal(fs.readFileSync(path.join(d.folder, 'Run 1/deck.pptx'), 'utf8'), 'edited by hand');
    assert.ok(!fs.existsSync(path.join(d.folder, 'Run 2')));
    assert.equal(made.get(id), null);
    assert.equal(tabs.get(tab.id), null);
    for (const part of ['kept', 'previews', 'scratch']) assert.ok(!fs.existsSync(path.join(t.dataDir, 'made', part, id)), part);
    assert.equal(folderName('  Q4: "deck" / plan ', 'm-1-abc'), 'Q4-deck-plan-abc');
    assert.equal(folderName('../..', 'm-1-abc'), 'files-abc');
  } finally {
    t.end();
  }
});

test('finished files aren\'t lost with their chat: however it goes, they move to the Console', opts, async () => {
  const t = await setup();
  try {
    const made = t.made();
    const chats = new Chats(t.repo, t.dataDir, { bin: t.bin, made });
    const start = async (extra = '') => {
      t.reply(OFFER + extra);
      await chats.send('Make me a deck', 'main', { defaultBranch: 'main' });
      await until(() => chats.viewOf('main').status === 'idle');
      await chats.startFiles('main', chats.viewOf('main').messages.at(-1).id);
      return made.list().at(-1);
    };
    const d = await start();
    await t.ended(made, d.id);
    // Closed with "New chat": it stays with its chat.
    chats.reset('main');
    assert.equal(made.get(d.id).tab, null);
    // Removed for good: it is a closed Console tab, with its files.
    chats.removeClosed(chats.archiveView()[0].id);
    const tab = chats.console.get(made.get(d.id).tab);
    assert.equal(tab.closed, true);
    assert.ok(made.fileOf(d.id, 1, 'deck.pptx'));

    // One still being made: removing its chat asks first, and stopping it leaves nothing behind.
    t.does("say('Half way'); setInterval(() => {}, 1000);");
    const going = await start();
    await until(() => made.get(going.id).runs[0].activity === 'Half way');
    await assert.rejects(chats.closeChat('main'), /still running/);
    await chats.closeChat('main', { stop: true });
    await until(() => made.get(going.id) === null);
    assert.equal(chats.console.list().length, 1);
    // One in the Console stays there when its branch is removed, with its chat.
    t.does(MAKES);
    const there = await start();
    assert.equal(there.tab, null);
    chats.console.openMade(there.id);
    await t.ended(made, there.id);
    chats.forget('main');
    assert.ok(made.fileOf(there.id, 1, 'deck.pptx'));
  } finally {
    t.end();
  }
});

test('through the app\'s own routes: start, the result, files by the record only, a change and removing', opts, async () => {
  const t = await setup();
  const saved = { ...process.env };
  let project;
  let server;
  try {
    Object.assign(process.env, { CLAUDE_BIN: t.bin, XDG_DATA_HOME: path.join(t.dir, 'xdg') });
    project = await openProject(t.repoDir, { dataDir: t.dataDir, checkEvidenceAfterJobs: false, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0, downloadSeconds: 0, log: { log() {}, error() {}, warn() {} } });
    const app = express();
    app.use(express.json());
    app.use(project.router);
    server = http.createServer(app).listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (url, body) => {
      const res = await fetch(base + url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
      return { status: res.status, body: await res.json() };
    };
    t.reply(OFFER.replace('Name: Q4 deck', 'Name: Q4 deck\nConsole: yes'));
    await call('/chat', { branch: 'main', text: 'Make me a deck' });
    const chat = await until(async () => {
      const { body } = await call('/state');
      return body.chats.main?.status === 'idle' && body.chats.main;
    });
    const started = await call('/chat/files/start', { branch: 'main', id: chat.messages.at(-1).id });
    assert.equal(started.body.chat.messages.at(-1).status, 'started');
    const id = started.body.chat.messages.at(-1).made;
    assert.equal(project.busyCount(), 1, 'it counts as Claude being at work (an update waits for it)');
    await t.ended(project.made, id);
    const state = (await call('/state')).body;
    assert.equal(state.made[0].runs[0].status, 'done');
    assert.equal(state.made[0].runs[0].sessionId, undefined);
    assert.equal(state.consoleTabs[0].made, id, 'straight to the Console, as asked');
    assert.deepEqual(state.branches.map((b) => b.name), ['main']);

    const file = await fetch(`${base}/made/${id}/runs/1/files/deck.pptx`);
    assert.equal(await file.text(), 'Ten slides from numbers.csv\n');
    assert.match(file.headers.get('content-disposition'), /^attachment/);
    assert.equal((await fetch(`${base}/made/${id}/runs/1/previews/slide-01.png`)).status, 200);
    for (const bad of [`runs/1/files/..%2F..%2F..%2Fmade-files.json`, 'runs/1/files/nope.pptx', 'runs/2/files/deck.pptx', 'runs/1/previews/..%2Fslide-01.png']) {
      assert.equal((await fetch(`${base}/made/${id}/${bad}`)).status, 404, bad);
    }
    assert.ok((await call(`/made/${id}/open`, { run: 1, file: '../../x' })).status >= 400);
    assert.ok((await call(`/made/${id}/runs/1/steps`)).body.steps.length > 0);

    const sent = await fetch(`${base}/attachments?name=table.csv&type=text%2Fcsv`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: 'a,2\n' });
    const { attachment } = await sent.json();
    // (A file the app doesn't keep is left out, whatever the page says about it.)
    await call(`/made/${id}/change`, { request: 'Shorter', from: 1, attachments: [attachment, { id: '0123456789abcdef', name: 'nope' }] });
    const d = await t.ended(project.made, id);
    assert.equal(d.runs[1].by, 'person');
    assert.deepEqual(d.runs[1].attachments, [attachment]);
    assert.ok(t.runs().at(-1).input.includes(attachmentPath(t.dataDir, attachment)));
    await call(`/console/tabs/${state.consoleTabs[0].id}/close`, {});
    const gone = await call(`/console/tabs/${state.consoleTabs[0].id}/remove`, {});
    assert.deepEqual(gone.body.removed, [state.consoleTabs[0].id]);
    assert.equal(gone.body.left, 2);
    assert.equal(t.read(d, 2), 'Ten slides from numbers.csv\nShorter\n', 'not picked, so it stays');
    assert.deepEqual((await call('/state')).body.made, []);
  } finally {
    server?.close();
    project?.close();
    for (const k of ['CLAUDE_BIN', 'XDG_DATA_HOME']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    t.end();
  }
});

// --- The copy's own code, when the project is installed editable from the person's folder (see ownImports.js) ----

const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);

test('files are made from the copy\'s own code, not the package installed from the project folder', { ...opts, skip: (!posix || !python) && 'needs Python' }, async () => {
  // Claude runs the project's code the way the person would: plain `python`, in the copy.
  const t = await setup({
    does: `const r = require('node:child_process').spawnSync('python', ['-c', 'import mypkg; print(mypkg.VERSION)'], { cwd: 'project', encoding: 'utf8' });
      fs.writeFileSync('files/version.txt', r.stdout + r.stderr);
      end('Done.');`,
  });
  try {
    // The person's folder has version 1 installed editable (src layout) into their venv; the branch has version 2.
    const src = path.join(t.repoDir, 'src', 'mypkg');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, '__init__.py'), 'VERSION = 1\n');
    await git(['add', '.'], { cwd: t.repoDir });
    await git([...ID, 'commit', '-q', '-m', 'v1'], { cwd: t.repoDir });
    await git(['checkout', '-q', '-b', 'two'], { cwd: t.repoDir });
    fs.writeFileSync(path.join(src, '__init__.py'), 'VERSION = 2\n');
    await git([...ID, 'commit', '-q', '-am', 'v2'], { cwd: t.repoDir });
    await git(['checkout', '-q', 'main'], { cwd: t.repoDir });
    const prefix = path.join(t.dir, 'venv');
    assert.equal(spawnSync(python, ['-m', 'venv', '--without-pip', prefix]).status, 0);
    const site = spawnSync(path.join(prefix, 'bin', 'python'), ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(site, '__editable__.mypkg-0.1.pth'), `${path.join(t.repoDir, 'src')}\n`);
    const env = { kind: 'venv', folder: prefix, prefix, python: path.join(prefix, 'bin', 'python'), found: true };

    const made = t.made({ projectEnv: () => env });
    const { id } = made.create({ name: 'Version', prompt: 'which version', branch: 'two' });
    const d = await t.ended(made, id);
    assert.equal(d.runs[0].status, 'done', d.runs[0].problem);
    assert.equal(t.read(d, 1, 'version.txt').trim(), '2', 'the branch\'s own package, not the project folder\'s');
    // Claude is told how, and not to undo it.
    const system = t.runs().at(-1).system;
    assert.match(system, /PYTHONPATH puts this branch's copy first \(`[^`]*project\/src`\)/);
    assert.match(system, /Don't unset or replace PYTHONPATH/);
    assert.equal(t.runs().at(-1).pip, '1');
  } finally {
    t.end();
  }
});

test('a run carries the code warning so the files card can show it', opts, async () => {
  const t = await setup({ does: "end('Done.');" });
  try {
    const made = t.made();
    made.importsOf = () => ({ roots: [], warning: 'Python may load the project folder\'s code.', names: [] });
    const { id } = made.create({ name: 'W', prompt: 'x' });
    const d = await t.ended(made, id);
    assert.equal(d.runs[0].codeWarning, 'Python may load the project folder\'s code.');
  } finally {
    t.end();
  }
});

test('the scratch copy\'s relative path dependencies (../lib) lead where they lead from the project folder, as in a branch\'s copy, and Claude is told', opts, async () => {
  // Claude runs the project's code there: whatever Go would read for ../lib comes from GOFLAGS' private go.mod.
  const t = await setup({
    does: `const m = /-modfile=(\\S+)/.exec(process.env.GOFLAGS ?? '');
      fs.writeFileSync('files/go.txt', m ? fs.readFileSync(m[1], 'utf8') : 'no GOFLAGS');
      end('Done.');`,
  });
  try {
    const lib = path.join(t.dir, 'lib');
    fs.mkdirSync(lib);
    fs.writeFileSync(path.join(lib, 'go.mod'), 'module example.com/lib\n\ngo 1.21\n');
    fs.writeFileSync(path.join(t.repoDir, 'go.mod'), 'module example.com/app\n\ngo 1.21\n\nrequire example.com/lib v0.0.0\n\nreplace example.com/lib => ../lib\n');
    await git(['add', '.'], { cwd: t.repoDir });
    await git([...ID, 'commit', '-q', '-m', 'go'], { cwd: t.repoDir });
    const runDeps = new RunDeps(t.dataDir, { projectPath: t.repoDir, baseEnv: { ...process.env, GOFLAGS: '', GOWORK: '' } });
    const made = t.made({ runDeps });
    const { id } = made.create({ name: 'Go', prompt: 'run it', branch: 'main' });
    const d = await t.ended(made, id);
    assert.equal(d.runs[0].status, 'done', d.runs[0].problem);
    assert.ok(t.read(d, 1, 'go.txt').includes(`replace example.com/lib => ${lib}\n`), t.read(d, 1, 'go.txt'));
    assert.match(t.runs().at(-1).system, /relative path dependencies are pointed where they lead from the project folder: go\.mod replaces example\.com\/lib with \.\.\/lib/);
    assert.deepEqual(made.inUse(), [], 'nothing held once the run ended');
  } finally {
    t.end();
  }
});
