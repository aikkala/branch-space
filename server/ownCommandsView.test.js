// The page's helpers for typing into a console (web/src/consoles.js). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asksSecret, historyStep, isOwnRun, MAX_HISTORY, promptText, runWho, shareWords, withHistory } from '../web/src/consoles.js';

test('a program asking for a password makes what the person types to it hidden', () => {
  assert.equal(asksSecret('Connecting…\nPassword: '), true);
  assert.equal(asksSecret('Enter passphrase for key /home/ann/.ssh/id: '), true);
  assert.equal(asksSecret('Your API key?'), true);
  assert.equal(asksSecret('Name? '), false);
  assert.equal(asksSecret('password reset done\nall good\n'), false, 'only the last line counts');
  assert.equal(asksSecret(''), false);
});

test('the input line remembers earlier commands for the up and down keys', () => {
  let h = withHistory([], 'ls');
  h = withHistory(h, 'npm test');
  h = withHistory(h, 'npm test');
  h = withHistory(h, '  ');
  assert.deepEqual(h, ['ls', 'npm test']);
  let at = historyStep(h, null, -1, 'np');
  assert.deepEqual(at, { at: 1, text: 'npm test' });
  at = historyStep(h, at.at, -1, 'np');
  assert.deepEqual(at, { at: 0, text: 'ls' });
  assert.deepEqual(historyStep(h, at.at, -1, 'np'), { at: 0, text: 'ls' });
  at = historyStep(h, 1, +1, 'np');
  assert.deepEqual(at, { at: null, text: 'np' }, 'past the newest, what was being typed comes back');
  assert.deepEqual(historyStep([], null, -1, 'x'), { at: null, text: 'x' });
  let long = [];
  for (let i = 0; i < MAX_HISTORY + 5; i++) long = withHistory(long, `c${i}`);
  assert.equal(long.length, MAX_HISTORY);
});

test('the prompt, who ran what, and the switch for Claude say it plainly', () => {
  assert.equal(promptText(''), '$');
  assert.equal(promptText('sub/dir'), 'sub/dir $');
  assert.equal(runWho({ kind: 'own' }), 'you typed it here');
  assert.match(runWho({ kind: 'run' }), /Claude asked, you approved/);
  assert.equal(isOwnRun({ kind: 'own' }), true);
  assert.equal(isOwnRun({ kind: 'run' }), false);
  assert.equal(shareWords(false).label, 'Let Claude see what I run here');
  assert.equal(shareWords(true).label, 'Claude can see what you run here');
  assert.match(shareWords(true).title, /Passwords never reach it/);
  assert.match(shareWords(true).title, /blanked/);
});

test('the switch, when off, says only what is run after ticking it is shared', () => {
  assert.match(shareWords(false).title, /Only what you run after ticking it is shared\./);
});
