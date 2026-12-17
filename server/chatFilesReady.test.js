// Run with: npm test
// When files Claude makes for the person are finished (or couldn't be), Claude writes a short note in the chat by itself
// (see Chats.noteFiles and Chats.replyByItself): once, also when it was replying meanwhile or the branch is being built,
// and not when the person stopped it, the usage limit is used up, or they work on it in the Console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Chats } from './chat.js';
import { Deliverables } from './deliverables.js';
import { git } from './git.js';
import { filesEndedText } from './makeFiles.js';
import { Repo } from './repo.js';

const opts = { skip: process.platform === 'win32' && 'needs a POSIX shell', timeout: 60_000 };
const GATHER = 150;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, what = 'it', ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * A stand-in for the claude CLI. Making files, it waits while there is a file `hold-files`, then does what `making` says:
 * 'ok', 'fail' or 'limit'. In a chat it waits while there is `hold-chat`, and answers with chat.txt, used once, or "note N".
 */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const at = (f) => path.join(__dirname, f);
const read = (f) => (fs.existsSync(at(f)) ? fs.readFileSync(at(f), 'utf8') : '');
let input = '';
process.stdin.on('data', (d) => { input += d; }).on('end', async () => {
  const making = fs.existsSync('files') && fs.existsSync('project');
  const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\\n');
  if (!making) fs.appendFileSync(at('chat.log'), JSON.stringify(input) + '\\n');
  const n = read('chat.log').split('\\n').length - 1;
  out({ type: 'system', subtype: 'init', session_id: 's' + Date.now() });
  while (fs.existsSync(at(making ? 'hold-files' : 'hold-chat'))) await new Promise((r) => setTimeout(r, 15));
  const end = (text, isError = false) => { out({ type: 'result', result: text, is_error: isError, session_id: 's1' }); process.exitCode = isError ? 1 : 0; };
  if (making) {
    const how = read('making') || 'ok';
    if (how === 'fail') return end('The numbers could not be read', true);
    if (how === 'limit') return end("You've hit your usage limit · resets 5pm", true);
    fs.appendFileSync('files/deck.pptx', 'slide');
    return end('Ten slides about Q4.\\nKNOWN-PROBLEM: Slide 3 is crowded.\\nNOT-CHECKED: no program for it.');
  }
  const text = read('chat.txt') || 'note ' + n;
  fs.rmSync(at('chat.txt'), { force: true });
  end(text);
});
`;

async function setup(more = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-filesready-')));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'numbers.csv'), 'a,1\n');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const repo = new Repo(repoDir);
  const made = new Deliverables(repo, dataDir, { bin, helpers: () => ({}) });
  const chats = new Chats(repo, dataDir, { bin, made, gatherMs: GATHER, ...more });
  const t = {
    dir, made, chats,
    put: (name, text = '') => fs.writeFileSync(path.join(dir, name), text),
    drop: (name) => fs.rmSync(path.join(dir, name), { force: true }),
    /** What the chat's Claude was told, each time it was started. */
    told: () => (fs.existsSync(path.join(dir, 'chat.log')) ? fs.readFileSync(path.join(dir, 'chat.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    said: () => chats.viewOf('main').messages.filter((m) => m.role === 'claude'),
    notes: () => t.said().filter((m) => m.autoReply),
    idle: () => until(() => chats.viewOf('main').status === 'idle', 'the chat to be idle'),
    say: async (text) => {
      await chats.send(text, 'main', { defaultBranch: 'main' });
      await t.idle();
    },
    /** Claude offers to make a deck and the person presses Start. Returns its id. */
    start: async (options) => {
      t.put('chat.txt', 'I can.\n\n```make-files\nName: Q4 deck\n\nTen slides\n```');
      await t.say('Make me a deck');
      await chats.startFiles('main', chats.viewOf('main').messages.findLast((m) => m.role === 'files').id, options);
      return made.list().at(-1).id;
    },
    ended: (id) => until(() => !made.isRunning(id), 'the run to end'),
    /** Long enough for a note by itself to have been started, if there was going to be one. */
    quiet: async () => {
      await sleep(GATHER * 4);
      await t.idle();
    },
    end: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
  };
  return t;
}

test('what Claude is told says it isn\'t the person, which files, and to be short and honest', () => {
  const said = filesEndedText([{ n: 2, name: 'Q4 deck', run: 3, status: 'done' }, { n: 4, name: 'Report', run: 1, status: 'failed' }]);
  assert.match(said, /not a message from the person/);
  assert.match(said, /"Q4 deck" \(number 2, run 3\) is finished; "Report" \(number 4, run 1\) ended without being finished/);
  assert.match(said, /one to three concise sentences/);
  assert.match(said, /Never say more than what was reported/);
});

test('finished files get one short note in the chat by itself, and so does a change asked for on the card', opts, async () => {
  const t = await setup();
  try {
    const id = await t.start();
    const [note] = await until(() => t.notes().length === 1 && t.notes(), 'the note');
    assert.deepEqual(note.autoReply, { files: 1 });
    assert.equal(note.text, 'note 2');
    assert.equal(t.chats.viewOf('main').messages.filter((m) => m.role === 'user').length, 1, 'no message of the person\'s was made up');
    const told = t.told()[1];
    assert.ok(told.includes(filesEndedText([{ n: 1, name: 'Q4 deck', run: 1, status: 'done' }])));
    assert.match(told, /Run 1, asked: "Ten slides": finished: "deck\.pptx"\. It reported: Ten slides about Q4\. Known problems: Slide 3 is crowded\..*\(This is new to you\.\)/);
    await t.quiet();
    assert.equal(t.told().length, 2, 'only one');

    t.made.change(id, { request: 'Shorter' });
    await until(() => t.notes().length === 2, 'the note about the change');
    assert.match(t.told()[2], /"Q4 deck" \(number 1, run 2\) is finished/);

    await t.say('Thanks');
    assert.doesNotMatch(t.told().at(-1), /This is new to you/);
    assert.equal(t.said().at(-1).autoReply, undefined);
  } finally {
    t.end();
  }
});

test('files finished while Claude replies to something else get their note after that reply', opts, async () => {
  const t = await setup();
  try {
    t.put('hold-files');
    const id = await t.start();
    t.put('hold-chat');
    await t.chats.send('Meanwhile, a question', 'main', { defaultBranch: 'main' });
    t.drop('hold-files');
    await t.ended(id);
    await sleep(GATHER * 4);
    assert.equal(t.told().length, 2, 'not while Claude is replying');
    t.drop('hold-chat');
    await until(() => t.notes().length === 1, 'the note');
    assert.equal(t.said().at(-2).text, 'note 2', 'the person\'s answer came first');
    assert.match(t.told()[2], /is finished \(see above/);
    await t.quiet();
    assert.equal(t.told().length, 3);
  } finally {
    t.end();
  }
});

test('when the person writes before the note starts, their message tells it and there is no note', opts, async () => {
  const t = await setup({ gatherMs: 500 });
  try {
    const id = await t.start();
    await t.ended(id);
    await t.say('Is it done?');
    assert.match(t.told()[1], /finished: "deck\.pptx".*This is new to you/);
    await sleep(1200);
    assert.equal(t.told().length, 2);
    assert.equal(t.notes().length, 0);
  } finally {
    t.end();
  }
});

test('files that couldn\'t be finished are told too; not when the person stopped it or the usage limit is used up', opts, async () => {
  const t = await setup();
  try {
    t.put('making', 'fail');
    const id = await t.start();
    const [note] = await until(() => t.notes().length === 1 && t.notes(), 'the note');
    assert.deepEqual(note.autoReply, { files: 1, unfinished: 1 });
    assert.match(t.told()[1], /did not finish: Claude stopped before it was finished: The numbers could not be read/);
    await t.idle();

    t.put('making', 'limit');
    t.made.retry(id, 1);
    await t.ended(id);
    assert.ok(t.made.get(id).runs.at(-1).limit);
    await t.quiet();
    assert.equal(t.told().length, 2, 'Claude couldn\'t write it either');

    t.put('hold-files');
    t.made.retry(id, 2);
    await until(() => t.made.get(id).runs.at(-1).hasLog, 'the run to be going');
    t.made.stop(id);
    await t.ended(id);
    await t.quiet();
    assert.equal(t.told().length, 2, 'the person knows they stopped it');
  } finally {
    t.end();
  }
});

test('in the Console: the note is about what was asked for in the chat, not a change the person asked for there', opts, async () => {
  const t = await setup();
  try {
    const id = await t.start({ inConsole: true });
    await until(() => t.notes().length === 1, 'the note');
    await t.idle();
    t.made.change(id, { request: 'Shorter' });
    await t.ended(id);
    await t.quiet();
    assert.equal(t.told().length, 2);
  } finally {
    t.end();
  }
});

test('a chat closed meanwhile gets no note, nor does the new one in its place', opts, async () => {
  const t = await setup();
  try {
    t.put('hold-files');
    const id = await t.start();
    t.chats.reset('main');
    t.drop('hold-files');
    await t.ended(id);
    await sleep(GATHER * 4);
    assert.equal(t.told().length, 1);
    assert.equal(t.chats.viewOf('main').messages.length, 0);
  } finally {
    t.end();
  }
});

test('while Claude is still building the branch, the separate Claude of that chat writes the note', opts, async () => {
  let live = null;
  const t = await setup({ building: () => live });
  try {
    t.put('hold-files');
    await t.start();
    live = { folder: t.dir, task: 'Build it', steps: [] };
    t.drop('hold-files');
    const [note] = await until(() => t.notes().length === 1 && t.notes(), 'the note');
    assert.equal(note.duringBuild, true);
    assert.deepEqual(note.autoReply, { files: 1 });
    assert.match(t.told()[1], /Claude is still working on branch/);
    assert.match(t.told()[1], /"Q4 deck" \(number 1, run 1\) is finished/);
    assert.equal(t.chats.viewOf('main').messages.filter((m) => m.role === 'user').length, 1);
    await t.quiet();
    assert.equal(t.told().length, 2);
  } finally {
    t.end();
  }
});

test('a note that can\'t be started isn\'t tried over and over', opts, async () => {
  const t = await setup();
  try {
    t.put('hold-files');
    const id = await t.start();
    let tries = 0;
    t.chats.turn = async () => {
      tries += 1;
      throw new Error('no such branch');
    };
    t.drop('hold-files');
    await t.ended(id);
    await sleep(GATHER * 6);
    assert.equal(tries, 1);
    assert.equal(t.chats.viewOf('main').error, 'no such branch');
  } finally {
    t.end();
  }
});
