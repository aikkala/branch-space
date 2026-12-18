// Run with: npm test — how a project's code runs (its Python environment) and what Claude's jobs are told about it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cleanEnv, condaPrefix, depEnvLine, effectiveEnv, envFolders, envProcess, envPrompt, envState, guessEnv, poetryEnvName,
  poetryEnvs, looksLikePython, overlayCommand, readEnv, resolveEnv, saveEnv, withOverlay, withoutEnvFolder, OVERLAY,
} from './projectEnv.js';
import { findLinks, lineFor } from './depLinks.js';
import { copiesPrompt } from './deps.js';
import { systemPrompt, Jobs } from './jobs.js';
import { Repo } from './repo.js';
import { git } from './git.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-env-'));
const write = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
/** A fake conda environment (or venv) at `prefix` with a python in it. */
function fakeEnv(prefix, { conda = true } = {}) {
  if (conda) fs.mkdirSync(path.join(prefix, 'conda-meta'), { recursive: true });
  else write(path.join(prefix, 'pyvenv.cfg'), 'home = /usr/bin\n');
  write(path.join(prefix, 'bin', 'python'), '#!/bin/sh\n');
  fs.mkdirSync(path.join(prefix, 'lib', 'python3.12', 'site-packages'), { recursive: true });
  return prefix;
}

