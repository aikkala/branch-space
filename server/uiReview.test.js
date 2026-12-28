// Run with: npm test
// Fixes from a review of the page: Settings' buttons line up with the pickers; the account picker lists only accounts
// (adding or removing them is the link beside it) and every drop-down list is drawn dark; the New task window folds
// building now into one "Add and build" button with a small menu; a draft is changed with "Edit", like other tasks;
// the branch panel's steps have no "Claude" tags, no separate live output box, and no list of changed files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { git } from './git.js';
import { Repo } from './repo.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const css = read('styles.css');
const dialogs = read('Dialogs.jsx');
const rule = (selector) => {
  // A rule of its own (at the start of a line), not the end of a longer selector.
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `no rule for ${selector}`);
  return css.slice(at, css.indexOf('}', at));
};

test('Settings: the words take the free width and the control sits at the right edge at its own width; only pickers and number boxes share one width', () => {
  // The words take what is left; the control is as wide as its content, pinned right.
  assert.match(rule('.setting-text'), /flex: 1 1 0/);
  assert.match(rule('.settings .setting-control'), /align-items: flex-end;[^}]*flex: none;/);
  assert.doesNotMatch(rule('.settings .setting-control'), /width: var\(/);
  assert.doesNotMatch(css, /--setting-control-width/);
  // Buttons keep their own width, at the branch panel's compact size (.panel .card-row > button), not stretched.
  const button = rule('.settings .setting-control > button');
  assert.match(button, /width: auto;/);
  // Every button the same height, padding and font size, with one shared minimum width; longer labels grow past it.
  assert.match(button, /padding: 8px 14px; font-size: 13\.5px; line-height: 1\.3;/);
  assert.match(button, /min-width: var\(--setting-button-min-width\)/);
  assert.match(rule('.settings'), /--setting-button-min-width: 110px/);
  // "Models Claude may use": the group stays right, its ticks are left-aligned into one column.
  assert.match(rule('.settings .setting-control.plan-models-ticks'), /align-items: flex-start/);
  assert.doesNotMatch(css, /\.settings \.setting-control > :is\(button/);
  // Pickers and number boxes share one width (wider for the Claude models pair, so "Claude Code's default" fits).
  assert.match(rule('.settings'), /--setting-field-width: 160px/);
  assert.match(rule('.settings .setting-control > select, .settings .setting-control .account-picker .plain-select'), /width: var\(--setting-field-width\)/);
  assert.match(rule('.settings .setting-number'), /width: var\(--setting-field-width\)/);
  assert.match(rule('.settings .model-row'), /--setting-field-width: 190px/);
  // The old one-off widths are gone: only a button after a <p> got the pickers' width.
  assert.doesNotMatch(css, /\.setting-row > p \+ button/);
  assert.doesNotMatch(css, /\.settings \.setting-row \.plain-select \{/);
  // The rows that used to differ: a button after a summary, after a plain sentence, and the update status.
  const settings = read('Settings.jsx');
  assert.match(settings, /<SettingRow name="What the app did lately"[^>]*>\s*<button onClick=\{\(\) => setShowingLog\(true\)\}>/);
  assert.match(settings, /hint=\{status\}[^>]*>\s*\{button\}\s*<\/SettingRow>/);
  assert.match(settings, /<SettingRow className=\{`setting-summary[\s\S]*?<button onClick=\{onChange\}/, 'How the code runs: Change… in the slot');
  assert.match(settings, /<SettingRow name=\{project\.links\?\.length \? 'In use' : 'None picked'\}[\s\S]*?<button onClick=\{\(\) => setEditing\('links'\)\}>Change…<\/button>/, 'Projects this one uses: Change… in the slot');
});

test('the account picker lists only accounts; adding or removing them is the link beside it', () => {
  const accounts = read('Accounts.jsx');
  const picker = accounts.slice(accounts.indexOf('export function AccountPicker'), accounts.indexOf('export const usableAccounts'));
  assert.doesNotMatch(picker, /Add or remove accounts/);
  assert.doesNotMatch(picker, /onManage/);
  // The link is still there in Settings, and on the start screen.
  assert.match(accounts, /<button className="link" onClick=\{onManage\}>Add or remove accounts…<\/button>/);
  assert.match(read('Launcher.jsx'), /Claude accounts…<\/button>/);
});

test('every drop-down list is drawn in the theme\'s window colour and words (dark, but light in the light themes)', () => {
  assert.match(rule('select'), /color-scheme: var\(--color-scheme, dark\)/);
  assert.match(css, /:root\[data-tone="light"\] \{[^}]*--color-scheme: light;/);
  const options = rule('select option, select optgroup');
  assert.match(options, /background-color: var\(--c-modal-bg\)/);
  assert.match(options, /color: var\(--text\)/);
});

test('New task: building now is one "Add and build" button, with "Build now" and "Plan and build" in its menu', () => {
  const form = dialogs.slice(dialogs.indexOf('export function NewTaskDialog'), dialogs.indexOf('export function AddAndBuild'));
  const actions = form.slice(form.indexOf('<div className="actions new-task-actions'), form.indexOf('</form>'));
  assert.doesNotMatch(actions, /Add and build now|Add, plan and build/);
  assert.match(actions, /<AddAndBuild planBuild=\{planBuild\}[\s\S]*onBuild=\{\(e\) => submit\(e, true\)\} onPlanBuild=\{\(e\) => submit\(e, true, true\)\}/);
  // One row: quiet links on the left ("Talk it over first", "Save as draft"), then the buttons: Cancel, Add and
  // build, and Add to the list (the main one).
  const order = ['<div className="actions new-task-actions', 'Not ready?', 'Talk it over first', 'Save as draft', '>Cancel<', '<AddAndBuild', "'Add to the list'"].map((w) => actions.indexOf(w));
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), `buttons in order: ${order}`);
  const menu = dialogs.slice(dialogs.indexOf('export function AddAndBuild'), dialogs.indexOf('/**\n * Clicked a task on the list'));
  assert.match(menu, /role="menu"/);
  assert.match(menu, /Build now/);
  assert.match(menu, /✦ Plan and build/);
  // Without "Plan and build" (a model picked, or Settings has Claude choose none) it builds straight away.
  assert.match(menu, /if \(!planBuild\) \{\s*return <button type="button" onClick=\{onBuild\}/);
  // Escape closes the menu, not the window under it.
  assert.match(menu, /window\.addEventListener\('keydown', key, true\)/);
  assert.match(menu, /e\.stopPropagation\(\)/);
});

test('a draft (or Claude\'s suggestion) is changed with "Edit", like a task waiting on the list', () => {
  assert.doesNotMatch(dialogs, /Keep writing|>Change it</);
  const task = dialogs.slice(dialogs.indexOf('export function TaskDialog'));
  const edits = task.match(/onClick=\{\(\) => setEditing\(true\)\}[^>]*>Edit<\/button>/g) ?? [];
  assert.equal(edits.length, 3, 'draft, suggested and waiting tasks');
});

test('the branch panel: Claude\'s steps carry no "Claude" tags and no separate live output box', () => {
  const steps = read('BuildSteps.jsx');
  assert.doesNotMatch(steps, /term-who/);
  assert.doesNotMatch(steps, /Live output/);
  assert.doesNotMatch(css, /\.term-who|\.term-live/);
  // A command still running folds what it printed so far, like any command's output.
  assert.match(steps, /show output so far/);
  assert.match(steps, /\{open && <pre className="term-output">\{live\.cut/);
  // Finished commands keep their output folded away until asked.
  assert.match(steps, /const \[open, setOpen\] = useState\(false\);/);
  assert.match(steps, /▸ show output \(/);
});

test('the branch panel keeps the list of changes since the main line, without the list of changed files', () => {
  const panel = read('SidePanel.jsx');
  const branchPanels = panel.slice(0, panel.indexOf('function CommitPanel'));
  assert.doesNotMatch(branchPanels, /diffstat/);
  assert.match(branchPanels, /`Changes since \$\{details\.comparedTo\}`/);
  assert.match(branchPanels, /<ul className="commits">/);
  // A single commit's panel still says what it changed.
  assert.match(panel.slice(panel.indexOf('function CommitPanel')), /<pre className="diffstat">\{info\.diffstat\}<\/pre>/);
});

test('a branch\'s details list its commits since the main line, without working out the changed files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-details-'));
  const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
  const commit = async (file, text, message) => {
    fs.writeFileSync(path.join(dir, file), text);
    await git(['add', file], { cwd: dir });
    await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
  };
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit('a.txt', '1', 'Start');
    await git(['checkout', '-q', '-b', 'feature/x'], { cwd: dir });
    await commit('b.txt', '2', 'Add b');
    await commit('c.txt', '3', 'Add c');
    const details = await new Repo(dir).details('feature/x', 'main');
    assert.deepEqual(details.commits.map((c) => c.subject), ['Add c', 'Add b']);
    assert.equal('diffstat' in details, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
