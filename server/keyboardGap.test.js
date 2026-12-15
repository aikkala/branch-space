// Run with: npm test — the windows where people type keep their main button above a phone's on-screen keyboard
// (web/src/keyboardGap.js, the .keep-in-reach rows in styles.css). The phone tour checks the same with real screenshots
// (its "-keyboard" shots of new-task, task-edit, console-new-job and new-branch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { keyboardGap, watchKeyboard, KEYBOARD_MIN } from '../web/src/keyboardGap.js';
import { PHONE_QUERY } from '../web/src/touch.js';

const read = (file) => fs.readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');

test('no keyboard: nothing is hidden', () => {
  assert.deepEqual(keyboardGap({ layoutHeight: 844, height: 844, offsetTop: 0, scale: 1 }), { top: 0, bottom: 0 });
  // Android makes the page itself shorter, so the part in sight is the whole page again.
  assert.deepEqual(keyboardGap({ layoutHeight: 544, height: 544 }), { top: 0, bottom: 0 });
});

test('an iPhone keyboard covering the page: how much of its bottom is hidden', () => {
  assert.deepEqual(keyboardGap({ layoutHeight: 844, height: 508, offsetTop: 0, scale: 1 }), { top: 0, bottom: 336 });
});

test('…and when the page was slid up to show the text box, that part is left out at the top', () => {
  assert.deepEqual(keyboardGap({ layoutHeight: 844, height: 508, offsetTop: 120, scale: 1 }), { top: 120, bottom: 216 });
});

test("the browser's own bar coming and going is not a keyboard", () => {
  assert.deepEqual(keyboardGap({ layoutHeight: 844, height: 844 - KEYBOARD_MIN + 1 }), { top: 0, bottom: 0 });
});

test('zoomed in with two fingers is not a keyboard', () => {
  assert.deepEqual(keyboardGap({ layoutHeight: 844, height: 400, offsetTop: 200, scale: 2 }), { top: 0, bottom: 0 });
});

test('nonsense sizes give nothing', () => {
  assert.deepEqual(keyboardGap({ layoutHeight: 0, height: 0 }), { top: 0, bottom: 0 });
  assert.deepEqual(keyboardGap({}), { top: 0, bottom: 0 });
});

/** A stand-in for the browser's window with a visual viewport whose size can be changed. */
function fakeWindow() {
  const listeners = {};
  const props = {};
  const vv = {
    height: 844, offsetTop: 0, scale: 1,
    addEventListener: (type, fn) => { (listeners[type] ??= new Set()).add(fn); },
    removeEventListener: (type, fn) => listeners[type]?.delete(fn),
  };
  return {
    innerHeight: 844, visualViewport: vv, props, listeners,
    fire: (type) => listeners[type]?.forEach((fn) => fn()),
    document: { documentElement: { style: { setProperty: (k, v) => { props[k] = v; } } } },
  };
}

test('watchKeyboard keeps the page told how much the keyboard hides, and stops when asked', () => {
  const win = fakeWindow();
  const stop = watchKeyboard(win);
  assert.deepEqual(win.props, { '--keyboard-top': '0px', '--keyboard-bottom': '0px' });
  win.visualViewport.height = 500;
  win.fire('resize');
  assert.equal(win.props['--keyboard-bottom'], '344px');
  win.visualViewport.offsetTop = 100;
  win.fire('scroll');
  assert.deepEqual(win.props, { '--keyboard-top': '100px', '--keyboard-bottom': '244px' });
  stop();
  assert.equal(win.listeners.resize.size + win.listeners.scroll.size, 0);
});

test('watchKeyboard does nothing in a browser without a visual viewport', () => {
  const win = { ...fakeWindow(), visualViewport: undefined };
  watchKeyboard(win)();
  assert.deepEqual(win.props, {});
});

test('the main buttons of new task, editing a task, a new branch and a new Console job are kept in reach', () => {
  const dialogs = read('Dialogs.jsx');
  for (const button of ["'Add to the list'", "'Let Claude build it'", "'Save changes'"]) {
    const at = dialogs.indexOf(button);
    assert.ok(at > 0, `${button} is in Dialogs.jsx`);
    const row = dialogs.lastIndexOf('<div className="actions', at);
    assert.match(dialogs.slice(row, dialogs.indexOf('>', row)), /keep-in-reach/, `the row with ${button} is kept in reach`);
  }
  const consoleForm = read('Console.jsx');
  const form = consoleForm.slice(consoleForm.indexOf('function CommandForm'), consoleForm.indexOf('function NewJob'));
  assert.match(form, /className="msg-task-buttons keep-in-reach"/, 'the Console form\'s "Run" row is kept in reach');
});

test('on a phone those rows stay pinned to the bottom of their window, and windows keep above an iPhone keyboard', () => {
  const css = read('styles.css');
  const phone = css.slice(css.indexOf(`@media ${PHONE_QUERY} {`));
  const pinned = phone.match(/\.modal \.actions\.keep-in-reach, \.console-form \.keep-in-reach \{([^}]*)\}/);
  assert.ok(pinned, 'a phone rule for the kept-in-reach rows');
  assert.match(pinned[1], /position: sticky; bottom: 0/);
  assert.match(phone, /\.backdrop \{ top: var\(--keyboard-top, 0px\); bottom: var\(--keyboard-bottom, 0px\); \}/);
  assert.match(phone, /\.console-win\.win, \.console-win\.win\.full \{\s*position: fixed; inset: var\(--keyboard-top, 0px\) 0 var\(--keyboard-bottom, 0px\)/);
  assert.ok(read('main.jsx').includes('watchKeyboard();'), 'the page watches the keyboard');
});