test('the guess from the project\'s files: lock files first, then environment.yml, a venv folder, pyproject sections', () => {
  const dir = tmp();
  try {
    const at = (name, files) => {
      const p = path.join(dir, name);
      fs.mkdirSync(p, { recursive: true });
      for (const [f, text] of Object.entries(files)) write(path.join(p, f), text);
      return guessEnv(p);
    };
    assert.deepEqual(at('uv', { 'uv.lock': '', 'environment.yml': 'name: x\n' }), { kind: 'uv', why: 'uv.lock' });
    assert.deepEqual(at('pixi', { 'pixi.toml': '[project]\n' }), { kind: 'pixi', why: 'pixi.toml' });
    assert.deepEqual(at('pixi-lock', { 'pixi.lock': '' }), { kind: 'pixi', why: 'pixi.lock' });
    assert.deepEqual(at('poetry', { 'poetry.lock': '' }), { kind: 'poetry', why: 'poetry.lock' });
    assert.deepEqual(at('conda', { 'environment.yml': '# deps\nname: bike-fit\nchannels: [conda-forge]\n' }), { kind: 'conda', name: 'bike-fit', why: 'environment.yml' });
    assert.deepEqual(at('venv', { '.venv/pyvenv.cfg': 'home = /usr/bin\n' }), { kind: 'venv', folder: '.venv', why: '.venv' });
    assert.deepEqual(at('pyproject-pixi', { 'pyproject.toml': '[project]\nname = "a"\n[tool.pixi.workspace]\n' }), { kind: 'pixi', why: 'pyproject.toml' });
    assert.deepEqual(at('pyproject-poetry', { 'pyproject.toml': '[tool.poetry]\nname = "a"\n' }), { kind: 'poetry', why: 'pyproject.toml' });
    assert.deepEqual(at('plain', { 'README.md': 'hi' }), { kind: 'none', why: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the setting is saved per project; incomplete ones are refused; forgetting it goes back to the guess', () => {
  const dir = tmp();
  try {
    const data = path.join(dir, 'data');
    const project = path.join(dir, 'p');
    write(path.join(project, 'uv.lock'));
    assert.equal(readEnv(data), null);
    assert.equal(cleanEnv({ kind: 'conda', name: '  ' }), null);
    assert.equal(cleanEnv({ kind: 'nix' }), null);
    assert.throws(() => saveEnv(data, { kind: 'conda', name: '' }), /name of the conda environment/);
    assert.throws(() => saveEnv(data, { kind: 'venv' }), /folder of the virtual environment/);

    // Not saved: jobs go by the guess, and say it is one.
    assert.deepEqual(effectiveEnv({ dataDir: data, projectPath: project }), { kind: 'uv', guessed: true, why: 'uv.lock' });

    assert.deepEqual(saveEnv(data, { kind: 'conda', name: ' ml ', extra: 1 }), { kind: 'conda', name: 'ml' });
    assert.deepEqual(readEnv(data), { kind: 'conda', name: 'ml' });
    const state = envState({ dataDir: data, projectPath: project }, { home: dir, env: {} });
    assert.deepEqual(state.saved, { kind: 'conda', name: 'ml' });
    assert.equal(state.guess.kind, 'uv');
    assert.deepEqual(state.effective, { kind: 'conda', name: 'ml', prefix: null, python: null, found: false });

    // "None / don't know" saved: nothing for jobs, even though there is a guess.
    saveEnv(data, { kind: 'none' });
    assert.equal(effectiveEnv({ dataDir: data, projectPath: project }), null);

    saveEnv(data, { kind: 'guess' });
    assert.equal(readEnv(data), null);
    assert.equal(effectiveEnv({ dataDir: data, projectPath: project }).kind, 'uv');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a conda environment is found by name from conda\'s own list or the usual places; a venv folder inside the project', () => {
  const home = tmp();
  try {
    const listed = fakeEnv(path.join(home, 'elsewhere', 'envs', 'ml'));
    write(path.join(home, '.conda', 'environments.txt'), `${listed}\n`);
    const usual = fakeEnv(path.join(home, 'miniforge3', 'envs', 'geo'));
    fakeEnv(path.join(home, 'miniforge3'));
    assert.equal(condaPrefix('ml', { home, env: {} }), listed);
    assert.equal(condaPrefix('geo', { home, env: {} }), usual);
    assert.equal(condaPrefix('base', { home, env: {} }), path.join(home, 'miniforge3'));
    assert.equal(condaPrefix(listed, { home, env: {} }), listed, 'or by its folder');
    assert.equal(condaPrefix('missing', { home, env: {} }), null);

    const project = path.join(home, 'proj');
    fakeEnv(path.join(project, '.venv'), { conda: false });
    const venv = resolveEnv({ kind: 'venv', folder: '.venv' }, project);
    assert.equal(venv.prefix, path.join(project, '.venv'));
    assert.equal(venv.python, path.join(project, '.venv', 'bin', 'python'));
    assert.equal(venv.found, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('uv, pixi and poetry: Claude runs things with the tool in its own folder and adds packages with it', () => {
  const uv = envPrompt({ kind: 'uv' }, { work: '/w' }).join('\n');
  assert.match(uv, /`uv run <command>` in this folder/);
  assert.match(uv, /from this branch's uv\.lock; it is not the person's own/);
  assert.match(uv, /`uv add <package>`/);
  assert.match(uv, /Never install anything into an environment the person uses themselves/);
  assert.match(uv, /New packages this branch needs: /);
  assert.match(uv, /`uv sync`/);
  assert.match(uv, /from the project's settings/);

  const pixi = envPrompt({ kind: 'pixi', guessed: true, why: 'pixi.toml' }).join('\n');
  assert.match(pixi, /`pixi run <command>`/);
  assert.match(pixi, /`pixi add <package>`/);
  assert.match(pixi, /guessed this from the project's `pixi\.toml`/);

  const poetry = envPrompt({ kind: 'poetry' }).join('\n');
  assert.match(poetry, /First `poetry install` in this folder, then run things with `poetry run <command>`/);
  assert.match(poetry, /`poetry add <package>`/);

  assert.deepEqual(envPrompt(null), []);
  assert.deepEqual(envPrompt({ kind: 'none' }), []);
});

test('conda and venv: Claude uses the person\'s environment but installs new packages only into an overlay in its run folder', () => {
  const env = { kind: 'conda', name: 'ml', prefix: '/opt/conda/envs/ml', python: '/opt/conda/envs/ml/bin/python', found: true };
  const text = envPrompt(env, { work: '/jobs/w' }).join('\n');
  assert.match(text, /conda environment `ml` \(at `\/opt\/conda\/envs\/ml`\)/);
  assert.match(text, /This is the person's own environment/);
  assert.match(text, /conda run -n ml --no-capture-output/);
  const overlay = path.join('/jobs/w', OVERLAY);
  assert.ok(overlay.startsWith('/jobs/w/.branch-space-run/'), 'inside the run folder, which git ignores and the folder takes with it');
  assert.ok(text.includes(`/opt/conda/envs/ml/bin/python -m venv --system-site-packages ${overlay}`));
  assert.ok(text.includes(`${overlay}/bin/python -m pip install <package>`));
  assert.ok(text.includes(`${overlay}/bin/python -m pip check`));
  assert.match(text, /different version of something that is already in the person's environment/);
  assert.match(text, /Add it to the project's own list of dependencies \(environment\.yml/);
  assert.match(text, /conda env update -n ml -f environment\.yml/);

  const missing = envPrompt({ kind: 'conda', name: 'ml', prefix: null, python: null, found: false }).join('\n');
  assert.match(missing, /wasn't found on this computer/);

  const venv = envPrompt({ kind: 'venv', folder: '.venv', prefix: '/p/.venv', python: '/p/.venv/bin/python', found: true }, { work: '/w' }).join('\n');
  assert.match(venv, /virtual environment `\/p\/\.venv`/);
  assert.ok(venv.includes('/p/.venv/bin/python -m venv --system-site-packages /w/.branch-space-run/env'));
});

test('the job\'s process: a conda environment or venv first on PATH; uv, pixi and poetry leave out an environment active where Branch Space started', () => {
  const base = { PATH: '/usr/bin', VIRTUAL_ENV: '/home/me/.venv', CONDA_PREFIX: '/opt/conda' };
  const conda = envProcess({ kind: 'conda', name: 'ml', prefix: '/c/envs/ml', found: true }, base);
  assert.equal(conda.PATH, ['/c/envs/ml/bin', '/usr/bin'].join(path.delimiter));
  assert.equal(conda.CONDA_PREFIX, '/c/envs/ml');
  assert.equal(conda.CONDA_DEFAULT_ENV, 'ml');
  assert.ok('VIRTUAL_ENV' in conda && conda.VIRTUAL_ENV === undefined);

  const venv = envProcess({ kind: 'venv', folder: '.venv', prefix: '/p/.venv', found: true }, base);
  assert.equal(venv.PATH, ['/p/.venv/bin', '/usr/bin'].join(path.delimiter));
  assert.equal(venv.VIRTUAL_ENV, '/p/.venv');

  assert.deepEqual(envProcess({ kind: 'conda', name: 'x', found: false }, base), {}, 'not found: nothing changed');

  const uv = envProcess({ kind: 'uv' }, base);
  assert.ok('VIRTUAL_ENV' in uv && uv.VIRTUAL_ENV === undefined);
  assert.ok('UV_PROJECT_ENVIRONMENT' in uv && uv.UV_PROJECT_ENVIRONMENT === undefined, 'uv uses the folder\'s own .venv');
  assert.equal(uv.PATH, undefined);
  const poetry = envProcess({ kind: 'poetry' }, base);
  assert.equal(poetry.POETRY_VIRTUALENVS_IN_PROJECT, 'true', 'poetry makes the task\'s environment inside the task\'s folder');
  assert.equal(poetry.POETRY_VIRTUALENVS_CREATE, 'true', 'and never installs into whatever is active');
});

test('a branch\'s own overlay: its programs first, then the person\'s environment (conda\'s tools still found), and it is the active one', () => {
  const base = { PATH: '/usr/bin', VIRTUAL_ENV: '/home/me/.venv' };
  const overlay = '/data/envs/feature_x-12345678';
  const conda = { kind: 'conda', name: 'ml', prefix: '/c/envs/ml', found: true };
  const withIt = envProcess(conda, base, { overlay });
  assert.equal(withIt.PATH, [`${overlay}/bin`, '/c/envs/ml/bin', '/usr/bin'].join(path.delimiter));
  assert.equal(withIt.VIRTUAL_ENV, overlay);
  assert.equal(withIt.CONDA_PREFIX, '/c/envs/ml', 'conda still knows its environment');
  assert.ok('PYTHONHOME' in withIt && withIt.PYTHONHOME === undefined);
  const venv = envProcess({ kind: 'venv', folder: '.venv', prefix: '/p/.venv', found: true }, base, { overlay });
  assert.equal(venv.PATH, [`${overlay}/bin`, '/p/.venv/bin', '/usr/bin'].join(path.delimiter));
  assert.equal(venv.VIRTUAL_ENV, overlay);

  // Without one (the main line), and in the project's own folder: exactly as before.
  assert.deepEqual(envProcess(conda, base, { overlay: null }), envProcess(conda, base));
  assert.deepEqual(envProcess(conda, base, { overlay, ownFolder: true }), envProcess(conda, base));
  assert.equal(envProcess(conda, base).PATH, ['/c/envs/ml/bin', '/usr/bin'].join(path.delimiter));
  // uv, pixi and poetry have no overlays: nothing changes for them.
  assert.deepEqual(envProcess({ kind: 'uv' }, base, { overlay }), envProcess({ kind: 'uv' }, base));

  // Put on top of a whole environment (a chat command's), it isn't listed twice.
  const again = withOverlay({ PATH: [`${overlay}/bin`, '/c/envs/ml/bin'].join(path.delimiter) }, overlay);
  assert.equal(again.PATH, [`${overlay}/bin`, '/c/envs/ml/bin'].join(path.delimiter));
});

test('a task is pointed at the branch\'s own overlay, kept for it, and told what is in it already', () => {
  const env = { kind: 'conda', name: 'ml', prefix: '/opt/conda/envs/ml', python: '/opt/conda/envs/ml/bin/python', found: true };
  const overlay = '/data/envs/feature_x-12345678';
  const text = envPrompt(env, { work: '/jobs/w', overlay }).join('\n');
  assert.ok(text.includes(`/opt/conda/envs/ml/bin/python -m venv --system-site-packages ${overlay}`));
  assert.ok(text.includes(`${overlay}/bin/python -m pip install <package>`));
  assert.ok(!text.includes('/jobs/w/.branch-space-run/env'), 'not in the task\'s folder any more');
  assert.match(text, /kept outside this folder for this branch/);
  assert.match(text, /removed once the branch is merged or removed/);
  assert.match(text, /conda env update -n ml -f environment\.yml/, 'the person still updates their own after merging');
  const later = envPrompt(env, { work: '/jobs/w', overlay, packages: ['rich==13'] }).join('\n');
  assert.ok(later.includes(`This branch already has its own overlay environment at \`${overlay}\`, with rich==13 installed, and it is first on your PATH`));
});

test('the folder a tool builds its environment in is never brought along into a task\'s folder', () => {
  const items = [{ path: '.env', mode: 'copy' }, { path: '.venv', mode: 'share' }, { path: '.pixi', mode: 'share' }, { path: 'data', mode: 'share' }];
  assert.deepEqual(withoutEnvFolder(items, { kind: 'uv' }).map((i) => i.path), ['.env', '.pixi', 'data']);
  assert.deepEqual(withoutEnvFolder(items, { kind: 'poetry' }).map((i) => i.path), ['.env', '.pixi', 'data']);
  assert.deepEqual(withoutEnvFolder(items, { kind: 'pixi' }).map((i) => i.path), ['.env', '.venv', 'data']);
  assert.equal(withoutEnvFolder(items, { kind: 'conda', name: 'x' }), items);
  assert.equal(withoutEnvFolder(items, null), items);
});

test('another project\'s environment: Claude is told how to run its own tests in its copy', () => {
  const dep = (env) => ({ name: 'lib', path: '/src/lib', copy: '/jobs/deps/b/lib', branch: 'main', env });
  assert.match(depEnvLine(dep({ kind: 'uv' }))[0], /`cd \/jobs\/deps\/b\/lib && uv run pytest`/);
  assert.match(depEnvLine(dep({ kind: 'pixi' }))[0], /`cd \/jobs\/deps\/b\/lib && pixi run pytest`/);
  assert.match(depEnvLine(dep({ kind: 'poetry' }))[0], /`cd \/jobs\/deps\/b\/lib && poetry install && poetry run pytest`/);
  const conda = depEnvLine(dep({ kind: 'conda', name: 'libenv', prefix: '/c/envs/libenv', python: '/c/envs/libenv/bin/python', found: true }))[0];
  assert.match(conda, /conda environment `libenv`/);
  assert.match(conda, /`cd \/jobs\/deps\/b\/lib && \/c\/envs\/libenv\/bin\/python -m pytest`/);
  assert.match(conda, /never install into it/);
  assert.match(conda, /\.branch-space-run\/env-lib/);
  assert.deepEqual(depEnvLine(dep(null)), []);

  const text = copiesPrompt([dep({ kind: 'uv' })], { work: '/jobs/w' }).join('\n');
  assert.match(text, /lib: `\/jobs\/deps\/b\/lib`, on its branch `main`/);
  assert.match(text, /lib runs with uv: run its own tests in its copy/);
  assert.match(text, /PYTHONPATH already points at the copies/);
});

test('an editable install of another project in the project\'s conda environment (outside the project) is found', () => {
  const dir = tmp();
  try {
    const own = path.join(dir, 'app');
    const lib = path.join(dir, 'lib');
    const copy = path.join(dir, 'jobs', 'lib');
    for (const p of [own, lib, copy]) fs.mkdirSync(p, { recursive: true });
    const prefix = fakeEnv(path.join(dir, 'conda', 'envs', 'ml'));
    const site = path.join(prefix, 'lib', 'python3.12', 'site-packages');
    write(path.join(site, '__editable__.lib-0.1.pth'), `${lib}\n`);

    const deps = [{ path: lib, copy, name: 'lib' }];
    assert.deepEqual(findLinks({ folders: [own], deps, base: [own] }), [], 'not found in the project\'s folders alone');
    const env = resolveEnv({ kind: 'conda', name: prefix }, own);
    const envs = envFolders(env, own);
    assert.deepEqual(envs, [{ path: prefix, name: `conda environment \`${prefix}\`` }]);
    const links = findLinks({ folders: [own], deps, base: [own], envs });
    assert.equal(links.length, 1);
    assert.equal(links[0].kind, 'python-editable');
    assert.equal(links[0].name, 'lib');
    assert.equal(links[0].folder, prefix);
    const line = lineFor(links[0], { name: 'lib', path: lib, copy }, { work: path.join(dir, 'work') });
    assert.match(line, /In the project's conda environment/);
    assert.match(line, /PYTHONPATH already puts your copy first/);
    assert.match(line, /Don't run `pip install` for lib/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pixi and poetry environments of the project are searched too (poetry\'s named the way poetry names them)', () => {
  const dir = tmp();
  try {
    // The same as poetry's own: base64url(sha256("/home/u/proj"))[:8] (checked against Python's hashlib).
    assert.equal(poetryEnvName('My App', '/home/u/proj'), 'my_app-nAn4BVom');

    const own = path.join(dir, 'app');
    write(path.join(own, 'pyproject.toml'), '[tool.poetry]\nname = "My App"\nversion = "0.1"\n');
    fs.mkdirSync(path.join(own, '.pixi', 'envs', 'default'), { recursive: true });
    assert.deepEqual(envFolders({ kind: 'pixi' }, own).map((e) => e.path), [path.join(own, '.pixi', 'envs', 'default')]);

    const venvs = path.join(dir, 'poetry-venvs');
    const mine = path.join(venvs, `${poetryEnvName('My App', fs.realpathSync(own))}-py3.12`);
    fs.mkdirSync(mine, { recursive: true });
    fs.mkdirSync(path.join(venvs, 'my_app-XXXXXXXX-py3.12'), { recursive: true }); // another folder's
    const opts = { home: dir, env: { POETRY_VIRTUALENVS_PATH: venvs } };
    assert.deepEqual(poetryEnvs(own, opts), [mine]);
    assert.deepEqual(envFolders({ kind: 'poetry' }, own, opts).map((e) => e.path), [mine]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a pyproject path dependency on another project: Claude is told how to build its own environment with the copy', () => {
  const dir = tmp();
  try {
    const own = path.join(dir, 'app');
    const lib = path.join(dir, 'lib');
    const work = path.join(dir, 'jobs', 'worktrees', 'feature');
    const copy = path.join(dir, 'jobs', 'deps', 'lib');
    for (const p of [own, lib, copy]) fs.mkdirSync(p, { recursive: true });
    const pyproject = '[project]\nname = "app"\ndependencies = ["lib"]\n\n[tool.uv.sources]\nlib = { path = "../lib", editable = true }\n';
    write(path.join(work, 'pyproject.toml'), pyproject);
    const deps = [{ path: lib, copy, name: 'lib' }];
    // "../lib" from the task's folder leads nowhere; from the project's own folder it is lib's own folder.
    const links = findLinks({ folders: [work, own], deps, base: [own] });
    assert.equal(links.length, 1);
    assert.equal(links[0].kind, 'python-path');
    assert.equal(links[0].name, 'lib');
    const line = lineFor(links[0], { name: 'lib', path: lib, copy }, { work });
    assert.match(line, /In this folder, pyproject\.toml takes `lib` from `\.\.\/lib`/);
    assert.ok(line.includes(`point it at your copy (\`${copy}\`) for a moment`));
    assert.match(line, /put that line back as it was before you commit/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('systemPrompt: the environment lines come before the other projects\' copies', () => {
  const text = systemPrompt({ branch: 'feature/x', base: 'main', kind: 'task', prompt: 'Do it', worktree: '/w', env: { kind: 'uv' } });
  assert.match(text, /How this project's code runs \(its Python environment\):/);
  assert.match(text, /`uv run <command>`/);
  assert.doesNotMatch(systemPrompt({ branch: 'feature/x', base: 'main', kind: 'task', prompt: 'Do it', worktree: '/w' }), /How this project's code runs/);
});

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });
async function repo(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  for (const [f, text] of Object.entries(files)) write(path.join(dir, f), text);
  await git(['add', '.'], { cwd: dir });
  await commit(dir, 'first');
  return dir;
}

test('a job runs with the project\'s conda environment, sees the other project\'s environment and the editable install found in it', async () => {
  const dir = tmp();
  const before = process.env.CLAUDE_BIN;
  try {
    const app = await repo(path.join(dir, 'app'), { 'README.md': 'app' });
    const lib = await repo(path.join(dir, 'lib'), { 'uv.lock': '', 'pyproject.toml': '[project]\nname = "lib"\n' });
    const prefix = fakeEnv(path.join(dir, 'conda', 'envs', 'ml'));
    write(path.join(prefix, 'lib', 'python3.12', 'site-packages', 'lib.pth'), `${lib}\n`);
    const data = path.join(dir, 'data');
    saveEnv(data, { kind: 'conda', name: prefix });

    // A stand-in for claude: notes its PATH, conda and Python settings and its instructions, then finishes.
    const out = path.join(dir, 'run.txt');
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fake, `#!/bin/sh
cat >/dev/null
{ echo "PATH=$PATH"; echo "CONDA_PREFIX=$CONDA_PREFIX"; echo "PYTHONPATH=$PYTHONPATH"; echo "ARGS: $*"; } > "${out}"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"result","result":"All done"}'
`, { mode: 0o755 });
    process.env.CLAUDE_BIN = fake;

    const jobs = new Jobs(new Repo(app), data);
    const done = new Promise((resolve) => jobs.on('job', (j) => j.status !== 'running' && resolve(j)));
    const job = await jobs.start({ branch: 'feature/env', base: 'main', prompt: 'Use lib', deps: [{ path: lib, branch: 'main' }] });
    assert.equal(job.env.kind, 'conda');
    assert.equal(job.env.prefix, prefix);
    assert.equal(job.deps[0].env.kind, 'uv', 'lib\'s own way of running, guessed from its uv.lock');
    assert.equal(job.deps[0].links[0]?.kind, 'python-editable', 'found in the conda environment');
    await done;

    const ran = fs.readFileSync(out, 'utf8');
    assert.ok(ran.split('\n')[0].includes(`${path.join(prefix, 'bin')}${path.delimiter}`), 'the environment\'s programs are first on PATH (after branch-space)');
    assert.match(ran, new RegExp(`CONDA_PREFIX=${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n`));
    assert.ok(ran.match(/PYTHONPATH=(.*)/)[1].startsWith(job.deps[0].copy), 'the copy of lib comes first on PYTHONPATH');
    assert.match(ran, /This is the person's own environment/);
    assert.match(ran, /--system-site-packages/);
    assert.match(ran, /lib runs with uv: run its own tests in its copy/);
    assert.match(ran, /In the project's conda environment .* `lib` is installed editable/);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the overlay command really works: an overlay on a venv sees the venv\'s packages, and what is installed there comes first', { timeout: 120000 }, async (t) => {
  const { execFileSync } = await import('node:child_process');
  let py = null;
  for (const p of ['python3', 'python']) {
    try {
      execFileSync(p, ['-c', 'import venv'], { stdio: 'ignore' });
      py = p;
      break;
    } catch {
      /* not this one */
    }
  }
  if (!py || process.platform === 'win32') return t.skip('no Python here');
  const dir = tmp();
  try {
    const base = path.join(dir, 'proj', '.venv');
    execFileSync(py, ['-m', 'venv', '--without-pip', base]);
    const env = resolveEnv({ kind: 'venv', folder: '.venv' }, path.join(dir, 'proj'));
    assert.equal(env.found, true);
    const site = execFileSync(env.python, ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'], { encoding: 'utf8' }).trim();
    write(path.join(site, 'basemod.py'), 'WHERE = "base"\n');
    write(path.join(site, 'shadow.py'), 'WHERE = "base"\n');

    const overlay = path.join(dir, 'work', OVERLAY);
    const command = overlayCommand(env, overlay).replace(/ -m venv /, ' -m venv --without-pip ');
    execFileSync('/bin/sh', ['-c', command]);
    const opy = path.join(overlay, 'bin', 'python');
    const osite = execFileSync(opy, ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'], { encoding: 'utf8' }).trim();
    write(path.join(osite, 'shadow.py'), 'WHERE = "overlay"\n'); // as if installed into the overlay
    const seen = execFileSync(opy, ['-c', 'import basemod, shadow; print(basemod.WHERE, shadow.WHERE)'], { encoding: 'utf8' }).trim();
    assert.equal(seen, 'base overlay');
    assert.equal(fs.readFileSync(path.join(site, 'shadow.py'), 'utf8'), 'WHERE = "base"\n', 'the person\'s venv is unchanged');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a project looks like Python when it has Python files or a Python project file, in it or one folder down', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-py-'));
  try {
    const make = (name, files) => {
      const d = path.join(dir, name);
      for (const f of files) {
        fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
        fs.writeFileSync(path.join(d, f), '');
      }
      fs.mkdirSync(d, { recursive: true });
      return d;
    };
    assert.equal(looksLikePython(null), false);
    assert.equal(looksLikePython(make('js', ['greet.js', 'package.json', 'README.md', 'node_modules/x/a.py'])), false);
    assert.equal(looksLikePython(make('script', ['run.py'])), true);
    assert.equal(looksLikePython(make('pyproject', ['pyproject.toml'])), true);
    assert.equal(looksLikePython(make('reqs', ['requirements-dev.txt'])), true);
    assert.equal(looksLikePython(make('src', ['src/app.py'])), true);
    assert.equal(looksLikePython(make('notebook', ['analysis.ipynb'])), true);
    assert.equal(looksLikePython(make('deep', ['a/b/c.py'])), false);
    const state = envState({ dataDir: path.join(dir, 'data'), projectPath: path.join(dir, 'js') }, { home: dir, env: {} });
    assert.equal(state.python, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task gets its branch\'s own overlay ready first (a step in its console), runs with it first on PATH and is pointed at it', async () => {
  const dir = tmp();
  const before = process.env.CLAUDE_BIN;
  try {
    const app = await repo(path.join(dir, 'app'), { 'README.md': 'app' });
    const prefix = fakeEnv(path.join(dir, 'conda', 'envs', 'ml'));
    const data = path.join(dir, 'data');
    saveEnv(data, { kind: 'conda', name: prefix });
    const out = path.join(dir, 'run.txt');
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fake, `#!/bin/sh
cat >/dev/null
{ echo "PATH=$PATH"; echo "VIRTUAL_ENV=$VIRTUAL_ENV"; echo "ARGS: $*"; } > "${out}"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"result","result":"All done"}'
`, { mode: 0o755 });
    process.env.CLAUDE_BIN = fake;

    const jobs = new Jobs(new Repo(app), data);
    const { overlayDir } = await import('./branchEnvs.js');
    const overlay = overlayDir(data, 'feature/env');
    const asked = [];
    const claimed = [];
    // A stand-in for BranchEnvs: the branch already needs rich, so its overlay is made before Claude starts.
    jobs.branchEnvs = {
      dir: (b) => overlayDir(data, b),
      claim: (b) => claimed.push(b),
      ensure: async (b, { say, output }) => {
        asked.push(b);
        say('Branch Space: making this branch\'s own environment for its extra packages (rich)…');
        output('Successfully installed rich\n');
        write(path.join(overlay, 'bin', 'python'), '#!/bin/sh\n');
        return { overlay, packages: [{ spec: 'rich' }], untried: [], error: null };
      },
    };
    const done = new Promise((resolve) => jobs.on('job', (j) => j.status !== 'running' && resolve(j)));
    const job = await jobs.start({ branch: 'feature/env', base: 'main', prompt: 'Use rich' });
    assert.equal(job.overlay, overlay, 'the branch\'s own, in the project\'s data folder');
    await done;
    assert.deepEqual(asked, ['feature/env']);
    assert.deepEqual(claimed, ['feature/env']);
    assert.deepEqual(jobs.jobs.get('feature/env').overlayPackages, ['rich']);
    const ran = fs.readFileSync(out, 'utf8');
    assert.ok(ran.match(/^PATH=(.*)$/m)[1].includes(`${overlay}/bin${path.delimiter}${prefix}/bin`), 'the overlay first, then the conda environment');
    assert.match(ran, new RegExp(`VIRTUAL_ENV=${overlay.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n`));
    assert.ok(ran.includes(`This branch already has its own overlay environment at \`${overlay}\`, with rich installed`));
    assert.ok(!ran.includes('.branch-space-run/env'), 'not an overlay in the task\'s own folder');
    const step = jobs.consoles.get('feature/env').steps.steps.find((s) => s.id.startsWith('branch-env-'));
    assert.match(step.title, /Getting this branch's own packages ready/);
    assert.match(step.output, /making this branch's own environment[\s\S]*Successfully installed rich/);
    assert.match(fs.readFileSync(job.log, 'utf8'), /"type":"branch-space","text":"Branch Space: making this branch's own environment/);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
