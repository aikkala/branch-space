// Run with: npm test — the start screen's three choices (open, download, new) and which one shows
// (web/src/launcherChoice.js, used by web/src/Launcher.jsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHOICES, choiceFromHash, hashFor, initialChoice } from '../web/src/launcherChoice.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the start screen offers three choices, in order: open, download, new', () => {
  assert.deepEqual(CHOICES.map((c) => c.id), ['open', 'download', 'new']);
  assert.deepEqual(CHOICES.map((c) => c.title), [
    'Open a project on this computer',
    'Download a project',
    'Start a new project',
  ]);
  for (const c of CHOICES) assert.ok(c.blurb && c.icon, `${c.id} has a short explanation and an icon`);
});

test('the address after "#" names the choice showing; anything else shows the list of choices', () => {
  assert.equal(choiceFromHash('#open'), 'open');
  assert.equal(choiceFromHash('#download'), 'download');
  assert.equal(choiceFromHash('#NEW'), 'new');
  assert.equal(choiceFromHash('new'), 'new');
  assert.equal(choiceFromHash(''), null);
  assert.equal(choiceFromHash('#'), null);
  assert.equal(choiceFromHash('#settings'), null);
  assert.equal(choiceFromHash(undefined), null);
});

test('each choice has its own address, and going back to the list clears it', () => {
  for (const c of CHOICES) assert.equal(choiceFromHash(hashFor(c.id)), c.id);
  assert.equal(hashFor(null), '');
  assert.equal(hashFor('nonsense'), '');
});

test('a download still running shows the download view when the start screen loads', () => {
  assert.equal(initialChoice({ hash: '', clone: { status: 'cloning' } }), 'download');
  assert.equal(initialChoice({ hash: '#new', clone: { status: 'cloning' } }), 'download');
  assert.equal(initialChoice({ hash: '', clone: { status: 'failed' } }), null);
  assert.equal(initialChoice({ hash: '#new', clone: { status: 'done' } }), 'new');
  assert.equal(initialChoice({ hash: '', clone: null }), null);
  assert.equal(initialChoice(), null);
});

test('the start screen shows the choices under "Open now", and each choice\'s own view with a way back', () => {
  const src = fs.readFileSync(path.join(root, 'web', 'src', 'Launcher.jsx'), 'utf8');
  const openNow = src.indexOf('<h2>Open now</h2>');
  const tiles = src.indexOf('className="choice-tiles"');
  assert.ok(openNow > 0 && tiles > openNow, '"Open now" comes before the choices');
  assert.match(src, /choice === 'open' &&/);
  assert.match(src, /choice === 'download' &&/);
  assert.match(src, /choice === 'new' &&/);
  assert.match(src, /← All choices/);
});
