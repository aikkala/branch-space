// Run with: npm test
// Files Claude makes for the person: the words side (server/makeFiles.js): the block in a chat reply, what the Claude that
// makes them is told, how its last message is read, and what the chat's Claude hears.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { takeBlocks } from './chatBlocks.js';
import { chatSystemPrompt, duringBuildSystemPrompt, turnPrompt } from './chat.js';
import { MAKE_BLOCKS, madeNote, makeBlock, makeHowTo, makePrompt, makeSystemPrompt, readResult } from './makeFiles.js';

const take = (reply) => takeBlocks(reply, MAKE_BLOCKS);

test('a make-files block is read: a new thing with a name and a description, taken out of the reply', () => {
  const { text, found } = take('I can make that.\n\n```make-files\nName: **Q4 results deck**\n\nTen slides for the board,\nfrom `data/q4.csv`.\n\nTone: calm.\n```\n\nPress Start.');
  assert.equal(text, 'I can make that.\n\nPress Start.');
  assert.deepEqual(found.map((f) => f.value), [{ name: 'Q4 results deck', prompt: 'Ten slides for the board,\nfrom `data/q4.csv`.\n\nTone: calm.', change: null, fromRun: null, toConsole: false }]);
});

test('a make-files block can name which one to change, the run to start from, and the Console', () => {
  assert.deepEqual(makeBlock({ body: 'Change: 2\nFrom run: 1\nConsole: yes\n\nOnly change the title.' }), { name: '', prompt: 'Only change the title.', change: 2, fromRun: 1, toConsole: true });
  assert.equal(makeBlock({ info: 'console', body: 'Name: Report\n\nMake it.' }).toConsole, true);
  assert.equal(makeBlock({ body: 'Name: Report\nConsole: no\n\nMake it.' }).toConsole, false);
  // (A description that itself starts like one of those lines keeps it.)
  assert.equal(makeBlock({ body: 'Name: Report\n\nTitle: The year in numbers\nrest' }).prompt, 'Title: The year in numbers\nrest');
});

test('a block that can\'t be used stays in the reply instead of making something else', () => {
  assert.equal(makeBlock({ body: 'Name: Report' }), null, 'nothing to make');
  assert.equal(makeBlock({ body: '\n\nMake a report.' }), null, 'no name');
  assert.equal(makeBlock({ body: 'Change: the deck\n\nShorter.' }), null, 'a change to it doesn\'t say which');
  assert.equal(makeBlock({ body: `Name: Big\n\n${'x'.repeat(30_000)}` }), null);
  assert.match(take('```make-files\nName: Report\n```').text, /make-files/);
  // Quoted inside a task, it is that task's text.
  assert.deepEqual(take('````task\nTitle: T\n```make-files\nName: R\n\nx\n```\n````').found, []);
});

