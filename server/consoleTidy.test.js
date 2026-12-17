// Run with: npm test
// The Console and chat command cards, tidied (web/src/Console.jsx, JobCard.jsx, Slots.jsx, ChatRun.jsx): the Log |
// Terminal switch only while a job runs, no "Type to it" link where there is a Terminal view, "Run again" picking its
// slot with the slot rows, the files a job made in a section of their own, and the slot chips in the Console's strip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const console_ = read('Console.jsx');
const jobCard = read('JobCard.jsx');
const slots = read('Slots.jsx');
const chatRun = read('ChatRun.jsx');
const css = read('styles.css');
const window_ = read('ConsoleWindow.jsx');

test('a Console tab shows the Log | Terminal switch only while the job runs, and only the Log once it ended', () => {
  assert.match(console_, /\{run\.status === 'running' && <ViewSwitch job=\{run\} \/>\}/);
  assert.match(console_, /const showTerm = run\.status === 'running' && view === 'terminal' && canTerminal\(run\);/);
  assert.match(console_, /<JobView job=\{run\} jobId=\{run\.id\} running=\{run\.status === 'running'\} fill=\{expanded\} logOnly=\{run\.status !== 'running'\}>/);
  // (A terminal tab, the person's own shell, keeps its switch.)
  assert.match(console_, /<ViewSwitch job=\{run\} \/>/);
});

test('"Type to it" is left out for a job that has a Terminal view, and kept for one that has none', () => {
  const input = jobCard.slice(jobCard.indexOf('export function JobInput'));
  assert.match(input, /if \(!shown\) \{[\s\S]*?if \(canTerminal\(job\)\) return null;[\s\S]*?Type to it/);
});

test('"Run again", "Run again on…" and "Edit and run again" pick the slot with the slot rows, not a dropdown', () => {
  assert.match(console_, /const pickSlot = slotLines\(jobs, slots\)\.length > 1 \|\| !!newSlotOffer\(jobs, slots\);/);
  assert.match(console_, /pickSlot \? setChoosing\(.*\) : rerun\(\{ branch \}\)/, 'one slot: it runs at once');
  assert.match(console_, /<SlotChoice again jobs=\{jobs\} slots=\{slots\} tabs=\{tabs\} suggested=\{backTo\}/, 'the slot it ran in is marked');
  assert.match(console_, /rerun\(\{ branch: choosing\.branch, queue: true, slot \}\)/);
  assert.match(console_, /onPick=\{\(b\) => runAgain\(b\)\}/, 'Run again on… goes through the same rows');
  assert.match(console_, /\{queueable && !rows && <SlotPicker/);
  assert.match(console_, /queueable\n\s+slotRows/, 'Edit and run again uses the rows');
  assert.doesNotMatch(console_, /Run again in slot/);
  assert.match(slots, /again \? 'Run here' : 'Add here'/);
});

test('the files a job made sit in their own section under a heading, off the log\'s dark background', () => {
  assert.match(chatRun, /<section className="msg-made" aria-label="Files it made">\s*<h4 className="msg-made-head">Files it made<\/h4>/);
  const rule = css.match(/^\.msg-made \{[^}]*\}/m)[0];
  assert.match(rule, /border-top: 2px solid var\(--c-made-rule\)/);
  assert.match(rule, /background: var\(--c-made-bg\)/);
  assert.match(css, /--c-made-bg: transparent;/);
});

test('the Console\'s slot strip shows a chip per slot with the card\'s dots, opening the list at that slot', () => {
  assert.match(slots, /export function SlotDots/);
  assert.equal((slots.match(/<SlotDots /g) ?? []).length, 2, 'shared by the chips and the card\'s rows');
  const strip = slots.slice(slots.indexOf('export function SlotStrip'), slots.indexOf('export function SlotsSection'));
  assert.match(strip, /aria-label=\{`\$\{words\}\. Show the/);
  assert.match(strip, /onClick=\{\(\) => onOpen\?\.\(l\.slot\)\}/);
  assert.match(strip, /Back to the jobs/);
  assert.doesNotMatch(strip, /Show the slots<|'Show the slots'/);
  assert.match(strip, /<QueuePause toast=\{toast\} small \/>/);
  // (The offer itself is not shown in full above whatever job is on show: a short line opens the slots' list, where it is.)
  assert.doesNotMatch(strip, /<SlotOffers /);
  assert.match(strip, /<SlotOfferHint jobs=\{jobs\} slots=\{slots\} onOpen=\{onOpen\} \/>/);
  assert.match(window_, /onOpen=\{\(slot\) => \{ setSlotAt\(slot\); setSlotsOpen\(true\); \}\}/);
  assert.match(css, /\.slot-chips \{[^}]*flex-wrap: wrap/);
});
