// Run with: npm test — merging work Claude didn't finish on a project that takes PRs (MergeHereDialog in Dialogs.jsx),
// and the words that explain the "steps" in its merge button (JoinSwitch in JoinMethod.jsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { planProgress } from '../web/src/planProgress.js';
import { unfinishedWork } from '../web/src/unfinished.js';

const dialogs = fs.readFileSync(new URL('../web/src/Dialogs.jsx', import.meta.url), 'utf8');
const mergeHere = dialogs.slice(dialogs.indexOf('export function MergeHereDialog('), dialogs.indexOf('export function CreatePrDialog'));
const summary = dialogs.slice(dialogs.indexOf('export function UnfinishedSummary('), dialogs.indexOf('export function MergeHereDialog('));

test("it says first, plainly, that Claude didn't finish the branch; the PR-or-here question comes after", () => {
  const top = mergeHere.indexOf("Claude didn't finish");
  const sum = mergeHere.indexOf('<UnfinishedSummary ');
  const question = mergeHere.indexOf('If it should go in anyway:');
  const prWords = mergeHere.indexOf('This project usually takes in changes on GitHub');
  assert.ok(top > 0 && top < sum && sum < question && question < prWords, 'heading, then what is done, then the question');
  // With unfinished work no button is the main one.
  assert.match(mergeHere, /<button className=\{unfinished \? '' : 'primary'\} onClick=\{onCreatePr\}>/);
  const app = fs.readFileSync(new URL('../web/src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /setAskMerge\(\{ source, target, advice, join: joinChoice\(\{ source, target, state \}\), unfinished: unfinishedWork\(state\.jobs\[source\]\), job: state\.jobs\[source\] \?\? null \}\)/);
});

test("it helps decide: what is done and what isn't, from Claude's plan", () => {
  // Claude's plan is in "to-dos" here: the merge button's "steps" are the branch's commits.
  assert.match(summary, /<b>Done<\/b> · \{p\.done\} of \{p\.total\} to-dos on Claude's plan/);
  assert.match(summary, /<b>Not done yet<\/b>/);
  assert.match(summary, /Claude didn't write down a plan/);
  // Letting Claude finish it, the safest choice, is a button there (the main one), with a pointer to the panel without one.
  assert.match(summary, /\{finish \? \(\s*<div className="unfinished-finish">\s*<button className="primary" onClick=\{finish\.run\}/);
  assert.match(summary, /use the Continue button in the branch's panel/);
  assert.match(mergeHere, /<UnfinishedSummary unfinished=\{unfinished\} job=\{job\} finish=\{finish\} \/>/);
  // The tour's sample: out of usage with one step of three done.
  const job = { status: 'limit', summary: "You've hit your 5-hour limit", plan: { steps: [{ text: 'Change the greeting', done: true }, { text: 'Update the test', done: false }, { text: 'Run the tests and commit', done: false }] } };
  assert.ok(unfinishedWork(job));
  const p = planProgress(job);
  assert.deepEqual(p.steps.filter((s) => s.done).map((s) => s.text), ['Change the greeting']);
  assert.deepEqual(p.steps.filter((s) => !s.done).map((s) => s.text), ['Update the test', 'Run the tests and commit']);
});

test('the "steps" of "all steps" and "Combine into one step" are said to be the branch\'s commits', () => {
  const join = fs.readFileSync(new URL('../web/src/JoinMethod.jsx', import.meta.url), 'utf8');
  assert.match(join, /'All steps: each of its commits is kept in the main line\\'s history, joined by a merge commit\.'/);
  assert.match(join, /'As one step: its commits are squashed into a single new commit on the main line\.'/);
  assert.match(join, /'Combine into one step instead' : 'Keep all steps instead'/);
});
