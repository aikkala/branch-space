// Run with: npm test — each branch's own overlay environment for its extra packages (conda environment or venv projects).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  BranchEnvs, addedDeps, depsFingerprint, depsIn, ENVS_DIR, isDepFile, overlayAction, overlayDir, overlaysApply,
} from './branchEnvs.js';
import { Repo } from './repo.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-benv-'));
const write = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A project with requirements.txt and environment.yml on main, and `feature/x`, which adds packages. */
function project(dir) {
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: work, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  write(path.join(work, 'requirements.txt'), 'numpy>=1.26\npandas\n');
  write(path.join(work, 'environment.yml'), 'name: fit\ndependencies:\n  - python=3.11\n  - scipy\n');
  write(path.join(work, 'app.py'), 'print(1)\n');
  g('add', '.');
  g('commit', '-q', '-m', 'start');
  g('checkout', '-q', '-b', 'feature/x');
  write(path.join(work, 'requirements.txt'), 'numpy>=2.0\npandas\nrich==13.7.1  # pretty output\n');
  write(path.join(work, 'environment.yml'), 'name: fit\ndependencies:\n  - python=3.11\n  - scipy\n  - conda-forge::onlyconda=1.2\n');
  g('commit', '-q', '-am', 'needs rich');
  g('checkout', '-q', 'main');
  return { work, g };
}

/** The person's own conda environment, made up: a folder with conda-meta and a python. */
function condaEnv(dir) {
  const prefix = path.join(dir, 'conda', 'envs', 'fit');
  fs.mkdirSync(path.join(prefix, 'conda-meta'), { recursive: true });
  write(path.join(prefix, 'bin', 'python'), '#!/bin/sh\n');
  return { kind: 'conda', name: 'fit', prefix, python: path.join(prefix, 'bin', 'python'), found: true };
}

/**
 * A stand-in for running the build's commands: records them; "making" the overlay makes its bin/python; pip "installs"
 * unless the package is in `fails`.
 */
function fakeRun({ fails = [] } = {}) {
  const ran = [];
  const run = async (command, { onOutput = () => {} } = {}) => {
    ran.push(command);
    const made = / -m venv (?:--system-site-packages )?(\S+)/.exec(command);
    if (made) {
      write(path.join(made[1].replace(/^'|'$/g, ''), 'bin', 'python'), '#!/bin/sh\n');
      return { code: 0, output: '' };
    }
    if (/ -m pip install /.test(command)) {
      const bad = fails.find((f) => command.includes(f));
      onOutput(bad ? `ERROR: No matching distribution found for ${bad}\n` : 'Successfully installed\n');
      return { code: bad ? 1 : 0, output: bad ? `ERROR: No matching distribution found for ${bad}` : 'Successfully installed' };
    }
    return { code: 0, output: '' };
  };
  return { run, ran };
}

test('each branch\'s overlay has its own folder in the project\'s data folder, outside every worktree', () => {
  const data = '/data/proj';
  const a = overlayDir(data, 'feature/a');
  assert.equal(path.dirname(a), path.join(data, ENVS_DIR));
  assert.notEqual(a, overlayDir(data, 'feature_a'), 'names that look alike get folders of their own');
  assert.notEqual(a, overlayDir(data, 'feature/b'));
  assert.equal(a, overlayDir(data, 'feature/a'), 'the same branch, the same folder (a later task reuses it)');
  assert.equal(path.basename(a), 'feature_a', 'the shared folder-name rule (branchFolder.js)');
  assert.match(path.basename(overlayDir(data, 'feature_a')), /^feature_a-[0-9a-f]{8}$/);
  assert.ok(!a.includes('worktrees'));
});

test('only the person\'s own conda environment or venv gets overlays; uv, pixi and poetry build their own', () => {
  assert.equal(overlaysApply({ kind: 'conda', name: 'x', prefix: '/c', found: true }), true);
  assert.equal(overlaysApply({ kind: 'venv', folder: '.venv', prefix: '/p/.venv', found: true }), true);
  assert.equal(overlaysApply({ kind: 'conda', name: 'x', prefix: null, found: false }), false);
  for (const kind of ['uv', 'pixi', 'poetry', 'none']) assert.equal(overlaysApply({ kind }), false);
  assert.equal(overlaysApply(null), false);
});

