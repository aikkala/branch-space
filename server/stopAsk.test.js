// Run with: npm test
// "Stop autopilot" (task list) and "Stop Claude" (branch panel) are one button each. While autopilot builds the task(s)
// they ask first (web/src/StopAsk.jsx, wording and requests in web/src/stopAsk.js); otherwise they stop at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  autopilotBuilds, stopAutopilotAsk, stopAutopilotRequest, stopClaudeArgs, stopClaudeAsk, tasksBuilding,
} from '../web/src/stopAsk.js';

const src = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const t = (id, title, status, branch = null) => ({ id, title, status, branch });

test('the task list asks only while autopilot builds a task, and names it (or how many)', () => {
  assert.deepEqual(stopAutopilotAsk(tasksBuilding([t('1', 'A', 'waiting'), t('2', 'B', 'done', 'feature/b')])), { ask: false }, 'nothing built: stops at once');
  // (a task "building" without a branch yet is not stoppable, so it is not asked about)
  assert.deepEqual(stopAutopilotAsk(tasksBuilding([t('1', 'A', 'building')])), { ask: false });
  const one = stopAutopilotAsk(tasksBuilding([t('1', 'Add a farewell', 'building', 'feature/farewell')]));
  assert.equal(one.ask, true);
  assert.equal(one.title, 'Stop autopilot?');
  assert.equal(one.text, 'Autopilot is building Add a farewell. Stop it too?');
  assert.equal(one.both, 'Stop both');
  assert.equal(one.only, 'Only autopilot');
  assert.match(one.onlyTitle, /current task finishes.*nothing new starts/);
  const two = stopAutopilotAsk(tasksBuilding([t('1', 'A', 'building', 'a'), t('2', 'B', 'building', 'b'), t('3', 'C', 'waiting')]));
  assert.equal(two.text, 'Autopilot is building 2 tasks. Stop them too?');
  assert.equal(two.both, 'Stop both');
  assert.match(two.bothTitle, /stop the 2 tasks it is building/);
  assert.match(two.onlyTitle, /current tasks finish.*nothing new starts/);
});

test('each answer of the task list sends the right request; "only" leaves the running tasks alone', () => {
  assert.deepEqual(stopAutopilotRequest('both'), { on: false, stopRunning: true });
  assert.deepEqual(stopAutopilotRequest('only'), { on: false });
});

test('the branch panel asks only while autopilot is on and builds this branch\'s task', () => {
  const tasks = [t('1', 'A', 'building', 'feature/a'), t('2', 'B', 'waiting', 'feature/b')];
  assert.equal(autopilotBuilds({ on: true }, tasks, 'feature/a'), true);
  assert.equal(autopilotBuilds({ on: false }, tasks, 'feature/a'), false, 'autopilot off');
  assert.equal(autopilotBuilds({ on: true }, tasks, 'feature/b'), false, 'another branch');
  assert.equal(autopilotBuilds({ on: true }, tasks, 'feature/c'), false, 'a branch that is no task');
  assert.equal(autopilotBuilds(undefined, undefined, 'feature/a'), false);
  assert.deepEqual(stopClaudeAsk(false), { ask: false });
  const ask = stopClaudeAsk(true);
  assert.equal(ask.title, 'Stop Claude?');
  assert.equal(ask.text, 'Autopilot is building this task. Stop autopilot too?');
  assert.equal(ask.both, 'Stop both');
  assert.equal(ask.only, 'Only this branch');
  assert.match(ask.onlyTitle, /moves on to the next task/);
  assert.match(ask.bothTitle, /back on the list with its commits, and carries on from its branch when autopilot is started again/, 'as the task list\'s "Stop both"');
});

test('each answer of the branch panel sends the right stop (autopilot off first only for "both")', () => {
  assert.deepEqual(stopClaudeArgs('feature/a', 'both'), ['feature/a', true]);
  assert.deepEqual(stopClaudeArgs('feature/a', 'only'), ['feature/a', false]);
});

// The dialog's own buttons, pressed without a page: the component's hooks are given plain stand-ins, and the buttons are
// found in what it returns.
async function dialogButtons(ask, handlers) {
  const React = await import('react');
  const internals = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentDispatcher;
  const { createServer } = await import('vite');
  const server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'silent', appType: 'custom',
    esbuild: { jsx: 'automatic' }, server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true },
  });
  try {
    const { StopAskDialog } = await server.ssrLoadModule('/web/src/StopAsk.jsx');
    const was = internals.current;
    internals.current = { useState: (v) => [v, () => {}] };
    let tree;
    try {
      tree = StopAskDialog({ ask, ...handlers });
    } finally {
      internals.current = was;
    }
    const found = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      if (n.type === 'button') found.push(n.props);
      walk(n.props?.children);
    };
    walk(tree);
    return found;
  } finally {
    await server.close();
  }
}

test('the dialog has Cancel first, then the two answers (the last is primary); each does its own thing', async (t) => {
  const calls = [];
  let buttons;
  try {
    buttons = await dialogButtons(stopAutopilotAsk(tasksBuilding([{ title: 'A', status: 'building', branch: 'a' }])), {
      onChoose: (c) => calls.push(`choose ${c}`), onCancel: () => calls.push('cancel'),
    });
  } catch (err) {
    if (err.code === 'ERR_MODULE_NOT_FOUND') return t.skip('needs the development packages (npm install)');
    throw err;
  }
  assert.deepEqual(buttons.map((b) => b.children), ['Cancel', 'Only autopilot', 'Stop both']);
  assert.equal(buttons[2].className, 'primary');
  assert.equal(buttons[1].className, undefined);
  assert.match(buttons[1].title, /nothing new starts/);
  assert.match(buttons[2].title, /Switch autopilot off/, 'the long explanation is the hover text');
  buttons[2].onClick();
  buttons[1].onClick();
  assert.deepEqual(calls, ['choose both', 'choose only']);
  buttons[0].onClick();
  assert.deepEqual(calls, ['choose both', 'choose only', 'cancel'], 'Cancel sends nothing');
});

test('the task list and the branch panel have one stop button each, and the question is only drawn once asked', () => {
  const tasks = src('TasksPanel.jsx');
  const panel = src('SidePanel.jsx');
  assert.doesNotMatch(tasks, /Stop autopilot and \{|stopAutopilotAndTasks|stopRunning: true/);
  assert.equal(tasks.match(/■ Stop autopilot/g).length, 2, 'the autopilot box and the leftover pill');
  assert.match(tasks, /stopAsk\.ask \? setStopping\(true\) : onAutopilot\(stopAutopilotRequest\('only'\)\)/);
  assert.match(tasks, /stopping && stopAsk\.ask && \(\s*<StopAsk/);
  assert.doesNotMatch(panel, /■ Stop Claude and autopilot/);
  assert.equal(panel.match(/■ Stop Claude/g).length, 1);
  assert.match(panel, /ask\.ask \? setAsking\(true\) : stop\(\)/);
  assert.match(panel, /asking && ask\.ask && \(\s*<StopAsk/);
  // The server side: autopilot off (and the branch's task marked to carry on) before the job is stopped.
  assert.match(readFileSync(new URL('./project.js', import.meta.url), 'utf8'), /req\.body\.andAutopilot \? tasks\.stopAutopilotWithTask\(branch\) : null;[\s\S]{0,80}job = jobs\.stop\(branch\)/);
});
