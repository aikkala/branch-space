// Run with: npm test
// The task list and its windows (tour screens tasks, tasks-end, tasks-autopilot, task-open, task-edit): what is in
// progress, what a waiting or skipped task says and offers, and the Edit task window laid out like New task.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { otherWork, promptTitle, workingWords } from '../web/src/tasksInProgress.js';
import { modelChoice, sameModel } from '../web/src/taskModel.js';

const read = (f) => fs.readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');

test('Claude\'s work without a task of its own is listed as in progress, its task\'s own job is not listed twice', () => {
  const plan = { steps: [{ text: 'a', done: true }, { text: 'b', done: true }, { text: 'c', done: true }, { text: 'd' }, { text: 'e' }] };
  const jobs = {
    'feature/time': { branch: 'feature/time', status: 'running', kind: 'task', prompt: 'Greet people by the time of day: "Good morning".\nMore.', plan, activity: 'Running the tests', startedAt: 2 },
    'feature/task': { branch: 'feature/task', status: 'running', kind: 'task', prompt: 'The task’s own job', startedAt: 1 },
    'feature/done': { branch: 'feature/done', status: 'done', kind: 'task', prompt: 'Finished' },
    'autopilot/x': { branch: 'autopilot/x', status: 'running', kind: 'catch-up', purpose: 'gather', mergeSource: 'feature/task' },
    'feature/pr': { branch: 'feature/pr', status: 'running', kind: 'resolve', mergeSource: 'main', startedAt: 0 },
  };
  const tasks = [{ id: '1', status: 'building', branch: 'feature/task' }, { id: '2', status: 'waiting', branch: null }];
  assert.deepEqual(otherWork(tasks, jobs), [
    { branch: 'feature/pr', title: 'Resolving the merge of main', count: null, activity: null },
    { branch: 'feature/time', title: 'Greet people by the time of day: "Good morning".', count: '3/5', activity: 'Running the tests' },
  ]);
  assert.deepEqual(otherWork([], {}), []);
  assert.equal(workingWords({ plan }), 'Claude working · 3/5');
  assert.equal(workingWords(null), 'Claude working');
  assert.equal(promptTitle('## Heading\n\nbody'), 'Heading');
  assert.equal(promptTitle('x'.repeat(100), 20), `${'x'.repeat(19)}…`);
});

test('the Edit task window\'s model: kept as a pick, compared by model and reasoning level', () => {
  assert.equal(modelChoice(null), null);
  assert.equal(modelChoice({ model: '', effort: '', by: 'person' }), null);
  assert.deepEqual(modelChoice({ model: 'opus', effort: 'high', by: 'plan', why: 'hard' }), { model: 'opus', effort: 'high' });
  assert.ok(sameModel(null, { model: '', effort: '' }));
  assert.ok(!sameModel(null, { model: 'opus', effort: '' }));
  assert.ok(sameModel({ model: 'opus' }, { model: 'opus', effort: '' }));
});

test('picking for autopilot: no hint box over the list; what comes along is hover text; the box says what the usage limit and the gather tick box do', () => {
  const panel = read('TasksPanel.jsx');
  assert.doesNotMatch(panel, /pick-hint|Pick all|Pick none|Click the tasks autopilot should build/);
  assert.doesNotMatch(read('styles.css'), /\.pick-hint/);
  assert.match(panel, /const PICK_ALONG_TITLE = '[^']*If a picked task builds on another task, that one comes along and is built first\.'/);
  assert.match(panel, /<label title=\{PICK_ALONG_TITLE\}>\s*<input type="radio" name="autopilot-which"[\s\S]{0,200}?\/>\s*\{' '\}Only the tasks I pick/);
  assert.match(panel, /<p className="muted" title=\{PICK_ALONG_TITLE\}>Pick them in the list below/);
  // The options box: the usage limit line, and what unticking "one new branch" means.
  const from = panel.indexOf('<div className="autopilot-choose small">');
  const box = panel.slice(from, panel.indexOf('{leftover && (', from));
  assert.match(box, /\{limitWords\(autopilot\)\}/);
  assert.match(box, /\{!gather && <> \(unticked: each task stays on a branch of its own, to merge one by one\)<\/>\}/);
  assert.match(panel, /const GATHER_TITLE = 'Ticked: [^']*Unticked: [^']*'/);
  assert.match(panel, /When Claude reaches its usage limit, autopilot pauses until the limit resets, then carries on/);
  assert.match(panel, /When Claude reaches its usage limit, autopilot stops/);
});

