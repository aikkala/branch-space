// Run with: npm test
// A block closed by a fence longer than its own, with a stray fence of its own length after more fence lines, probably
// ended early at a longer fence written inside it: it is marked `cutShort`, with the cut-off text (chatBlocks.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUOTE_BLOCK_NOTE, splitReply, strayFenceAfter, takeBlocks } from './chatBlocks.js';
import { cutShortNote } from './chat.js';

const F = '```';
const F4 = '````';
const block = (reply) => splitReply(reply, ['task']).find((p) => typeof p !== 'string');
const takers = { task: (b) => ({ body: b.body }) };

const CASE = ['Here is the task:', F + 'task', 'Title: Add docs', 'Write the page like this:', F4, F + 'js', 'example()', F, F4, 'Then explain more.', F, 'Done.'].join('\n');

test('the real case: a four-backtick line ends a three-backtick task, and a stray three-backtick line follows', () => {
  const b = block(CASE);
  assert.equal(b.body, 'Title: Add docs\nWrite the page like this:');
  assert.equal(b.repaired, undefined);
  assert.equal(b.cutShort, ['```js', 'example()', '```', '````', 'Then explain more.', '```'].join('\n'));
  const { found, text } = takeBlocks(CASE, takers);
  assert.equal(found[0].cutShort.startsWith('```js'), true);
  assert.match(text, /Then explain more\./);
});

test('also with a bare example block, and when the block\'s last line ends with a colon', () => {
  const reply = [F + 'task', 'Title: T', 'Use it like this:', F4, F, 'x', F, F4, 'More.', F].join('\n');
  assert.equal(typeof block(reply).cutShort, 'string');
});

test('no warning on normal replies', () => {
  const cases = [
    // several separate blocks, with ordinary code samples between them
    [F + 'task', 'Title: A', 'Body', F, 'Then:', F + 'js', 'a()', F, F + 'task', 'Title: B', 'Body', F, F + 'bash', 'npm test', F].join('\n'),
    // a bare ordinary code block after a block
    [F + 'task', 'Title: A', F, 'See:', F, 'output', F].join('\n'),
    // a block with a longer outer fence
    [F4 + 'task', 'Title: A', F + 'js', 'x', F, F4, 'More', F + 'js', 'y', F].join('\n'),
    // closed by a longer fence, but nothing after
    [F + 'task', 'Title: A', F4, 'Just text.'].join('\n'),
    // closed by a longer fence, then ordinary pairs
    [F + 'task', 'Title: A', F4, F + 'js', 'y', F].join('\n'),
    // a closed bare pair after
    [F + 'task', 'Title: A', F4, F, 'y', F].join('\n'),
    // a quoted run block inside a task is its text, not a cut
    [F + 'task', 'Title: A', F + 'run', 'ls', F, F, 'Bye'].join('\n'),
  ];
  for (const reply of cases) assert.equal(block(reply).cutShort, undefined, reply);
});

test('other action blocks after it end the search; a stray fence beyond them is not this block\'s', () => {
  const reply = [F + 'task', 'Title: A', F4, 'text', F + 'task', 'Title: B', F, F].join('\n');
  assert.equal(strayFenceAfter(reply.split('\n'), 2, 3), -1);
});

test('the note to Claude and the chat instructions say the outer fence must be longer', () => {
  assert.match(QUOTE_BLOCK_NOTE, /outer fence must be longer than every fence inside it/);
  assert.match(cutShortNote([{ role: 'task' }]), /`task` block was probably cut short[\s\S]*outer fence longer than any fence inside/);
  assert.equal(cutShortNote([]), '');
});
