// Run with: npm test
// Where a command runs (terminal, desktop or container): guessed from the command or said by Claude on its run block,
// and shown as a note on the command's card or Console tab (see server/consoles.js, chatRuns.js and web/src/consoles.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asType, consoleTypeOf } from './consoles.js';
import { ChatJobs } from './chatJobs.js';
import { takeRuns, typeAsked } from './chatRuns.js';

const posix = process.platform !== 'win32';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-types-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  return { dir, work, data: path.join(dir, 'data') };
}

const finished = (jobs, id) => new Promise((resolve) => {
  const check = () => (jobs.get(id)?.status !== 'running' ? resolve(jobs.get(id)) : setTimeout(check, 30));
  check();
});

test('commands that open a window or a browser are guessed to use the desktop', () => {
  for (const command of [
    'xdg-open report.html', 'firefox http://localhost:3000', 'sudo -u me gedit notes.txt', 'DISPLAY=:0 ./viewer', 'FOO=1 nohup vlc movie.mp4 &',
    'npm test && eog plot.png', 'npx playwright test --headed', 'npx cypress open', 'playwright codegen example.com', 'vite --open',
    'jupyter lab', 'python3 -m webbrowser https://example.com', 'npx electron .', '/usr/bin/inkscape logo.svg',
  ]) assert.equal(consoleTypeOf(command), 'desktop', command);
});

test('commands that run inside a container are guessed to be container commands', () => {
  for (const command of [
    'docker run --rm -it python:3 python app.py', 'docker exec web npm test', 'podman run alpine ls', 'docker compose run --rm app pytest',
    'docker-compose exec db psql', 'devcontainer exec --workspace-folder . npm test', 'sudo docker run hello-world',
  ]) assert.equal(consoleTypeOf(command), 'container', command);
});

test('ordinary commands are not guessed to be anything', () => {
  for (const command of [
    'npm test', 'python position_search.py --limit 10', 'git status', 'docker ps', 'docker compose up', 'docker build .', 'ls | grep code',
    'jupyter lab --no-browser', 'MPLBACKEND=Agg python plot.py', 'echo "open the window"', '', null,
  ]) assert.equal(consoleTypeOf(command), null, String(command));
});

test('asType accepts only the three types', () => {
  assert.equal(asType('Desktop'), 'desktop');
  assert.equal(asType(' container '), 'container');
  assert.equal(asType('terminal'), 'terminal');
  assert.equal(asType('window'), null);
  assert.equal(asType(undefined), null);
});

test('a run block can say where its command runs', () => {
  assert.equal(typeAsked('console="server" type="desktop"'), 'desktop');
  assert.equal(typeAsked("type='Container'"), 'container');
  assert.equal(typeAsked('type=terminal'), 'terminal');
  assert.equal(typeAsked('type="spaceship"'), null);
  assert.equal(typeAsked(''), null);
  const { runs } = takeRuns('This opens a plot on your desktop.\n```run type="desktop"\npython plot.py\n```\n```run\nnpm test\n```');
  assert.deepEqual(runs.map((r) => [r.command, r.type]), [['python plot.py', 'desktop'], ['npm test', null]]);
});

test('each job has its own type: Claude\'s word beats the guess', { skip: !posix }, async () => {
  const { dir, work, data } = setup();
  const jobs = new ChatJobs(data, { pty: false });
  try {
    // (`xdg-open` isn't there in a test machine, so the command ends at once: only the type matters.)
    const a = jobs.start({ command: 'xdg-open x.html 2>/dev/null; true', folder: work, branch: 'main' });
    assert.equal(a.type, 'desktop');
    await finished(jobs, a.id);
    const b = jobs.start({ command: 'echo hi', folder: work, branch: 'main' });
    assert.equal(b.type, 'terminal');
    await finished(jobs, b.id);
    const c = jobs.start({ command: 'echo hi', folder: work, branch: 'main', type: 'container' });
    assert.equal(c.type, 'container');
    await finished(jobs, c.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude\'s chat setup still tells it to mark run blocks with type="desktop" or type="container"', async () => {
  const { runHowTo } = await import('./chatRuns.js');
  const text = runHowTo();
  assert.match(text, /```run type="desktop"```/);
  assert.match(text, /type="container"/);
  assert.doesNotMatch(text, /Each console has a type/);
});

// ---- the page's words for the types (web/src/consoles.js) ----

test('the page says plainly where a command runs', async () => {
  const page = await import('../web/src/consoles.js');
  const { typeNote } = page;
  for (const gone of ['TYPE_CHOICES', 'typeOf', 'typeWords']) assert.equal(page[gone], undefined, gone);
  assert.equal(typeNote('desktop', 'now'), 'This is using your desktop: look at your screen.');
  assert.match(typeNote('desktop', 'will'), /will use your desktop/);
  assert.match(typeNote('container', 'now'), /inside a container/);
  assert.equal(typeNote('terminal', 'now'), null);
  assert.equal(typeNote(undefined, 'will'), null);
  assert.equal(typeNote('container', 'was'), 'This ran inside a container.');
  assert.equal(typeNote('desktop', 'was'), 'This used your desktop.');
});
