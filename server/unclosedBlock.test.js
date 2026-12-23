// A reply that ends inside a command block: the block is marked `unclosed`, its card says it may be cut off,
// and Claude is told to resend it (chatBlocks.js, chat.js cutShortNote, RepairedNote.jsx).
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitReply, takeBlocks } from './chatBlocks.js';
import { cutShortNote } from './chat.js';

const F = '```';

test('a run or job block the reply ends inside is marked unclosed', () => {
  for (const name of ['run', 'job', 'command', 'later']) {
    const { found } = takeBlocks(`Doing it:\n${F}${name}\nnpm run bui`, { [name]: (b) => b.body });
    assert.equal(found[0].unclosed, true, name);
    assert.equal(found[0].value, 'npm run bui');
  }
});

test('closed blocks and unclosed non-command blocks are not marked', () => {
  assert.equal(takeBlocks(`${F}run\nnpm test\n${F}`, { run: (b) => b.body }).found[0].unclosed, undefined);
  assert.equal(splitReply(`${F}task\nTitle: T\nDo it`, ['task'])[0].unclosed, undefined);
  assert.equal(splitReply(`${F}js\nx`, [])[0].unclosed, undefined);
});

test('an unreadable unclosed block keeps the mark', () => {
  const { unreadable } = takeBlocks(`${F}run\n`, { run: () => null });
  assert.equal(unreadable[0].unclosed, true);
});

test('Claude is told to resend a block that was never closed', () => {
  const note = cutShortNote([{ role: 'run', name: 'run', unclosed: true }]);
  assert.match(note, /`run` block was never closed[\s\S]*Send it again/);
  assert.doesNotMatch(note, /longer fence/);
  assert.match(cutShortNote([{ role: 'run', unclosed: true }, { role: 'task', name: 'task' }]), /never closed[\s\S]*`task` block was probably cut short/);
});