test('the chat\'s Claude is told about it, and when to use it, in every kind of chat', () => {
  for (const said of [chatSystemPrompt({ branch: 'main', defaultBranch: 'main' }), duringBuildSystemPrompt({ branch: 'b', folder: '/w' }), turnPrompt({ text: 'Hi', branch: 'b', fromBuild: true })]) {
    assert.match(said, /```make-files\nName:/);
  }
  assert.match(makeHowTo(), /one-off files to hand to the person\. Anything that should become part of the project .* is a task/);
  assert.match(makeHowTo(), /nothing starts until they press Start/);
});

test('the Claude that makes the files is told where to work, not to install, and to check within a few rounds', () => {
  const folders = { scratch: '/s', project: '/s/project', files: '/s/files', work: '/s/work', previews: '/s/previews' };
  const said = makeSystemPrompt({ folders, branch: 'main', sha: 'abcdef1234', helpers: { office: '/usr/bin/soffice', pdf: null }, left: ['data/huge'] });
  assert.match(said, /branch `main` at abcdef1/);
  assert.match(said, /never commit, push or branch there/);
  assert.match(said, /may not install software on this computer/);
  // Global installs of every common ecosystem, not only npm and pip.
  assert.match(said, /`npm install -g`, `pip install`, `cargo install`, `go install`/);
  assert.match(said, /LibreOffice .*: yes \(`\/usr\/bin\/soffice`\)/);
  assert.match(said, /pdftoppm .*: NOT on this computer/);
  assert.match(said, /at most 3 such rounds/);
  assert.match(said, /`data\/huge`/);
  assert.doesNotMatch(said, /sandbox/i);
});

test('each run is asked plainly: new, a change, a change from an earlier run, and trying again', () => {
  assert.match(makePrompt({ name: 'Deck', request: 'Ten slides' }), /^Make this for the person\. It is called "Deck"\.\n\nTen slides/);
  const change = makePrompt({ name: 'Deck', request: 'Shorter', base: { n: 2, files: ['deck.pptx'] }, latest: 2 });
  assert.match(change, /fresh copy of the finished files of run 2 \(`deck\.pptx`\)/);
  assert.doesNotMatch(change, /went back/);
  assert.match(makePrompt({ name: 'Deck', request: 'Only the title', base: { n: 2, files: [] }, latest: 5 }), /went back to run 2 on purpose/);
  assert.match(makePrompt({ name: 'Deck', request: 'Ten slides', retry: 'the usage limit was used up' }), /ended before it was finished \(the usage limit was used up\)/);
  const told = makePrompt({ name: 'Deck', request: 'Shorter', base: { n: 1, files: [] }, latest: 1, history: [{ n: 1, request: 'Ten slides', summary: 'Made ten' }] });
  assert.match(told, /Run 1, asked for:\n"""\nTen slides\n"""\nYou reported:\n"""\nMade ten/);
});

test('Claude\'s last message is read: its summary, whether it looked, known problems and what it needs', () => {
  const r = readResult('I made the deck.\n\n**CHECKED:** I looked at all slides.\n- KNOWN-PROBLEM: Slide 3 is crowded.\nKNOWN-PROBLEM: none\nKNOWN-PROBLEM: The logo is small.');
  assert.deepEqual(r, { summary: 'I made the deck.', checked: 'I looked at all slides.', notChecked: null, needs: null, problems: ['Slide 3 is crowded.', 'The logo is small.'] });
  const n = readResult('Done.\nNOT-CHECKED: LibreOffice isn\'t here.\nNEEDS: nothing');
  assert.equal(n.notChecked, 'LibreOffice isn\'t here.');
  assert.equal(n.checked, null);
  assert.equal(n.needs, null);
  assert.equal(readResult('NEEDS: PowerPoint templates from you').needs, 'PowerPoint templates from you');
  assert.equal(readResult(null).summary, '');
});

test('the chat\'s Claude is told what was made by number, so it can name which one and which run to change', () => {
  assert.equal(madeNote([]), '');
  const note = madeNote([{ n: 2, name: 'Q4 deck', branch: 'main', where: 'the Console, tab 3', closed: false, folder: '/d/files/Q4', runs: [
    { n: 1, request: 'Ten slides', status: 'done', files: [{ path: 'q4.pptx' }], summary: 'old' },
    { n: 2, from: 1, request: 'Shorter', status: 'failed', error: 'usage limit', files: [], fresh: true },
  ] }], { waiting: ['Report'], declined: ['Chart'] });
  assert.match(note, /2\. "Q4 deck" \(in the Console, tab 3, from branch `main`\), its files are in \/d\/files\/Q4/);
  assert.match(note, /- Run 1, asked: "Ten slides": finished: "q4\.pptx"\./);
  assert.match(note, /- Run 2, started from run 1, asked: "Shorter": did not finish: usage limit\. \(This is new to you\.\)/);
  assert.match(note, /hasn't started: "Report"/);
  assert.match(note, /chose not to have these made: "Chart"/);
});