test('the dependencies in requirements files, environment.yml (conda and pip) and pyproject.toml', () => {
  assert.ok(isDepFile('requirements.txt') && isDepFile('requirements-dev.txt') && isDepFile('sub/environment.yaml') && isDepFile('pyproject.toml'));
  assert.ok(!isDepFile('setup.py') && !isDepFile('README.md'));
  assert.deepEqual(depsIn('requirements.txt', '# hi\nNumPy>=2  # new\n-r base.txt\n-e .\nrich[jupyter]==13.7 ; python_version>"3.8"\n'), [
    { name: 'numpy', spec: 'NumPy>=2' },
    { name: 'rich', spec: 'rich[jupyter]==13.7 ; python_version>"3.8"' },
  ]);
  const yml = 'name: fit\nchannels: [conda-forge]\ndependencies:\n  - python=3.11\n  - pip\n  - numpy=1.26=py311_0\n  - conda-forge::scipy >=1.11\n  - pip:\n    - rich==13\n  - torch 2.1\nvariables:\n  - not: this\n';
  assert.deepEqual(depsIn('environment.yml', yml), [
    { name: 'numpy', spec: 'numpy==1.26.*', conda: true },
    { name: 'scipy', spec: 'scipy>=1.11', conda: true },
    { name: 'rich', spec: 'rich==13' },
    { name: 'torch', spec: 'torch==2.1.*', conda: true },
  ]);
  const toml = '[project]\nname = "app"\ndependencies = [\n  "numpy>=2",\n  \'rich\',\n]\n\n[project.optional-dependencies]\ntest = ["pytest>=8"]\n\n[dependency-groups]\ndev = ["ruff"]\n\n[tool.other]\nx = ["no"]\n';
  assert.deepEqual(depsIn('pyproject.toml', toml).map((d) => d.spec), ['numpy>=2', 'rich', 'pytest>=8', 'ruff']);
});

test('what a branch adds: new packages and changed requirements, each once, pip ones before conda ones', () => {
  const added = addedDeps({
    'requirements.txt': { old: 'numpy>=1.26\npandas\n', now: 'numpy>=2.0\npandas\nrich\n' },
    'environment.yml': { old: null, now: 'dependencies:\n  - rich\n  - onlyconda\n' },
  });
  assert.deepEqual(added.map((d) => [d.spec, !!d.conda, d.file]), [
    ['numpy>=2.0', false, 'requirements.txt'],
    ['onlyconda', true, 'environment.yml'],
    ['rich', false, 'requirements.txt'],
  ]);
  assert.deepEqual(addedDeps({ 'requirements.txt': { old: 'a\n', now: 'a\n' } }), [], 'nothing new, nothing to install');
});

test('the rebuild decision goes by the fingerprint of what the branch needs', () => {
  const pk = [{ name: 'rich', spec: 'rich' }];
  const needs = { packages: pk, fingerprint: depsFingerprint(pk, '/c') };
  const built = { base: '/c', fingerprint: needs.fingerprint };
  assert.equal(overlayAction({ needs: { packages: [] }, manifest: null, exists: false, base: '/c' }), 'none');
  assert.equal(overlayAction({ needs: { packages: [] }, manifest: built, exists: true, base: '/c' }), 'remove', 'it needs none any more');
  assert.equal(overlayAction({ needs, manifest: null, exists: false, base: '/c' }), 'build', 'none yet');
  assert.equal(overlayAction({ needs, manifest: built, exists: false, base: '/c' }), 'build', 'its folder is gone');
  assert.equal(overlayAction({ needs, manifest: built, exists: true, base: '/c' }), 'ok', 'unchanged: used as it is');
  assert.equal(overlayAction({ needs, manifest: { ...built, fingerprint: 'old' }, exists: true, base: '/c' }), 'update', 'its packages changed');
  assert.equal(overlayAction({ needs, manifest: { fingerprint: null }, exists: true, base: '/c' }), 'update', 'made by a task itself: its packages are installed into it');
  assert.equal(overlayAction({ needs, manifest: { ...built, base: '/other' }, exists: true, base: '/c' }), 'build', 'on top of another environment now: made afresh');
  assert.equal(overlayAction({ needs, manifest: built, exists: true, base: '/c', rebuild: true }), 'build', '"Rebuild"');
  assert.notEqual(depsFingerprint(pk, '/c'), depsFingerprint([{ name: 'rich', spec: 'rich==13' }], '/c'));
  assert.notEqual(depsFingerprint(pk, '/c'), depsFingerprint(pk, '/d'));
});

