// Run with: npm test
// The type of a console (terminal, desktop or container): guessed from the command, said by Claude, set by hand, and
// told to Claude (see server/consoles.js and chatRuns.js).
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

test('a new console is a terminal, and follows what its latest command is', { skip: !posix }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { askpass: false });
  try {
    const t = consoles.firstTerminal('main');
    assert.equal(t.type, 'terminal');
    assert.equal(t.typeFixed, null);
    const seen = [];
    consoles.on('terminal', (x) => seen.push(x.type));
    // (`xdg-open` isn't there in a test machine, so the command ends at once: only the type matters.)
    const a = await consoles.start({ command: 'xdg-open x.html 2>/dev/null; true', folder: work, branch: 'main', terminal: t.id });
    assert.equal(a.type, 'desktop');
    assert.equal(consoles.terminal(t.id).type, 'desktop');
    await finished(consoles, a.id);
    const b = await consoles.start({ command: 'echo hi', folder: work, branch: 'main', terminal: t.id });
    assert.equal(b.type, 'terminal');
    assert.equal(consoles.terminal(t.id).type, 'terminal');
    await finished(consoles, b.id);
    assert.deepEqual(seen, ['desktop', 'terminal']);
    // Claude's word beats the guess, for that command only.
    const c = await consoles.start({ command: 'echo hi', folder: work, branch: 'main', terminal: t.id, type: 'container' });
    assert.equal(c.type, 'container');
    assert.equal(consoles.terminal(t.id).type, 'container');
    await finished(consoles, c.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the person can set a console\'s type by hand, and it stays until they let it follow its commands again', { skip: !posix }, async () => {
  const { dir, work, data } = setup();
  const consoles = new Consoles(data, { askpass: false });
  try {
    const t = consoles.firstTerminal('main');
    const seen = [];
    consoles.on('terminal', (x) => seen.push(x.type));
    assert.equal(consoles.setTerminalType(t.id, 'container').type, 'container');
    const a = await consoles.start({ command: 'echo hi', folder: work, branch: 'main', terminal: t.id });
    assert.equal(a.type, 'container');
    await finished(consoles, a.id);
    // (Even a command that looks like it opens a window, or Claude saying otherwise, doesn't change what they set.)
    const b = await consoles.start({ command: 'true # firefox', folder: work, branch: 'main', terminal: t.id, type: 'desktop' });
    assert.equal(b.type, 'container');
    await finished(consoles, b.id);
    assert.equal(consoles.terminal(t.id).type, 'container');
    // Back to following its commands: here its latest ran as a container, so that stays until the next one.
    const back = consoles.setTerminalType(t.id, 'auto');
    assert.equal(back.typeFixed, null);
    const c = await consoles.start({ command: 'echo hi', folder: work, branch: 'main', terminal: t.id });
    assert.equal(c.type, 'terminal');
    await finished(consoles, c.id);
    assert.throws(() => consoles.setTerminalType(t.id, 'spaceship'), /Terminal, Desktop or Container/);
    assert.throws(() => consoles.setTerminalType('nope', 'desktop'), /isn't there/);
    assert.ok(seen.includes('container'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the type is kept when the app restarts, and old consoles without one are terminals', () => {
  const { dir, data } = setup();
  try {
    const consoles = new Consoles(data, { askpass: false });
    const t = consoles.firstTerminal('main');
    consoles.setTerminalType(t.id, 'desktop');
    const again = new Consoles(data, { askpass: false });
    assert.equal(again.terminal(t.id).type, 'desktop');
    assert.equal(again.terminal(t.id).typeFixed, 'desktop');
    const file = path.join(data, 'consoles.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const x of saved.terminals) delete x.type, delete x.typeFixed;
    fs.writeFileSync(file, JSON.stringify(saved));
    const old = new Consoles(data, { askpass: false });
    assert.equal(old.terminal(t.id).type, 'terminal');
    assert.equal(old.terminal(t.id).typeFixed, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude is told which consoles use the desktop or a container', () => {
  assert.equal(consolesNote([{ name: 'Console', type: 'terminal', running: null }]), '');
  const note = consolesNote([{ name: 'Console', type: 'terminal', running: null }, { name: 'plots', type: 'desktop', running: null }, { name: 'box', type: 'container', running: null }]);
  assert.match(note, /"plots" \(a desktop console: its commands use the person's screen\): free/);
  assert.match(note, /"box" \(a container console: its commands run inside a container\): free/);
  assert.match(note, /"Console": free/);
  // (A lone desktop console is worth telling about, too.)
  assert.match(consolesNote([{ name: 'Console', type: 'desktop', running: null }]), /desktop console/);
});

// ---- the page's words for the types (web/src/consoles.js) ----

test('the page says plainly where a command runs', async () => {
  const { TYPE_CHOICES, typeNote, typeOf, typeWords } = await import('../web/src/consoles.js');
  assert.equal(typeOf({ type: 'desktop' }), 'desktop');
  assert.equal(typeOf({ type: 'container' }), 'container');
  assert.equal(typeOf({ type: 'whatever' }), 'terminal');
  assert.equal(typeOf({}), 'terminal');
  assert.equal(typeOf(null), 'terminal');
  assert.deepEqual(['terminal', 'desktop', 'container'].map((x) => typeWords(x).label), ['Terminal', 'Desktop', 'Container']);
  assert.equal(typeNote('desktop', 'now'), 'This is using your desktop: look at your screen.');
  assert.match(typeNote('desktop', 'will'), /will use your desktop/);
  assert.match(typeNote('container', 'now'), /inside a container/);
  assert.equal(typeNote('terminal', 'now'), null);
  assert.equal(typeNote(undefined, 'will'), null);
  assert.deepEqual(TYPE_CHOICES.map((c) => c.value), ['terminal', 'desktop', 'container', 'auto']);
});
