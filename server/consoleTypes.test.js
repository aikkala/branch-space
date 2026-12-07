// Run with: npm test
// Where a command runs (terminal, desktop or container): guessed from the command or said by Claude on its run block,
// and shown as a note on the command's card (see server/consoles.js, chatRuns.js and web/src/consoles.js). Consoles
// themselves have no type.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Consoles, asType, consoleTypeOf } from './consoles.js';
import { consolesNote, takeRuns, typeAsked } from './chatRuns.js';

const posix = process.platform !== 'win32';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-types-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  return { dir, work, data: path.join(dir, 'data') };
}

const finished = (consoles, id) => new Promise((resolve) => {
  const check = () => (consoles.items.get(id)?.status !== 'running' ? resolve(consoles.items.get(id)) : setTimeout(check, 30));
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

test('each command has its own type: Claude\'s word beats the guess, and the console keeps none', { skip: !posix }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { askpass: false });
  try {
    const t = consoles.firstTerminal('main');
    assert.equal('type' in t, false);
    assert.equal('typeFixed' in t, false);
    const seen = [];
    consoles.on('terminal', (x) => seen.push(x.type));
    // (`xdg-open` isn't there in a test machine, so the command ends at once: only the type matters.)
    const a = await consoles.start({ command: 'xdg-open x.html 2>/dev/null; true', folder: work, branch: 'main', terminal: t.id });
    assert.equal(a.type, 'desktop');
    await finished(consoles, a.id);
    const b = await consoles.start({ command: 'echo hi', folder: work, branch: 'main', terminal: t.id });
    assert.equal(b.type, 'terminal');
    await finished(consoles, b.id);
    const c = await consoles.start({ command: 'echo hi', folder: work, branch: 'main', terminal: t.id, type: 'container' });
    assert.equal(c.type, 'container');
    await finished(consoles, c.id);
    assert.equal('type' in consoles.terminal(t.id), false);
    assert.deepEqual(seen.filter((x) => x !== undefined), []);
    assert.equal(typeof consoles.setTerminalType, 'undefined');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('old saved consoles that still have type fields load fine, and the fields are ignored and dropped', () => {
  const { dir, data } = setup();
  try {
    const consoles = new Consoles(data, { askpass: false });
    const t = consoles.firstTerminal('main');
    const file = path.join(data, 'consoles.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const x of saved.terminals) Object.assign(x, { type: 'desktop', typeFixed: 'container' });
    fs.writeFileSync(file, JSON.stringify(saved));
    const old = new Consoles(data, { askpass: false });
    assert.equal(old.terminal(t.id).name, t.name);
    assert.equal('type' in old.terminal(t.id), false);
    assert.equal('typeFixed' in old.terminal(t.id), false);
    assert.equal('type' in old.terminalView(old.terminal(t.id)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude is told which consoles are free or busy, but not any type', () => {
  assert.equal(consolesNote([{ name: 'Console', running: null }]), '');
  const note = consolesNote([{ name: 'Console', running: null }, { name: 'plots', type: 'desktop', running: null }, { name: 'box', type: 'container', running: null }]);
  assert.match(note, /"plots": free/);
  assert.match(note, /"box": free/);
  assert.match(note, /"Console": free/);
  assert.doesNotMatch(note, /desktop|container/);
  // (A lone console that is busy is still listed.)
  assert.match(consolesNote([{ name: 'Console', running: { command: 'npm run dev', startedAt: 0 } }], 5000), /"Console": running `npm run dev`/);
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
