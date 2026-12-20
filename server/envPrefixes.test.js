// Run with: npm test
// One place says which Python environments a project's commands use (envPrefixes() in projectEnv.js), for every
// kind: conda, venv, uv, poetry, pixi, and none. Both the redirect of the project's own editable install into a
// branch's copy (ownImports.js) and the other open projects installed from their folders (runDeps.js) go by it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { effectiveEnv, envPrefixes, poetryEnvName } from './projectEnv.js';
import { brokenSources, importNote, ownImports } from './ownImports.js';
import { RunDeps, installedFrom } from './runDeps.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-envprefixes-'));
const write = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A pretend environment at `prefix` (a venv with pyvenv.cfg, or a conda-style one): its site-packages folder. */
function makeEnv(prefix, { venv = true } = {}) {
  const site = path.join(prefix, 'lib', 'python3.12', 'site-packages');
  fs.mkdirSync(site, { recursive: true });
  if (venv) write(path.join(prefix, 'pyvenv.cfg'), 'home = /usr/bin\n');
  else fs.mkdirSync(path.join(prefix, 'conda-meta'), { recursive: true });
  write(path.join(prefix, 'bin', 'python'), '');
  return site;
}

/** Editable installs as hatchling (uv) and setuptools write them: the project itself, and another project `lib`. */
function install(site, { project, lib }) {
  if (project) write(path.join(site, '_editable_impl_app.pth'), `${path.join(project, 'src')}\n`);
  if (lib) write(path.join(site, '__editable__.lib-0.1.pth'), `${path.join(lib, 'src')}\n`);
}

/**
 * A project `app` (src layout) with a branch's copy kept elsewhere, another open project `lib` installed editable
 * into app's environment, and one (`other`) that isn't. `kind` says where app's environment is.
 */
