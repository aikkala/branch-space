import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The put-back button sits in a bar that starts a drag on pointer down. A touch long press only works if that drag
// leaves the button alone and never captures the pointer (a capture would fire pointerleave/cancel and end the press).
const src = (f) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');

test('window and chat drags ignore presses on buttons and never capture the pointer', () => {
  for (const f of ['Window.jsx', 'ChatPanel.jsx']) {
    const s = src(f);
    assert.match(s, /if \(.*e\.target\.closest\('button,/, `${f}: drag skips buttons`);
    assert.doesNotMatch(s, /setPointerCapture/, `${f}: no pointer capture`);
  }
  assert.doesNotMatch(src('UsualPlace.jsx'), /long-press to change/);
  assert.match(src('UsualPlace.jsx'), /right-click to change where that is/);
});
