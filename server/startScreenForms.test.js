// Run with: npm test — the start screen's forms say what they will do and why a button is off: New project, Download,
// Open, Put on GitHub, the GitHub sign-in and the project menu (web/src/Launcher.jsx, launcherChoice.js,
// PutOnGithub.jsx, GithubSignIn.jsx, Projects.jsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHOICES, downloadBlocked, joinFolder, newProjectBlocked } from '../web/src/launcherChoice.js';

const read = (f) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');
const launcher = read('Launcher.jsx');
const css = read('styles.css');
const between = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));

test('the folder a project goes into is the chosen folder and its name', () => {
  assert.equal(joinFolder('~/code', 'app'), '~/code/app');
  assert.equal(joinFolder(' ~/code/ ', ' app '), '~/code/app');
  assert.equal(joinFolder('/', 'app'), '/app');
  assert.equal(joinFolder('~/code', ''), '~/code');
});

test('"Make and open" and "Download and open" say why they are off, and nothing when they are on', () => {
  assert.match(newProjectBlocked({ name: '', parent: '~/code' }), /project name/);
  assert.match(newProjectBlocked({ name: 'app', parent: ' ' }), /folder/);
  assert.match(newProjectBlocked({ busy: true, name: 'app', parent: '~' }), /being made/);
  assert.equal(newProjectBlocked({ name: 'app', parent: '~/code' }), null);
  assert.match(downloadBlocked({ url: '', name: 'x', parent: '~' }), /repository address/);
  assert.match(downloadBlocked({ url: 'a/b', name: '', parent: '~' }), /folder name/);
  assert.match(downloadBlocked({ busy: true, url: 'a/b', name: 'b', parent: '~' }), /download is running/);
  assert.equal(downloadBlocked({ url: 'a/b', name: 'b', parent: '~' }), null);
  // The reasons are the buttons' hover text.
  assert.match(launcher, /disabled=\{!!why\}\s*\n\s*title=\{why \?\?/);
  assert.match(launcher, /onClick=\{submit\} disabled=\{!!why\} title=\{why \?\?/);
});

test('New project: the GitHub sign-in only shows once "Also put it on GitHub" is ticked', () => {
  const option = between(launcher, 'function GithubOption', '\n}\n');
  assert.match(option, /\{choice\.on && github && !github\.ready && \(github\.problem/);
});

test('New project: an example placeholder that looks empty, and the full folder it goes into', () => {
  assert.match(launcher, /placeholder="e\.g\. my-project"/);
  assert.match(css, /\.card input::placeholder[^{]*\{[^}]*font-style: italic/);
  const card = between(launcher, 'function NewProjectCard', '\n}\n');
  assert.match(card, /It goes into <code>\{joinFolder\(parent, name\.trim\(\)\)\}<\/code>/);
});

test('the start screen\'s subtitle only shows on the first view', () => {
  assert.match(launcher, /\{choice === null && <p className="muted">Choose a project to work on\.<\/p>\}/);
});

test('Download: blank folder name means the repository\'s, a Choose… button, and what private repositories need', () => {
  const card = between(launcher, 'function CloneCard', '\n}\n');
  assert.match(card, /left blank, it is named after the repository/);
  assert.match(card, /\(nameTouched && name\.trim\(\)\) \|\| fromUrl/);
  assert.match(card, />Choose…<\/button>/);
  assert.match(card, /<FolderBrowser start=\{parent\} onPick=/);
  assert.match(card, /A private repository needs/);
  assert.doesNotMatch(card, /\n\s*<form\b/, 'no form: the folder browser has its own, and forms cannot hold forms');
});

test('Open: opening a project is the main action, making a folder one is a quieter link, and no second Close', () => {
  const browser = between(launcher, 'function FolderBrowser', '\n}\n');
  assert.doesNotMatch(browser, /className="wide"[^>]*>\s*Make this folder a project/);
  assert.match(browser, /className="link" onClick=\{\(\) => onOpen\(dir\.path\)\}/);
  assert.doesNotMatch(browser, /'Close'/);
  assert.doesNotMatch(between(launcher, "choice === 'open' &&", '</section>'), /onClose=/);
});

test('on a phone the three ways to start come first, side by side with short titles', () => {
  for (const c of CHOICES) assert.ok(c.short && c.short.length <= 14, `${c.id} has a short title`);
  assert.match(launcher, /\{choice === null && phone && choiceTiles\}/);
  assert.ok(launcher.indexOf('phone && choiceTiles') < launcher.indexOf('recent-projects"'));
  assert.match(css, /\.launcher-choices\.compact \.choice-tiles \{ grid-template-columns: repeat\(3/);
});

test('Put on GitHub says it will be private unless public is picked, also before signing in', () => {
  const src = read('PutOnGithub.jsx');
  assert.doesNotMatch(src, /if you like/);
  assert.match(src, /private \(the default\) or public/);
  assert.match(src, /Close this window without putting the project on GitHub\. A GitHub sign-in already started keeps waiting/);
});

test('GitHub sign-in says that closing leaves it waiting and Cancel sign-in stops it', () => {
  assert.match(read('GithubSignIn.jsx'), /Closing the window leaves the sign-in waiting for the code; Cancel sign-in stops it\./);
});

test('project menu: why Close is off, what ↗ does, and how its list relates to Recent projects', () => {
  const src = read('Projects.jsx');
  assert.match(src, /\{busyHere > 0 && <span className="menu-action-note">/);
  assert.match(src, /Open \$\{p\.name\} in a new tab/);
  assert.match(src, /Switch this tab to \$\{p\.name\}/);
  // The menu no longer has a note on switch vs ↗ (a7176408): each link's hover text says what it does.
  assert.doesNotMatch(src, /A name switches this tab; ↗ opens it in a new tab\./);
  assert.match(src, /Open now/);
  assert.match(src, /The start screen lists the same ones first under Recent projects/);
  assert.match(launcher, /the same ones a project's menu lists at its top/);
});