test('a branch\'s packages come from its dependency files compared with where it left the main line', async () => {
  const dir = tmp();
  try {
    const { work } = project(dir);
    const envs = new BranchEnvs(path.join(dir, 'data'), { repo: new Repo(work) });
    const needs = await envs.needs('feature/x');
    assert.deepEqual(needs.packages.map((p) => p.spec), ['numpy>=2.0', 'onlyconda==1.2.*', 'rich==13.7.1']);
    assert.equal(await envs.needs('main'), null, 'the main line has none');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('built lazily before a run, reused while nothing changes, updated when the branch\'s packages change', async () => {
  const dir = tmp();
  try {
    const { work, g } = project(dir);
    const env = condaEnv(dir);
    const data = path.join(dir, 'data');
    const { run, ran } = fakeRun({ fails: ['onlyconda'] });
    const envs = new BranchEnvs(data, { repo: new Repo(work), projectEnv: () => env, run });
    const said = [];
    const out = [];
    const got = await envs.ensure('feature/x', { say: (t) => said.push(t), output: (c) => out.push(c) });
    const dirX = overlayDir(data, 'feature/x');
    assert.equal(got.overlay, dirX);
    assert.equal(got.error, null);
    assert.ok(ran[0].startsWith(`${env.python} -m venv --system-site-packages ${dirX}`), 'made on top of the person\'s conda environment');
    assert.ok(ran[1].includes(`${dirX}/bin/python -m pip install`) && ran[1].includes("'numpy>=2.0'") && ran[1].includes('rich==13.7.1'), 'the pip packages together');
    assert.ok(ran[2].includes('onlyconda==1.2.*'), 'the conda one on its own');
    assert.ok(ran.every((c) => !c.includes(`${env.prefix}/bin/python -m pip`)), 'nothing is installed into the person\'s environment');
    assert.match(said[0], /making this branch's own environment for its extra packages .* on top of the conda environment `fit`, which stays as it is/);
    assert.ok(said.some((t) => /onlyconda==1\.2\.\* couldn't be installed with pip \(perhaps only on conda\)/.test(t)));
    assert.match(said.at(-1), /own environment is ready/);
    assert.ok(out.join('').includes('Successfully installed'), 'pip\'s own output goes to the run too');
    assert.deepEqual(got.untried, ['onlyconda==1.2.*']);

    // Nothing changed: used as it is, nothing run.
    ran.length = 0;
    said.length = 0;
    assert.equal((await envs.ensure('feature/x', { say: (t) => said.push(t) })).overlay, dirX);
    assert.deepEqual([ran, said], [[], []]);
    assert.deepEqual(envs.view(['main', 'feature/x']), {
      'feature/x': { packages: ['numpy>=2.0', 'onlyconda==1.2.*', 'rich==13.7.1'], untried: ['onlyconda==1.2.*'], builtAt: envs.readManifest('feature/x').builtAt, ready: true, building: false, error: null },
    });

    // The branch needs another package: installed into it, not made again.
    g('checkout', '-q', 'feature/x');
    write(path.join(work, 'requirements.txt'), 'numpy>=2.0\npandas\nrich==13.7.1\nhttpx\n');
    g('commit', '-q', '-am', 'needs httpx');
    g('checkout', '-q', 'main');
    await envs.ensure('feature/x', { say: (t) => said.push(t) });
    assert.ok(!ran.some((c) => c.includes('-m venv')), 'not made afresh');
    assert.ok(ran[0].includes('httpx'));
    assert.match(said[0], /this branch's packages changed/);

    // "Rebuild": made afresh.
    ran.length = 0;
    await envs.ensure('feature/x', { rebuild: true });
    assert.ok(ran[0].includes('-m venv'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('if it can\'t be built the run goes on with the person\'s environment, saying so; uv projects and the main line get none', async () => {
  const dir = tmp();
  try {
    const { work } = project(dir);
    const env = condaEnv(dir);
    const { run, ran } = fakeRun({ fails: ['rich'] });
    const envs = new BranchEnvs(path.join(dir, 'data'), { repo: new Repo(work), projectEnv: () => env, run });
    const said = [];
    const got = await envs.ensure('feature/x', { say: (t) => said.push(t) });
    assert.equal(got.overlay, null);
    assert.match(got.error, /pip couldn't install .*rich/);
    assert.match(said.at(-1), /This run goes on with the conda environment `fit` alone, so it may fail on a missing package\. Nothing was installed into it\./);
    assert.match(envs.view(['feature/x'])['feature/x'].error, /pip couldn't install/);
    assert.equal(envs.readManifest('feature/x'), null, 'not marked as built, so the next run tries again');

    ran.length = 0;
    assert.equal((await envs.ensure('main')).overlay, null);
    const uv = new BranchEnvs(path.join(dir, 'data2'), { repo: new Repo(work), projectEnv: () => ({ kind: 'uv' }), run });
    assert.equal((await uv.ensure('feature/x')).overlay, null);
    assert.deepEqual(ran, [], 'nothing built for either');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the overlay goes when its branch is merged into the main line or removed, but never while something runs on it', async () => {
  const dir = tmp();
  try {
    const { work, g } = project(dir);
    const env = condaEnv(dir);
    const data = path.join(dir, 'data');
    const busy = new Set();
    const envs = new BranchEnvs(data, { repo: new Repo(work), projectEnv: () => env, run: fakeRun().run, busy: (b) => busy.has(b) });
    g('branch', 'feature/y', 'feature/x');
    await envs.ensure('feature/x');
    await envs.ensure('feature/y');
    assert.ok(envs.exists('feature/x') && envs.exists('feature/y'));
    assert.deepEqual(envs.branches().sort(), ['feature/x', 'feature/y']);

    // Merged into the main line: it needs nothing more (the person updates their own environment) and is cleared away.
    g('merge', '-q', '--no-ff', '-m', 'take x', 'feature/x');
    busy.add('feature/x');
    assert.deepEqual(envs.sweep({ branches: ['main', 'feature/x', 'feature/y'], finished: new Set(['feature/x']) }), [], 'not while something runs on it');
    busy.clear();
    assert.deepEqual(envs.sweep({ branches: ['main', 'feature/x', 'feature/y'], finished: new Set(['feature/x']) }), ['feature/x']);
    assert.ok(!fs.existsSync(overlayDir(data, 'feature/x')));
    assert.ok(envs.exists('feature/y'), 'another branch\'s stays');

    // Removed in Branch Space (or gone some other way).
    envs.remove('feature/y');
    assert.ok(!fs.existsSync(overlayDir(data, 'feature/y')));
    assert.deepEqual(envs.branches(), []);
    // (feature/y needs nothing beyond the main line now that feature/x is in it: no overlay is made for it.)
    assert.equal((await envs.ensure('feature/y')).overlay, null);
    g('checkout', '-q', '-b', 'feature/w', 'main');
    write(path.join(work, 'requirements.txt'), 'numpy>=2.0\npandas\nrich==13.7.1\nhttpx\n');
    g('commit', '-q', '-am', 'needs httpx');
    g('checkout', '-q', 'main');
    assert.ok((await envs.ensure('feature/w')).overlay);
    assert.deepEqual(envs.sweep({ branches: ['main'] }), ['feature/w'], 'a branch deleted outside Branch Space');

    // A branch made from another one starts without one.
    g('branch', 'feature/z', 'feature/y');
    assert.equal(envs.exists('feature/z'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task\'s own overlay is claimed for its branch, and its packages are installed into it on the next run', async () => {
  const dir = tmp();
  try {
    const { work } = project(dir);
    const env = condaEnv(dir);
    const data = path.join(dir, 'data');
    const { run, ran } = fakeRun();
    const envs = new BranchEnvs(data, { repo: new Repo(work), projectEnv: () => env, run });
    envs.claim('feature/x');
    write(path.join(overlayDir(data, 'feature/x'), 'bin', 'python'), '#!/bin/sh\n'); // as Claude made it
    assert.deepEqual(envs.branches(), ['feature/x']);
    assert.deepEqual(envs.view(['feature/x']), {}, 'nothing to show until Branch Space knows its packages');
    await envs.ensure('feature/x');
    assert.ok(!ran.some((c) => c.includes('-m venv')), 'the task\'s overlay is kept');
    assert.ok(ran.some((c) => c.includes('rich==13.7.1')));
    assert.equal(envs.view(['feature/x'])['feature/x'].ready, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the real thing: an overlay made on a venv for a branch is used, and the person\'s venv is unchanged', { timeout: 120000 }, async (t) => {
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
    const { work, g } = project(dir);
    // The person's own venv, with nothing installed by us.
    const base = path.join(dir, 'myvenv');
    execFileSync(py, ['-m', 'venv', '--without-pip', base]);
    const env = { kind: 'venv', folder: base, prefix: base, python: path.join(base, 'bin', 'python'), found: true };
    const before = fs.readdirSync(base, { recursive: true }).sort();
    const ran = [];
    // Real venv making; pip stands in (no network in tests), "installing" by writing a module into the overlay.
    const run = async (command, opts) => {
      ran.push(command);
      if (command.includes(' -m pip install ')) {
        const opy = command.split(' ')[0];
        const site = execFileSync(opy, ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'], { encoding: 'utf8' }).trim();
        write(path.join(site, 'tinypkg.py'), 'WHERE = "overlay"\n');
        return { code: 0, output: '' };
      }
      return new Promise((resolve) => {
        try {
          execFileSync('/bin/sh', ['-c', command.replace(' -m venv ', ' -m venv --without-pip ')]);
          resolve({ code: 0, output: '' });
        } catch (err) {
          opts?.onOutput?.(String(err.stderr ?? ''));
          resolve({ code: 1, output: String(err.stderr ?? err.message) });
        }
      });
    };
    g('checkout', '-q', '-b', 'feature/real');
    write(path.join(work, 'requirements.txt'), 'numpy>=1.26\npandas\ntinypkg\n');
    g('commit', '-q', '-am', 'needs tinypkg');
    g('checkout', '-q', 'main');
    const envs = new BranchEnvs(path.join(dir, 'data'), { repo: new Repo(work), projectEnv: () => env, run });
    const got = await envs.ensure('feature/real');
    assert.equal(got.error, null);
    const { envProcess } = await import('./projectEnv.js');
    const procEnv = { ...process.env, ...envProcess(env, process.env, { overlay: got.overlay }) };
    delete procEnv.PYTHONHOME;
    const seen = execFileSync('python', ['-c', 'import sys, tinypkg; print(sys.prefix == sys.base_prefix, tinypkg.WHERE)'], { env: procEnv, encoding: 'utf8' }).trim();
    assert.equal(seen, 'False overlay', '`python` on PATH is the overlay\'s, and sees the branch\'s package');
    assert.deepEqual(fs.readdirSync(base, { recursive: true }).sort(), before, 'the person\'s venv is unchanged');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in the app: removing a branch or merging it into the main line takes its overlay away; the panel gets the packages and can rebuild', { timeout: 60000 }, async () => {
  const dir = tmp();
  const { work, g } = project(dir);
  g('checkout', '-q', '-b', 'feature/y', 'main');
  write(path.join(work, 'requirements.txt'), 'numpy>=1.26\npandas\nhttpx\n');
  g('commit', '-q', '-am', 'needs httpx');
  g('checkout', '-q', 'main');
  const data = path.join(dir, 'data');
  // The project runs in a made-up conda environment, saved as its setting.
  const env = condaEnv(dir);
  write(path.join(data, 'environment.json'), JSON.stringify({ kind: 'conda', name: env.prefix }));
  // As Branch Space would have built them: a folder with a python and the manifest next to it.
  const built = (b, packages) => {
    write(path.join(overlayDir(data, b), 'bin', 'python'), '#!/bin/sh\n');
    write(`${overlayDir(data, b)}.json`, JSON.stringify({ branch: b, base: env.prefix, fingerprint: 'f', packages: packages.map((spec) => ({ name: spec, spec })), untried: [] }));
  };
  built('feature/x', ['rich']);
  built('feature/y', ['httpx']);
  const { openProject } = await import('./project.js');
  const express = (await import('express')).default;
  const proj = await openProject(work, { dataDir: data, syncSeconds: 0, prCheckSeconds: 0, log: { log() {}, error() {} } });
  const app = express();
  app.use(express.json());
  app.use('/', proj.router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (url, body) => {
    const res = await fetch(`${base}${url}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return res.json();
  };
  try {
    const state = await call('/state');
    assert.deepEqual(state.branchEnvs['feature/x'].packages, ['rich'], 'the panel lists the branch\'s own packages');
    assert.equal(state.branchEnvs.main, undefined);

    await call('/branches/remove', { branch: 'feature/x' });
    assert.ok(!fs.existsSync(overlayDir(data, 'feature/x')), 'removed with the branch');
    assert.ok(!fs.existsSync(`${overlayDir(data, 'feature/x')}.json`));

    const merged = await call('/merge', { source: 'feature/y', target: 'main' });
    assert.equal(merged.status, 'clean');
    assert.ok(!fs.existsSync(overlayDir(data, 'feature/y')), 'merged into the main line: done with');

    // "Rebuild" of a branch that isn't there is refused in plain words.
    const rebuilt = await call('/branch-env/rebuild', { branch: 'nope' });
    assert.match(rebuilt.error, /There is no branch called 'nope'/);
  } finally {
    server.close();
    proj.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an overlay built under the old folder name is still removed with its branch', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-legacy-'));
  const old = path.join(data, ENVS_DIR, `feature_a-${crypto.createHash('sha1').update('feature/a').digest('hex').slice(0, 8)}`);
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(`${old}.json`, '{}');
  new BranchEnvs(data, {}).remove('feature/a');
  assert.ok(!fs.existsSync(old) && !fs.existsSync(`${old}.json`));
  fs.rmSync(data, { recursive: true, force: true });
});
