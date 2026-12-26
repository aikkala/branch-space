// Run with: npm test — the line saying the project folder's dependencies aren't installed (see missingDeps.js): one
// case per ecosystem, a set-up folder that gives no line, and how commands and the chat's Claude hear it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatStandingSections, chatSystemPrompt, turnPrompt } from './chat.js';
import { runHowTo } from './chatRuns.js';
import { missingDeps, missingDepsLines, missingDepsNote, missingDepsPrep } from './missingDeps.js';
import { poetryEnvName } from './projectEnv.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-missingdeps-'));
const write = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const pkg = (dir, extra = {}) => write(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', ...extra }));

/** A project folder and an empty home and environment, so nothing of this computer's is looked at. */
function world() {
  const tmp = tmpDir();
  const dir = path.join(tmp, 'project');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const env = { PATH: '', XDG_CACHE_HOME: path.join(home, '.cache'), XDG_CONFIG_HOME: path.join(home, '.config') };
  const look = (opts = {}) => missingDeps(dir, { home, env, ...opts });
  const lines = (opts) => missingDepsLines(look(opts));
  return { tmp, dir, home, env, look, lines, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

const has = (cmd) => {
  try {
    execFileSync(cmd, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

test('npm: a lock file without node_modules says so, with the exact command', () => {
  const w = world();
  try {
    pkg(w.dir);
    write(path.join(w.dir, 'package-lock.json'), '{}');
    assert.deepEqual(w.lines(), [
      'Branch Space: this folder has no node_modules (package-lock.json says npm), so its packages aren\'t installed; run `npm ci` here to install them.',
    ]);
    fs.mkdirSync(path.join(w.dir, 'node_modules'));
    assert.deepEqual(w.lines(), [], 'installed: nothing to say');
  } finally {
    w.done();
  }
});

test('pnpm, Yarn classic, Yarn Berry and Bun each name their own install command', () => {
  const cases = [
    { files: { 'pnpm-lock.yaml': '' }, want: /\(pnpm-lock\.yaml says pnpm\).*`pnpm install --frozen-lockfile`/ },
    { files: { 'yarn.lock': '' }, want: /\(yarn\.lock says Yarn\).*`yarn install --frozen-lockfile`/ },
    { files: { 'yarn.lock': '', '.yarnrc.yml': 'nodeLinker: node-modules\n' }, want: /\(yarn\.lock says Yarn\).*`yarn install --immutable`/ },
    { files: { 'bun.lock': '' }, want: /\(bun\.lock says Bun\).*`bun install --frozen-lockfile`/ },
    { files: { 'bun.lockb': '' }, want: /\(bun\.lockb says Bun\).*`bun install --frozen-lockfile`/ },
  ];
  for (const c of cases) {
    const w = world();
    try {
      pkg(w.dir);
      for (const [f, text] of Object.entries(c.files)) write(path.join(w.dir, f), text);
      const lines = w.lines();
      assert.equal(lines.length, 1, Object.keys(c.files).join(', '));
      assert.match(lines[0], c.want);
    } finally {
      w.done();
    }
  }
});

test('Yarn Plug\'n\'Play installed without node_modules, and a linked node_modules, count as installed', () => {
  const w = world();
  try {
    pkg(w.dir, { packageManager: 'yarn@4.1.0' });
    write(path.join(w.dir, 'yarn.lock'));
    write(path.join(w.dir, '.pnp.cjs'));
    assert.deepEqual(w.lines(), []);
    fs.rmSync(path.join(w.dir, '.pnp.cjs'));
    assert.equal(w.lines().length, 1);
    fs.symlinkSync(path.join(w.tmp, 'elsewhere'), path.join(w.dir, 'node_modules'));
    assert.deepEqual(w.lines(), [], 'a link someone put there on purpose');
  } finally {
    w.done();
  }
});

test('a frontend one folder down is looked at too, and its command goes into that folder', () => {
  const w = world();
  try {
    write(path.join(w.dir, 'pyproject.toml'), '[project]\nname = "app"\n');
    pkg(path.join(w.dir, 'web'));
    write(path.join(w.dir, 'web', 'package-lock.json'), '{}');
    // (Installed packages and hidden folders aren't looked in.)
    pkg(path.join(w.dir, 'node_modules', 'x'));
    write(path.join(w.dir, 'node_modules', 'x', 'package-lock.json'), '{}');
    pkg(path.join(w.dir, '.cache'));
    write(path.join(w.dir, '.cache', 'package-lock.json'), '{}');
    assert.deepEqual(w.lines(), [
      'Branch Space: web/ has no node_modules (web/package-lock.json says npm), so its packages aren\'t installed; run `cd web && npm ci` here to install them.',
    ]);
    // A workspace member without a lock file of its own installs from the top: it says nothing itself.
    fs.rmSync(path.join(w.dir, 'web', 'package-lock.json'));
    assert.deepEqual(w.lines(), []);
  } finally {
    w.done();
  }
});

test('uv: uv.lock without .venv says `uv sync`; not when .venv is there or uv keeps it elsewhere', () => {
  const w = world();
  try {
    write(path.join(w.dir, 'uv.lock'));
    const setting = { kind: 'uv', guessed: true, why: 'uv.lock' };
    assert.deepEqual(w.lines({ setting }), [
      'Branch Space: this folder has no .venv (uv.lock says uv), so its packages aren\'t installed; run `uv sync` here to install them. (`uv run` also does this by itself first.)',
    ]);
    assert.deepEqual(w.lines({ setting, env: { ...w.env, UV_PROJECT_ENVIRONMENT: '/somewhere/else' } }), []);
    assert.deepEqual(w.lines({ setting: { kind: 'conda', name: 'x', found: true } }), [], 'the project is set to run another way, which works');
    write(path.join(w.dir, '.venv', 'pyvenv.cfg'));
    assert.deepEqual(w.lines({ setting }), []);
  } finally {
    w.done();
  }
});

test('Poetry: poetry.lock without any environment says `poetry install`; not with one in .venv or in Poetry\'s cache, nor without venvs', () => {
  const w = world();
  try {
    write(path.join(w.dir, 'pyproject.toml'), '[tool.poetry]\nname = "demo-app"\nversion = "0.1.0"\n');
    write(path.join(w.dir, 'poetry.lock'));
    const setting = { kind: 'poetry', guessed: true, why: 'poetry.lock' };
    assert.deepEqual(w.lines({ setting }), [
      'Branch Space: this folder has no Poetry environment (poetry.lock says Poetry), so its packages aren\'t installed; run `poetry install` here to install them.',
    ]);
    assert.deepEqual(w.lines({ setting, env: { ...w.env, POETRY_VIRTUALENVS_CREATE: 'false' } }), [], 'Poetry installs into the active Python');
    write(path.join(w.dir, 'poetry.toml'), '[virtualenvs]\ncreate = false\n');
    assert.deepEqual(w.lines({ setting }), []);
    fs.rmSync(path.join(w.dir, 'poetry.toml'));
    const cached = path.join(w.env.XDG_CACHE_HOME, 'pypoetry', 'virtualenvs', `${poetryEnvName('demo-app', fs.realpathSync(w.dir))}-py3.12`);
    fs.mkdirSync(cached, { recursive: true });
    assert.deepEqual(w.lines({ setting }), [], 'an environment in Poetry\'s own cache');
  } finally {
    w.done();
  }
});

test('pixi: pixi.toml without .pixi environments says `pixi install`; not once one is there or they are kept elsewhere', () => {
  const w = world();
  try {
    write(path.join(w.dir, 'pixi.toml'), '[workspace]\nname = "demo"\n');
    const setting = { kind: 'pixi', guessed: true, why: 'pixi.toml' };
    assert.deepEqual(w.lines({ setting }), [
      'Branch Space: this folder has no .pixi environment (pixi.toml says pixi), so its packages aren\'t installed; run `pixi install` here to install them. (`pixi run` also does this by itself first.)',
    ]);
    write(path.join(w.home, '.pixi', 'config.toml'), 'detached-environments = true\n');
    assert.deepEqual(w.lines({ setting }), [], 'detached environments live outside the project');
    fs.rmSync(path.join(w.home, '.pixi'), { recursive: true });
    fs.mkdirSync(path.join(w.dir, '.pixi', 'envs', 'default'), { recursive: true });
    assert.deepEqual(w.lines({ setting }), []);
  } finally {
    w.done();
  }
});

test('conda: an environment.yml whose environment doesn\'t exist says `conda env create -f environment.yml`; not once it exists', () => {
  const w = world();
  try {
    const name = `bs-test-${process.pid}-missing`;
    write(path.join(w.dir, 'environment.yml'), `name: ${name}\ndependencies:\n  - python=3.12\n`);
    const setting = { kind: 'conda', name, guessed: true, why: 'environment.yml', found: false, prefix: null };
    assert.deepEqual(w.lines({ setting }), [
      `Branch Space: this folder needs the conda environment \`${name}\`, which isn't on this computer (environment.yml says conda), so its packages aren't installed; run \`conda env create -f environment.yml\` here to install them.`,
    ]);
    // Set in the settings to another name: created under that name.
    assert.match(w.lines({ setting: { ...setting, name: `${name}-2`, guessed: false } })[0], new RegExp(`\`conda env create -f environment\\.yml -n ${name}-2\``));
    fs.mkdirSync(path.join(w.home, 'miniconda3', 'envs', name, 'conda-meta'), { recursive: true });
    assert.deepEqual(w.lines({ setting }), []);
    assert.deepEqual(w.lines({ setting: { ...setting, found: true } }), [], 'found and working: nothing to say');
  } finally {
    w.done();
  }
});

test('a plain venv only when the person set one inside the project, made from requirements.txt', () => {
  const w = world();
  try {
    write(path.join(w.dir, 'requirements.txt'), 'requests\n');
    const setting = { kind: 'venv', folder: '.venv', found: false, prefix: path.join(w.dir, '.venv') };
    const python = process.platform === 'win32' ? '.venv\\Scripts\\python' : '.venv/bin/python';
    assert.deepEqual(w.lines({ setting }), [
      `Branch Space: this folder has no virtual environment \`.venv\` (the project's settings say it runs in one), so its packages aren't installed; run \`python -m venv .venv && ${python} -m pip install -r requirements.txt\` here to install them.`,
    ]);
    assert.deepEqual(w.lines({ setting: { ...setting, folder: '/opt/venvs/app' } }), [], 'one outside the project: not ours to say how');
    assert.deepEqual(w.lines(), [], 'requirements.txt alone could be run with any Python: nothing guessed');
    fs.rmSync(path.join(w.dir, 'requirements.txt'));
    assert.deepEqual(w.lines({ setting }), [], 'without requirements.txt there is no exact command');
  } finally {
    w.done();
  }
});

test('Cargo and Go fetch their own dependencies, and an unknown folder says nothing', () => {
  const w = world();
  try {
    write(path.join(w.dir, 'Cargo.toml'), '[package]\nname = "demo"\n');
    write(path.join(w.dir, 'Cargo.lock'));
    write(path.join(w.dir, 'svc', 'go.mod'), 'module demo\n');
    write(path.join(w.dir, 'svc', 'go.sum'));
    write(path.join(w.dir, 'notes', 'README.md'), 'hi');
    assert.deepEqual(w.look(), []);
    assert.deepEqual(missingDeps(null), []);
    assert.deepEqual(missingDeps(path.join(w.tmp, 'gone')), []);
  } finally {
    w.done();
  }
});

test('a set-up folder (Node at the top and in web/, uv, pixi in a subfolder) gives no line at all', () => {
  const w = world();
  try {
    pkg(w.dir);
    write(path.join(w.dir, 'package-lock.json'), '{}');
    fs.mkdirSync(path.join(w.dir, 'node_modules'));
    write(path.join(w.dir, 'uv.lock'));
    write(path.join(w.dir, '.venv', 'pyvenv.cfg'));
    pkg(path.join(w.dir, 'web'));
    write(path.join(w.dir, 'web', 'pnpm-lock.yaml'));
    fs.mkdirSync(path.join(w.dir, 'web', 'node_modules'));
    write(path.join(w.dir, 'ml', 'pixi.lock'));
    fs.mkdirSync(path.join(w.dir, 'ml', '.pixi', 'envs', 'default'), { recursive: true });
    assert.deepEqual(w.look({ setting: { kind: 'uv', guessed: true, why: 'uv.lock' } }), []);
    assert.equal(missingDepsPrep(w.dir, w.dir, { setting: () => ({ kind: 'uv' }), home: w.home }), null, 'nothing to write before a command');
    assert.equal(missingDepsNote([]), '');
  } finally {
    w.done();
  }
});

test('the line goes first into a command\'s output only in the project\'s own folder, and nothing is installed', async () => {
  const w = world();
  try {
    pkg(w.dir);
    write(path.join(w.dir, 'package-lock.json'), '{}');
    assert.equal(missingDepsPrep(path.join(w.tmp, 'a-copy'), w.dir), null, 'a branch\'s copy installs its own (nodeInstallPrep)');
    const prep = missingDepsPrep(w.dir, w.dir, { home: w.home });
    assert.equal(typeof prep, 'function');
    let out = '';
    assert.equal(await prep((t) => { out += t; }, w.env), null, 'no changes to the environment');
    assert.equal(out, 'Branch Space: this folder has no node_modules (package-lock.json says npm), so its packages aren\'t installed; run `npm ci` here to install them.\n');
    assert.equal(fs.existsSync(path.join(w.dir, 'node_modules')), false, 'never installed');
  } finally {
    w.done();
  }
});

test('the chat\'s Claude is told which packages aren\'t installed and the install command', () => {
  const missing = [{ id: 'node', dir: 'web', what: 'has no node_modules', why: 'package-lock.json says npm', command: 'npm ci' }];
  const note = missingDepsNote(missing);
  assert.match(note, /The project folder's dependencies aren't installed: `web\/` has no node_modules \(package-lock\.json says npm; install with `cd web && npm ci`\)/);
  assert.match(note, /never installs anything there/);
  assert.ok(runHowTo({ missing: note }).includes(note));
  assert.ok(!runHowTo({}).includes('dependencies aren\'t installed'));
  const told = chatStandingSections({ branch: 'main', missing: note }).map((s) => s.text).join('');
  assert.ok(told.includes(note), 'told with the message (it changes once installed)');
  assert.ok(!chatSystemPrompt({ branch: 'main', defaultBranch: 'main', missing: note }).includes(note), 'not in the system prompt, which stays the same');
  assert.ok(turnPrompt({ text: 'hi', branch: 'main', fromBuild: true, standing: told }).includes(note), 'and when a builder\'s session carries on as the chat');
});

test('a main-line chat command in a project folder without node_modules starts with the line; the folder stays as it is', async () => {
  const tmp = tmpDir();
  try {
    const dir = path.join(tmp, 'project');
    pkg(dir, { scripts: { lint: 'eslint .' } });
    write(path.join(dir, 'package-lock.json'), '{}');
    write(path.join(dir, '.gitignore'), 'node_modules/\n');
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await git(['add', '.'], { cwd: dir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: dir });
    const chats = new Chats(new Repo(dir), path.join(tmp, 'store'), { bin: path.join(tmp, 'no-claude') });
    chats.get('main').defaultBranch = 'main';
    const deps = await chats.depsFor('main', dir, null, null, { command: 'npm run lint' });
    assert.equal(typeof deps.prepare, 'function');
    let out = '';
    await deps.prepare((t) => { out += t; }, { ...process.env, ...deps.env });
    assert.match(out, /^Branch Space: this folder has no node_modules \(package-lock\.json says npm\), so its packages aren't installed; run `npm ci` here to install them\.\n$/);
    assert.equal(fs.existsSync(path.join(dir, 'node_modules')), false);
    fs.mkdirSync(path.join(dir, 'node_modules'));
    assert.equal((await chats.depsFor('main', dir)).prepare, null, 'installed: nothing more before it');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('what the line says to run really installs the packages (npm)', { skip: !has('npm') && 'npm is not installed' }, () => {
  const w = world();
  try {
    pkg(w.dir, { dependencies: { dep: 'file:./dep' } });
    write(path.join(w.dir, 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }));
    execFileSync('npm', ['install', '--offline', '--no-audit', '--no-fund'], { cwd: w.dir, stdio: 'ignore' });
    fs.rmSync(path.join(w.dir, 'node_modules'), { recursive: true, force: true });
    const [m] = w.look();
    assert.equal(m.command, 'npm ci');
    execFileSync('npm', [...m.command.split(' ').slice(1), '--offline', '--no-audit', '--no-fund'], { cwd: w.dir, stdio: 'ignore' });
    assert.deepEqual(w.look(), [], 'after running it, nothing is said');
  } finally {
    w.done();
  }
});