function world(kind) {
  const dir = tmp();
  const project = path.join(dir, 'app');
  const copy = path.join(dir, 'data', 'worktrees', 'feature');
  const lib = path.join(dir, 'lib');
  const other = path.join(dir, 'other');
  for (const root of [project, copy]) write(path.join(root, 'src', 'app', '__init__.py'), '');
  for (const root of [lib, other]) write(path.join(root, 'src', path.basename(root), '__init__.py'), '');
  let env = null;
  let site = null;
  const saved = process.env.POETRY_VIRTUALENVS_PATH;
  if (kind === 'conda') {
    const prefix = path.join(dir, 'conda', 'envs', 'app');
    site = makeEnv(prefix, { venv: false });
    env = { kind: 'conda', name: 'app', prefix, python: path.join(prefix, 'bin', 'python'), found: true };
  } else if (kind === 'venv') {
    const prefix = path.join(dir, 'venvs', 'app');
    site = makeEnv(prefix);
    env = { kind: 'venv', folder: prefix, prefix, python: path.join(prefix, 'bin', 'python'), found: true };
  } else if (kind === 'uv') {
    write(path.join(project, 'uv.lock'));
    site = makeEnv(path.join(project, '.venv'));
  } else if (kind === 'pixi') {
    write(path.join(project, 'pixi.toml'), '[project]\nname = "app"\n');
    site = makeEnv(path.join(project, '.pixi', 'envs', 'default'), { venv: false });
  } else if (kind === 'poetry') {
    write(path.join(project, 'pyproject.toml'), '[tool.poetry]\nname = "app"\nversion = "0.1"\n');
    write(path.join(project, 'poetry.lock'));
    const venvs = path.join(dir, 'poetry-venvs');
    process.env.POETRY_VIRTUALENVS_PATH = venvs;
    site = makeEnv(path.join(venvs, `${poetryEnvName('app', fs.realpathSync(project))}-py3.12`));
  } else if (kind === 'none') {
    // No setting and nothing to guess from, but an environment active where Branch Space was started has both.
    const prefix = path.join(dir, 'shared-venv');
    site = makeEnv(prefix);
  }
  install(site, { project, lib });
  // Per-folder tools: what jobs go by is the guess from the project's files.
  if (!env) env = effectiveEnv({ dataDir: path.join(dir, 'data'), projectPath: project });
  return {
    dir, project, copy, lib, other, env, site,
    cleanup() {
      if (saved === undefined) delete process.env.POETRY_VIRTUALENVS_PATH;
      else process.env.POETRY_VIRTUALENVS_PATH = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

for (const kind of ['conda', 'venv', 'uv', 'poetry', 'pixi']) {
  test(`${kind}: the project's own editable install and another open project's are both found`, () => {
    const w = world(kind);
    try {
      if (kind !== 'conda' && kind !== 'venv') assert.equal(w.env?.guessed, true, 'a guessed environment is used');
      assert.equal(envPrefixes(w.env, w.project).length, 1);
      // The project's own: commands in the branch's copy load the copy's code.
      const own = ownImports({ env: w.env, projectPath: w.project, folder: w.copy });
      assert.deepEqual(own.roots, [path.join(w.copy, 'src')]);
      assert.equal(own.warning, null);
      assert.deepEqual(own.names, ['app']);
      // Another open project: it counts as a dependency (so the command picker offers its branches).
      assert.deepEqual(installedFrom({ env: w.env, projectPath: w.project, candidates: [w.lib, w.other] }), [w.lib]);
      const rd = new RunDeps(path.join(w.dir, 'data'), {
        candidates: () => [{ path: w.lib, name: 'lib' }, { path: w.other, name: 'other' }],
        projectEnv: () => w.env,
        projectPath: w.project,
      });
      assert.deepEqual(rd.list('main').map((d) => d.name), ['lib']);
    } finally {
      w.cleanup();
    }
  });
}

test('none: nothing is searched, not even the environment active where Branch Space was started', () => {
  const w = world('none');
  const saved = { VIRTUAL_ENV: process.env.VIRTUAL_ENV, CONDA_PREFIX: process.env.CONDA_PREFIX };
  try {
    process.env.VIRTUAL_ENV = path.join(w.dir, 'shared-venv');
    process.env.CONDA_PREFIX = path.join(w.dir, 'shared-venv');
    assert.equal(w.env, null);
    assert.deepEqual(envPrefixes(null, w.project), []);
    assert.deepEqual(ownImports({ env: null, projectPath: w.project, folder: w.copy }), { roots: [], warning: null, names: [] });
    assert.deepEqual(installedFrom({ env: null, projectPath: w.project, candidates: [w.lib] }), []);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    w.cleanup();
  }
});

test('uv: a run in a branch\'s copy also looks in the copy\'s own .venv', () => {
  const w = world('uv');
  try {
    fs.rmSync(path.join(w.project, '.venv'), { recursive: true });
    assert.deepEqual(installedFrom({ env: w.env, projectPath: w.project, candidates: [w.lib] }), [], 'no environment in the project folder');
    install(makeEnv(path.join(w.copy, '.venv')), { lib: w.lib });
    assert.deepEqual(envPrefixes(w.env, w.project, { folder: w.copy }), [path.join(w.copy, '.venv')]);
    assert.deepEqual(installedFrom({ env: w.env, projectPath: w.project, folder: w.copy, candidates: [w.lib] }), [w.lib]);
    // (The copy itself is the same folder: no doubles.)
    assert.deepEqual(envPrefixes(w.env, w.copy, { folder: w.copy }), [path.join(w.copy, '.venv')]);
  } finally {
    w.cleanup();
  }
});

test('pixi: the default environment when it is there, else all of them', () => {
  const w = world('pixi');
  try {
    const envs = path.join(w.project, '.pixi', 'envs');
    makeEnv(path.join(envs, 'test'), { venv: false });
    assert.deepEqual(envPrefixes(w.env, w.project), [path.join(envs, 'default')]);
    fs.rmSync(path.join(envs, 'default'), { recursive: true });
    makeEnv(path.join(envs, 'cuda'), { venv: false });
    assert.deepEqual(envPrefixes(w.env, w.project).sort(), [path.join(envs, 'cuda'), path.join(envs, 'test')]);
  } finally {
    w.cleanup();
  }
});

test('poetry: its in-project .venv, else the one picked with `poetry env use`, else all it made', () => {
  const w = world('poetry');
  try {
    const venvs = process.env.POETRY_VIRTUALENVS_PATH;
    const base = poetryEnvName('app', fs.realpathSync(w.project));
    makeEnv(path.join(venvs, `${base}-py3.11`));
    assert.deepEqual(envPrefixes(w.env, w.project).sort(), [path.join(venvs, `${base}-py3.11`), path.join(venvs, `${base}-py3.12`)]);
    write(path.join(venvs, 'envs.toml'), `[${base}]\nminor = "3.11"\npatch = "3.11.9"\n`);
    assert.deepEqual(envPrefixes(w.env, w.project), [path.join(venvs, `${base}-py3.11`)]);
    makeEnv(path.join(w.project, '.venv'));
    assert.deepEqual(envPrefixes(w.env, w.project), [path.join(w.project, '.venv')]);
  } finally {
    w.cleanup();
  }
});

// --- uv path sources from a branch's copy ------------------------------------------------------------------------

const UV_SOURCES = '[project]\nname = "app"\ndependencies = ["x"]\n\n[tool.uv.sources]\nx = { path = "../x", editable = true }\nlocal = { path = "./libs/local" }\n';

test('a relative uv path source leads elsewhere from a branch\'s copy kept in the data folder: found, fixed for each command (no warning), warned only where it can\'t be', () => {
  const w = world('uv');
  try {
    write(path.join(w.dir, 'x', 'pyproject.toml'));
    for (const root of [w.project, w.copy]) write(path.join(root, 'pyproject.toml'), UV_SOURCES);
    fs.mkdirSync(path.join(w.project, 'libs', 'local'), { recursive: true });
    const broken = brokenSources({ env: w.env, projectPath: w.project, folder: w.copy });
    assert.deepEqual(broken.map((b) => [b.name, b.spec, b.here]), [['x', '../x', path.join(w.dir, 'data', 'worktrees', 'x')]], 'not the one inside the project');
    // Branch Space points it at the right folder for each command (see pathDeps.js), so the card says nothing.
    assert.equal(ownImports({ env: w.env, projectPath: w.project, folder: w.copy }).sources, undefined);
    // Where it can't (Poetry or pixi on Windows), the card says why.
    const poetry = { kind: 'poetry', found: true };
    const info = ownImports({ env: poetry, projectPath: w.project, folder: w.copy, platform: 'win32' });
    assert.match(info.sources, /pyproject\.toml takes x from \.\.\/x, which is .*\/x from your project folder but .*worktrees\/x \(not there\) from this branch's copy/);
    assert.match(info.sources, /Branch Space can't point it at the right folder here: on Windows Branch Space can't yet hand Poetry its private project files/);
    assert.match(info.sources, /`poetry install` can't build this branch's own environment/);
    assert.match(importNote(info), /point that line at the absolute folder .* put it back as it was before you commit/);
    assert.equal(ownImports({ env: w.env, projectPath: w.project, folder: w.copy, platform: 'win32' }).sources, undefined, 'uv works on Windows too');

    // Not in the project folder itself, nor for a conda environment (the person's own, not built from pyproject.toml).
    assert.deepEqual(brokenSources({ env: w.env, projectPath: w.project, folder: w.project }), []);
    assert.deepEqual(brokenSources({ env: { kind: 'conda', name: 'x' }, projectPath: w.project, folder: w.copy }), []);
    // A copy next to the project finds the same folder.
    const beside = path.join(w.dir, 'app-copy');
    write(path.join(beside, 'pyproject.toml'), UV_SOURCES);
    assert.deepEqual(brokenSources({ env: w.env, projectPath: w.project, folder: beside }), []);
  } finally {
    w.cleanup();
  }
});

test('the chat\'s command card has no path source warning once it is fixed for each command', async () => {
  const w = world('uv');
  try {
    write(path.join(w.dir, 'x', 'pyproject.toml'));
    for (const root of [w.project, w.copy]) write(path.join(root, 'pyproject.toml'), UV_SOURCES);
    await git(['init', '-q', '-b', 'main'], { cwd: w.project });
    const chats = new Chats(new Repo(w.project), path.join(w.dir, 'chat-data'), { bin: '/bin/false', runFolder: () => w.copy, projectEnv: () => w.env });
    assert.equal(chats.codeWarningFor(w.copy), null);
    assert.equal(chats.codeWarningFor(w.project), null);
  } finally {
    w.cleanup();
  }
});
