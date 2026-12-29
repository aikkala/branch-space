// Run with: npm test — the exact texts the phone tour looks for (a screen's `shows`, and the words its `tap`/`click`
// steps press) must still be somewhere in the app's own code, so a rewording there fails here at once instead of at the
// end of a full tour (which reports the screen as "not reached").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SCREENS } from '../scripts/phone-tour.mjs';

const norm = (s) => s.replace(/&nbsp;| /g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const strip = (s) => norm(s).replace(/^[^a-z0-9]+/, ''); // tap() ignores leading icons

function sources(dir, keep) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...sources(p, keep)); } else if (keep(e.name)) out.push(fs.readFileSync(p, 'utf8'));
  }
  return out;
}

// What the tour's expected text may come from: the page, the server's own messages, and the tour's made-up sample data.
const appCode = norm([
  ...sources('web/src', (n) => /\.(jsx?|css)$/.test(n)),
  ...sources('server', (n) => n.endsWith('.js') && !n.endsWith('.test.js')),
].join('\n'));
const tourFile = fs.readFileSync('scripts/phone-tour.mjs', 'utf8');
const screensAt = tourFile.indexOf('export const SCREENS');
const tourCode = norm(tourFile.slice(0, screensAt) + tourFile.slice(tourFile.indexOf('\n];\n', screensAt))); // not the screens' own lists

function expectedTexts(screen) {
  const found = [];
  for (const s of screen.shows ?? []) if (!s.startsWith('css:')) found.push({ kind: 'shows', text: s });
  for (const step of screen.steps ?? []) {
    if (typeof step.click === 'string') found.push({ kind: 'click', text: step.click });
    const m = typeof step.eval === 'string' && step.eval.match(/^\(async \(\) => \{ const want = ("(?:[^"\\]|\\.)*");/);
    if (m) found.push({ kind: 'tap', text: JSON.parse(m[1]) });
  }
  return found;
}

// Texts with a number or a name from the sample data in them ("Add to slot 2", "Chats about main") are built by the
// app from its data: check the fixed words around them. A piece may lose one word at either end (the name, the number).
// Pieces the app joins from several parts of its code, so the whole sentence is not written anywhere in one piece.
const JOINED = {
  'chats about main (main line)': ['chats about', '(main line)'],
  'switch the folder to main and run': ['switch the folder to', 'and run'],
  'new job from a command typed in a terminal': ['new job', 'from a command typed in a terminal'],
  'this sends feature/formal to the project on github': ['this sends', 'to the project on github'],
  'mark the newest main as release': ['mark the newest', 'as release'],
  'paper-figures/': ['paper-figures'],
  '~/results/summary.csv': ['summary.csv'],
  'output of npm test': ['output of'],
  'task 2: add a goodbye message': ['task'],
  'autopilot is building greet people by the time of day. stop it too?': ['autopilot is building', 'too?'],
  // (The "Trying … ▾" chip's menu, with the tried branch of the tour's sample state, TRYING_SAMPLE.)
  'suggest feature/greet-people-in-more-languages to branch space': ['label: `suggest ${name} to branch space`', 'feature/greet-people-in-more-languages'],
  // (A sample run's own variable, NAME=value, joined by the page from the name and value the tour sets.)
  'node_env=test': ["name: 'node_env', value: 'test'"],
  'seed=3': ["name: 'seed', value: '3'"],
};

function inCode(text) {
  if (JOINED[text]) return JOINED[text].every((p) => appCode.includes(p) || tourCode.includes(p));
  if (appCode.includes(text) || tourCode.includes(text)) return true;
  return text.split(/[\d“”"‘’]+/).map((f) => f.trim()).filter((f) => f.length > 3).every((f) => {
    const w = f.split(' ');
    return [f, w.slice(1).join(' '), w.slice(0, -1).join(' '), w.slice(1, -1).join(' ')].some((v) => v.length > 3 && appCode.includes(v));
  });
}

test('every text the tour expects or presses still appears in the app', () => {
  const missing = [];
  let checked = 0;
  for (const screen of SCREENS) {
    for (const { kind, text } of expectedTexts(screen)) {
      checked++;
      const want = kind === 'shows' ? norm(text) : strip(text);
      if (!inCode(want)) missing.push(`${screen.name}: ${kind} “${text}”`);
    }
  }
  assert.ok(checked > 100, `only ${checked} texts found: has the tour's step format changed?`);
  assert.deepEqual(missing, [], 'The tour looks for words the app no longer has. Update the screen in scripts/phone-tour.mjs:\n' + missing.join('\n'));
});
