// Run with: npm test
// plainText (pty.js): what a command printed, as the plain text Claude is told, a finished card keeps and a downloaded
// log holds. Spinners and progress bars that redraw their line by moving to its start (\r, or ESC[G as ora and Node's
// readline do) and erasing it (ESC[K, ESC[2K) end as their last state, as a terminal shows them: no stray spinner frames
// (⠙ ⠹ …) in a row, and no tail of a longer earlier line left behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainText } from './pty.js';
import { lastLine } from './chatJobs.js';

test('a spinner redrawn with ESC[1G / ESC[G and an erase leaves only its last frame', () => {
  const ora = '\x1b[?25l\x1b[1G\x1b[0K⠙ Installing\x1b[1G\x1b[0K⠹ Installing\x1b[1G\x1b[0K⠸ Installing\x1b[1G\x1b[0K✔ Done\n\x1b[?25h';
  assert.equal(plainText(ora), '✔ Done\n');
  assert.equal(plainText('\x1b[G\x1b[K⠙ Loading\x1b[G\x1b[K✔ ok\n'), '✔ ok\n');
  // (The card's status line, from the end of the output, shows the frame too, not every frame in a row.)
  assert.equal(lastLine('\x1b[1G\x1b[0K⠙ Building\x1b[1G\x1b[0K⠹ Building'), '⠹ Building');
});

test('a progress line redrawn after \\r with an erase keeps no tail of the longer line before it', () => {
  assert.equal(plainText('Downloading 10% [===>    ]\r\x1b[KDone\n'), 'Done\n');
  assert.equal(plainText('Downloading 10% [===>    ]\r\x1b[2KDone\n'), 'Done\n');
  assert.equal(plainText('Downloading 10% [===>    ]\x1b[2K\rDone\n'), 'Done\n');
  // (Erasing from the start of the line to the cursor blanks what was there.)
  assert.equal(plainText('abcdef\x1b[1K!\n'), '      !\n');
  // (To a column further along: what was there before it stays.)
  assert.equal(plainText('Progress: 10%\x1b[11G99%\n'), 'Progress: 99%\n');
});

test('what worked before still does: \\r alone, backspaces, colours, tqdm and binary noise', () => {
  // (Without an erase, \r overwrites only as far as the new text goes, as a terminal does.)
  assert.equal(plainText('Progress: 100 files\rDone\n'), 'Doneress: 100 files\n');
  assert.equal(plainText('  0%|          | 0/10\r 50%|█████     | 5/10\r100%|██████████| 10/10\n'), '100%|██████████| 10/10\n');
  assert.equal(plainText('⠙\b⠹\b⠸\bdone\n'), 'done\n');
  assert.equal(plainText('\x1b[1;32mok\x1b[0m line\n'), 'ok line\n');
  assert.equal(plainText('ok\x00\x01 end'), 'ok end');
  assert.equal(plainText('a\x1b[?1049hscreen\x1b[?1049lb'), 'a\n(a full-screen program ran here)\nb');
});
