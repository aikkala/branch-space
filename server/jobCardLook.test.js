// Run with: npm test
// How a job's card looks (web/src/JobCard.jsx, ChatRun.jsx): the answer box shows only when the job seems to wait for
// an answer (or asks for a password), with its question, and a quiet "Type to it" link otherwise; no "Hide what I type"
// or "No more input"; a tall output whose bottom edge can be dragged; Stop and the rest above the output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const jobCard = read('JobCard.jsx');
const chatRun = read('ChatRun.jsx');
const css = read('styles.css');
const input = jobCard.slice(jobCard.indexOf('export function JobInput'));

test('the answer box shows only when the job waits (or asks for a password), with its question; otherwise "Type to it"', () => {
  // (In a job's Terminal view, where it is typed to directly, a mere wait doesn't bring the box up; a password still does.)
  assert.match(input, /const need = running && \(asks \|\| \(!quiet && !!job\?\.waiting\)\)/);
  assert.match(input, /const shown = need \|\| linger \|\| manual \|\| text !== ''/);
  assert.match(input, /if \(!shown\) \{[\s\S]*?Type to it[\s\S]*?\}/, 'a quiet link opens it (for a job without a Terminal view)');
  assert.match(input, /onClick=\{\(\) => setManual\(true\)\}/);
  assert.match(input, /job\?\.waiting\?\.question/, 'its question shows');
  assert.match(input, /<q>\{question\}<\/q>/);
  assert.match(input, /box\.current\?\.focus\(\)/, 'it is ready to type in');
  // Only a password shows as dots.
  assert.match(input, /type=\{asks \? 'password' : 'text'\}/);
});

test('"Hide what I type" and "No more input" are gone, and nothing typed is said to reach Claude', () => {
  assert.doesNotMatch(jobCard, /Hide what I type|No more input|input-end|hidden:/);
  assert.match(input, /Claude never sees it/);
  assert.match(input, /\/input`, \{ text: typed \}\)/);
});

test('the output is tall, its bottom edge can be dragged, and it can fill the space it is given', () => {
  assert.match(css, /\.run-output\.job-output \{ max-height: min\(70vh, 640px\)/);
  assert.match(jobCard, /className="job-output-grip"[\s\S]{0,300}onPointerDown=\{drag\}/);
  assert.match(css, /\.job-output-grip \{[^}]*cursor: ns-resize/);
  assert.match(css, /\.run-output\.job-output\.fill \{ max-height: none; flex: 1 1 0/);
});

test('on a chat\'s card, Stop and the other buttons sit above the output', () => {
  for (const at of [chatRun.indexOf('{stopButtons(\'msg-build\')}'), chatRun.indexOf('{laterStop}')]) {
    assert.ok(at > 0);
    const output = chatRun.indexOf('<JobOutput', at);
    const before = chatRun.lastIndexOf('<JobOutput', at);
    assert.ok(output > at, 'the output comes after the buttons');
    assert.ok(before < chatRun.lastIndexOf('<div className="job-card">', at), 'and not before them in the same card');
  }
});

test('a chat command card shows the Log / Terminal switch only while it runs, and the Log once it has ended', () => {
  const jobView = read('JobTerminal.jsx');
  assert.match(jobView, /logOnly = false/);
  assert.match(jobView, /if \(!logOnly && view === TERMINAL/);
  assert.equal(chatRun.match(/logOnly=\{!running\}/g).length, 3, 'every card and bigger window shows only the Log once ended');
  assert.equal(chatRun.match(/\{running && <ViewSwitch job=\{job\} \/>\}/g).length, 2);
  assert.match(chatRun, /isJob && running && <ViewSwitch/);
  assert.match(chatRun, /\(running && canTerminal\(job\)\)/, 'no empty header row on a later card');
  assert.match(chatRun, /\{running && <JobInput job=\{job\} quiet=\{view === 'terminal'\} \/>\}/, 'the answer box is as before');
});