/** Elements from the page's modules rendered to HTML: `list` is [[module, name, props]]; null without the dev packages. */
async function render(list) {
  globalThis.window ??= { location: { pathname: '/', search: '', hash: '' }, innerWidth: 1280, innerHeight: 800, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} };
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return null;
  }
  const server = await vite.createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const out = [];
    for (const [file, name, props] of list) {
      const mod = await server.ssrLoadModule(file);
      out.push(renderToStaticMarkup(createElement(mod[name], props)));
    }
    return out;
  } finally {
    await server.close();
  }
}

const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const noop = () => {};
const base = { base: 'main', deps: null, dependsOn: null, why: null, note: null };

test('rendered: the task list, the open task and the Edit task window', async (t) => {
  const tasks = [
    { ...base, id: '5', title: 'Add a farewell function', prompt: 'Add farewell(name).', status: 'waiting', branch: null },
    { ...base, id: '6', title: 'Make the README friendlier', prompt: 'Rewrite README.md.', status: 'waiting', branch: null },
    { ...base, id: '2', title: 'Make it better', prompt: 'Make it better.', status: 'skipped', branch: null, note: 'Too vague.' },
    { ...base, id: '9', title: 'A task Claude builds', prompt: 'Build.', status: 'building', branch: 'feature/built' },
  ];
  const jobs = {
    'feature/built': { branch: 'feature/built', status: 'running', kind: 'task', plan: { steps: [{ text: 'a', done: true }, { text: 'b' }] } },
    'feature/time-of-day': { branch: 'feature/time-of-day', status: 'running', kind: 'task', prompt: 'Greet people by the time of day.', plan: { steps: [{ text: 'a', done: true }, { text: 'b', done: true }, { text: 'c', done: true }, { text: 'd' }, { text: 'e' }] } },
  };
  const waiting = tasks[0];
  const html = await render([
    ['/web/src/TasksPanel.jsx', 'TasksPanel', {
      tasks: { tasks, plan: {}, autopilot: {} }, open: true, jobs, branches: ['main'], defaultBranch: 'main',
      onOpen: noop, onMinimize: noop, onNew: noop, onClickTask: noop, onPlan: noop, onAutopilot: noop, onShowBranch: noop,
      onMove: noop, onRetryTask: noop, onRemoveTask: noop,
    }],
    ['/web/src/TasksPanel.jsx', 'TasksPanel', { tasks: { tasks, plan: {}, autopilot: {} }, open: false, jobs, onOpen: noop, onNew: noop }],
    ['/web/src/Dialogs.jsx', 'TaskDialog', {
      task: waiting, hasBranch: false, branches: ['main'], defaultBranch: 'main', sendTargets: [{ id: 'p2', name: 'bike-fit' }], onSend: noop,
      onCancel: noop, onBuild: noop, onRemove: noop, onRetry: noop, onEdit: noop, onModel: noop, onShowBranch: noop,
    }],
    ['/web/src/Dialogs.jsx', 'TaskDialog', {
      task: { ...waiting, model: { model: 'opus', effort: 'high', by: 'person' } }, editing: true, hasBranch: false, branches: ['main'], defaultBranch: 'main',
      onCancel: noop, onBuild: noop, onRemove: noop, onRetry: noop, onEdit: noop, onModel: noop, onShowBranch: noop,
    }],
    ['/web/src/Dialogs.jsx', 'NewTaskDialog', { branches: ['main'], defaultBranch: 'main', initialBase: 'main', onCancel: noop, onSubmit: noop }],
  ]);
  if (!html) return t.skip('the development packages are not installed');
  const [list, pill, open, edit, newTask] = html;

  // Up next: no "Waiting" on every row; the row starts with where it is built.
  assert.doesNotMatch(text(list), /Waiting/);
  assert.match(text(list), /Add a farewell function #5 from main · /);
  // In progress: the task Claude builds, with its plan's count, and Claude's other work, linking to its branch.
  const progress = list.slice(list.indexOf('>In progress<'), list.indexOf('>Up next<'));
  assert.match(text(progress), /A task Claude builds #9 Claude working · 1\/2 · feature\/built/);
  assert.match(text(progress), /Greet people by the time of day\. Claude working · 3\/5 · feature\/time-of-day/);
  assert.match(progress, /title="Show feature\/time-of-day, where Claude is working/);
  assert.match(text(pill), /2 in progress/);
  // Skipped by Claude: Edit, Retry and Remove on the row.
  const skipped = list.slice(list.indexOf('>Skipped by Claude<'));
  assert.match(skipped, /<span class="task-row-actions"><button[^>]*>Edit<\/button><button[^>]*>Retry<\/button><button class="danger"[^>]*>Remove<\/button><\/span>/);

  // The open task: its title in the heading, Remove at the far left of the button row, and the project named on the send button.
  assert.match(open, /<h2 class="task-head"><span class="task-head-ask">Build this task\?<\/span><span class="task-head-title">Add a farewell function <span class="task-id">#5<\/span><\/span><\/h2>/);
  assert.doesNotMatch(open, /task-remove-row/);
  assert.match(open, /<div class="actions task-actions"[^>]*><button class="danger"[^>]*>Remove task<\/button><span class="spacer"><\/span><span class="task-actions-main"[^>]*><button[^>]*>Cancel<\/button>/);
  assert.match(open, /<button[^>]*class="primary"[^>]*>Build it now<\/button><\/span><\/div>/);
  assert.doesNotMatch(open, /Plan and build/); // no model options here: a plain button, no ▾ menu
  assert.match(open, />Send it to bike-fit<\/button>/);
  assert.doesNotMatch(open, /Send it there/);

  // Edit task: the same order as New task (where Claude builds it, then what it asks for, then the model), plus the title.
  const at = (h, words) => words.map((w) => h.indexOf(w));
  const editOrder = at(edit, ['Edit this task', 'class="task-from"', 'task-title-edit', 'What should be done?', 'class="model-pick-line']);
  assert.ok(editOrder.every((i, n) => i >= 0 && (n === 0 || i > editOrder[n - 1])), `Edit task in order: ${editOrder}`);
  const newOrder = at(newTask, ['class="task-from"', 'What should be done?', 'class="model-pick-line']);
  assert.ok(newOrder.every((i, n) => i >= 0 && (n === 0 || i > newOrder[n - 1])), `New task in order: ${newOrder}`);
  assert.match(edit, /<input class="plain task-title-edit"[^>]*value="Add a farewell function"/);
  assert.match(text(edit), /Model: Opus · high reasoning/);
});

test('editing a task can change its title; changing only the description gives it a new one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-task-title-'));
  let server;
  let project;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0, downloadSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const api = `http://127.0.0.1:${server.address().port}/api`;
    const post = async (url, body) => {
      const res = await fetch(`${api}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      assert.equal(res.status, 200, json.error);
      return json;
    };
    const { task } = await post('/tasks', { prompt: 'Add a farewell function', base: 'main' });
    const titleOf = (r) => r.tasks.tasks.find((x) => x.id === task.id).title;
    assert.equal(titleOf(await post('/tasks/edit', { id: task.id, title: 'Say goodbye' })), 'Say goodbye');
    // A new description and a title of the person's own, together: the title is the person's.
    assert.equal(titleOf(await post('/tasks/edit', { id: task.id, prompt: 'Add a farewell, with a test', title: 'Farewell' })), 'Farewell');
    // Only the description: the title follows it, as before.
    assert.equal(titleOf(await post('/tasks/edit', { id: task.id, prompt: 'Add a shout function' })), 'Add a shout function');
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
