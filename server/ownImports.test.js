// Run with: npm test
// A Python project installed editable (`pip install -e .`) from the person's project folder: commands run in a
// branch's copy get the copy's code first on PYTHONPATH, or a warning when that can't be done (see ownImports.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { jobsNote } from './chatJobs.js';
import { Jobs, systemPrompt } from './jobs.js';
import { editableRecords, importEnv, importNote, ownImports, personEnvs } from './ownImports.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-ownimports-'));
const write = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A pretend environment (a venv or conda environment) with an empty site-packages; returns { prefix, site, env }. */
function fakeEnv(dir, name = 'env') {
  const prefix = path.join(dir, name);
  const site = path.join(prefix, 'lib', 'python3.11', 'site-packages');
  fs.mkdirSync(site, { recursive: true });
  return { prefix, site, env: { kind: 'conda', name, prefix, python: path.join(prefix, 'bin', 'python'), found: true } };
}

/** A project `mypkg` in a src layout (src/mypkg), and a branch's copy of it with a module only on the branch. */
function srcLayout(dir) {
  const project = path.join(dir, 'project');
  const copy = path.join(dir, 'copy');
  for (const root of [project, copy]) write(path.join(root, 'src', 'mypkg', '__init__.py'), `WHERE = ${JSON.stringify(root)}\n`);
  write(path.join(copy, 'src', 'mypkg', 'only_here.py'), 'print("branch code")\n');
  return { project, copy };
}

/** The same in a flat layout (mypkg/ at the top). */
function flatLayout(dir) {
  const project = path.join(dir, 'project');
  const copy = path.join(dir, 'copy');
  for (const root of [project, copy]) write(path.join(root, 'mypkg', '__init__.py'), `WHERE = ${JSON.stringify(root)}\n`);
  write(path.join(copy, 'mypkg', 'only_here.py'), 'print("branch code")\n');
  return { project, copy };
}

/** What setuptools writes for `pip install -e` of a src layout: a .pth naming the src folder, and direct_url.json. */
function installSrc(site, project) {
  write(path.join(site, '__editable__.mypkg-0.1.pth'), `${path.join(project, 'src')}\n`);
  write(path.join(site, 'mypkg-0.1.dist-info', 'direct_url.json'), JSON.stringify({ url: `file://${project}`, dir_info: { editable: true } }));
}

/** What setuptools writes for a flat layout: a .pth that imports a finder mapping the package to its folder. */
function installFlat(site, project) {
  write(path.join(site, '__editable__.mypkg-0.1.pth'), 'import __editable___mypkg_0_1_finder; __editable___mypkg_0_1_finder.install()');
  write(
    path.join(site, '__editable___mypkg_0_1_finder.py'),
    `import sys\nMAPPING: dict[str, str] = {'mypkg': '${path.join(project, 'mypkg')}'}\nNAMESPACES: dict[str, list[str]] = {}\n` +
      // (A cut-down finder like setuptools': appended to sys.meta_path, after the usual path search.)
      'from importlib.machinery import PathFinder\nclass F:\n    @classmethod\n    def find_spec(cls, fullname, path=None, target=None):\n' +
      '        if fullname in MAPPING:\n            import os\n            return PathFinder.find_spec(fullname, path=[os.path.dirname(MAPPING[fullname])])\n' +
      'def install():\n    sys.meta_path.append(F)\n',
  );
  write(path.join(site, 'mypkg-0.1.dist-info', 'direct_url.json'), JSON.stringify({ url: `file://${project}`, dir_info: { editable: true } }));
}

test('a src layout installed editable: the copy\'s src folder goes first on PYTHONPATH', () => {
  const dir = tmp();
  try {
    const { project, copy } = srcLayout(dir);
    const { site, env } = fakeEnv(dir);
    installSrc(site, project);
    const info = ownImports({ env, projectPath: project, folder: copy });
    assert.deepEqual(info.roots, [path.join(copy, 'src')]);
    assert.equal(info.warning, null);
    assert.deepEqual(info.names, ['mypkg']);
    // (The person's own PYTHONPATH stays, after it.)
    assert.deepEqual(importEnv(info.roots, { PYTHONPATH: `/mine${path.delimiter}/also` }), { PYTHONPATH: [path.join(copy, 'src'), '/mine', '/also'].join(path.delimiter) });
    assert.deepEqual(importEnv(info.roots, {}), { PYTHONPATH: path.join(copy, 'src') });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a flat layout installed editable (a setuptools finder, or an old .egg-link): the copy itself goes first', () => {
  const dir = tmp();
  try {
    const { project, copy } = flatLayout(dir);
    const { site, env } = fakeEnv(dir);
    installFlat(site, project);
    assert.deepEqual(ownImports({ env, projectPath: project, folder: copy }), { roots: [copy], warning: null, names: ['mypkg'] });

    const old = fakeEnv(dir, 'old');
    write(path.join(old.site, 'mypkg.egg-link'), `${project}\n.\n`);
    write(path.join(old.site, 'easy-install.pth'), `${project}\n`);
    assert.deepEqual(ownImports({ env: old.env, projectPath: project, folder: copy }), { roots: [copy], warning: null, names: ['mypkg'] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nothing changes without an editable install, for another folder\'s, or in the project folder itself', () => {
  const dir = tmp();
  try {
    const { project, copy } = srcLayout(dir);
    const { site, env } = fakeEnv(dir);
    const none = { roots: [], warning: null, names: [] };
    assert.deepEqual(ownImports({ env, projectPath: project, folder: copy }), none, 'not installed at all');
    write(path.join(site, '__editable__.other-1.0.pth'), `${path.join(dir, 'elsewhere', 'src')}\n`);
    assert.deepEqual(ownImports({ env, projectPath: project, folder: copy }), none, 'another project installed editable');
    installSrc(site, project);
    assert.deepEqual(ownImports({ env, projectPath: project, folder: project }), none, 'the project folder itself');
    assert.deepEqual(ownImports({ env: { kind: 'uv' }, projectPath: project, folder: copy }), none, 'uv builds the copy its own environment');
    assert.deepEqual(ownImports({ env: { ...env, found: false }, projectPath: project, folder: copy }), none, 'an environment not found');
    assert.deepEqual(ownImports({ env, projectPath: project, folder: path.join(dir, 'nowhere') }), none, 'a copy not made yet');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a .venv inside the project folder: its own .pth folders aren\'t taken for the project', () => {
  const dir = tmp();
  try {
    const { project, copy } = srcLayout(dir);
    const { site } = fakeEnv(project, '.venv');
    write(path.join(site, 'pywin32.pth'), 'win32\nwin32/lib\n');
    write(path.join(site, '_virtualenv.pth'), 'import _virtualenv');
    write(path.join(site, '_virtualenv.py'), `X = "${path.join(project, '.venv', 'lib')}"\n`);
    const env = { kind: 'venv', folder: '.venv', prefix: path.join(project, '.venv'), found: true };
    assert.deepEqual(ownImports({ env, projectPath: project, folder: copy }).roots, []);
    installSrc(site, project);
    assert.deepEqual(ownImports({ env, projectPath: project, folder: copy }), { roots: [path.join(copy, 'src')], warning: null, names: ['mypkg'] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when it can\'t be fixed (compiled parts, a build-step loader, an unknown layout), it warns in plain words', () => {
  const dir = tmp();
  try {
    const { project, copy } = srcLayout(dir);
    const { site, env } = fakeEnv(dir);
    installSrc(site, project);
    // Compiled parts built in the project folder, which the copy doesn't have (git never keeps them).
    write(path.join(project, 'src', 'mypkg', '_fast.cpython-311-x86_64-linux-gnu.so'), 'ELF');
    let info = ownImports({ env, projectPath: project, folder: copy });
    assert.deepEqual(info.roots, [], 'the copy isn\'t put first: its compiled parts would be missing');
    assert.match(info.warning, /^This branch's commands may use the code from your project folder, not this branch's/);
    assert.match(info.warning, /mypkg/);
    assert.match(info.warning, /compiled parts/);
    // Once the copy has them too (brought along, or built there), it is fine.
    write(path.join(copy, 'src', 'mypkg', '_fast.cpython-311-x86_64-linux-gnu.so'), 'ELF');
    assert.equal(ownImports({ env, projectPath: project, folder: copy }).warning, null);

    // meson-python / scikit-build-core: a .pth that imports a loader naming the project's build folder.
    const meson = fakeEnv(dir, 'meson');
    write(path.join(meson.site, 'mypkg-editable.pth'), 'import _mypkg_editable_loader');
    write(path.join(meson.site, '_mypkg_editable_loader.py'), `install({'mypkg'}, '${path.join(project, 'build', 'cp311')}', ['ninja'])\n`);
    info = ownImports({ env: meson.env, projectPath: project, folder: copy });
    assert.deepEqual(info.roots, []);
    assert.match(info.warning, /build step/);
    assert.match(info.warning, /the package mypkg is/);

    // Only direct_url.json says it is installed from the project folder: where its code is isn't known.
    const bare = fakeEnv(dir, 'bare');
    write(path.join(bare.site, 'mypkg-0.1.dist-info', 'direct_url.json'), JSON.stringify({ url: `file://${project}`, dir_info: { editable: true } }));
    info = ownImports({ env: bare.env, projectPath: project, folder: copy });
    assert.deepEqual(info.roots, []);
    assert.match(info.warning, /couldn't work out where its code is/);

    // A folder the branch no longer has.
    const gone = fakeEnv(dir, 'gone');
    write(path.join(gone.site, 'mypkg.pth'), `${path.join(project, 'lib')}\n`);
    fs.mkdirSync(path.join(project, 'lib'));
    assert.match(ownImports({ env: gone.env, projectPath: project, folder: copy }).warning, /isn't in this branch's copy/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('which environment is looked in: the project\'s own, else one active where Branch Space started', () => {
  assert.deepEqual(personEnvs({ kind: 'conda', prefix: '/c/envs/x', found: true }), ['/c/envs/x']);
  assert.deepEqual(personEnvs({ kind: 'venv', prefix: '/p/.venv', found: false }), []);
  assert.deepEqual(personEnvs({ kind: 'pixi' }), []);
  assert.deepEqual(personEnvs(null, { VIRTUAL_ENV: '/v', CONDA_PREFIX: '/c' }), ['/v', '/c']);
  assert.deepEqual(personEnvs(null, {}), []);
  assert.deepEqual(editableRecords([]), []);
});

test('Claude is told: what was done, or the warning', () => {
  assert.equal(importNote(null), '');
  assert.equal(importNote({ roots: [], warning: null }), '');
  assert.match(importNote({ roots: ['/c/src'], warning: null }), /PYTHONPATH puts this branch's copy first \(`\/c\/src`\)/);
  assert.match(importNote({ roots: [], warning: 'This branch\'s commands may use the code from your project folder' }), /^Careful: This branch's commands may use/);
});

// --- With a real Python -----------------------------------------------------------------------------------------

const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);

/** A real venv (without pip, made in a moment), with the project "installed" editable the way setuptools does it. */
function realVenv(dir, project, install) {
  const prefix = path.join(dir, 'venv');
  const r = spawnSync(python, ['-m', 'venv', '--without-pip', prefix]);
  if (r.status !== 0) return null;
  const site = spawnSync(path.join(prefix, 'bin', 'python'), ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'], { encoding: 'utf8' }).stdout.trim();
  install(site, project);
  return { kind: 'venv', folder: prefix, prefix, python: path.join(prefix, 'bin', 'python'), found: true };
}

const runPy = (env, args, extra = {}) =>
  spawnSync(env.python, args, { cwd: os.tmpdir(), encoding: 'utf8', env: { ...process.env, PYTHONPATH: '', ...extra } });

for (const [layout, make, install] of [['src', srcLayout, installSrc], ['flat', flatLayout, installFlat]]) {
  test(`with a real Python (${layout} layout): the branch's module loads, and the branch's version of the package`, { skip: !python || process.platform === 'win32' }, () => {
    const dir = tmp();
    try {
      const { project, copy } = make(dir);
      const env = realVenv(dir, project, install);
      if (!env) return;
      // As in the issue: without it, a module only on the branch isn't found, and the package is the project folder's.
      assert.match(runPy(env, ['-m', 'mypkg.only_here']).stderr, /No module named mypkg\.only_here/);
      assert.equal(runPy(env, ['-c', 'import mypkg; print(mypkg.WHERE)']).stdout.trim(), project);
      const extra = importEnv(ownImports({ env, projectPath: project, folder: copy }).roots, {});
      assert.equal(runPy(env, ['-m', 'mypkg.only_here'], extra).stdout.trim(), 'branch code');
      assert.equal(runPy(env, ['-c', 'import mypkg; print(mypkg.WHERE)'], extra).stdout.trim(), copy);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

// --- Where branch commands get their environment ----------------------------------------------------------------

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'project');
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

test('the chat\'s commands in a branch\'s copy get the copy first; in the project folder nothing changes', async () => {
  const dir = tmp();
  try {
    const { project, copy } = srcLayout(dir);
    await makeRepo(dir);
    const { site, env } = fakeEnv(dir);
    installSrc(site, project);
    const chats = new Chats(new Repo(project), path.join(dir, 'data'), { bin: '/bin/false', runFolder: () => copy, projectEnv: () => env });
    const there = chats.envFor(copy);
    assert.equal(there.PYTHONPATH.split(path.delimiter)[0], path.join(copy, 'src'));
    assert.equal(there.CONDA_PREFIX, env.prefix, 'the environment itself is still used');
    assert.equal(chats.codeWarningFor(copy), null);
    assert.equal(chats.envFor(project).PYTHONPATH, undefined);

    // Compiled parts: no change, but a warning for the card.
    write(path.join(project, 'src', 'mypkg', '_fast.so'), 'ELF');
    assert.equal(chats.envFor(copy).PYTHONPATH, undefined);
    assert.match(chats.codeWarningFor(copy), /may use the code from your project folder/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Console run on a branch carries the warning, and Claude is told it with the chat\'s jobs', async () => {
  const dir = tmp();
  try {
    const { project, copy } = srcLayout(dir);
    await makeRepo(dir);
    const { site, env } = fakeEnv(dir);
    installSrc(site, project);
    write(path.join(project, 'src', 'mypkg', '_fast.so'), 'ELF');
    await git(['branch', 'feature/x'], { cwd: project });
    const chats = new Chats(new Repo(project), path.join(dir, 'data'), { bin: '/bin/false', runFolder: () => copy, projectEnv: () => env });
    const { tab, job } = await chats.consoleRun({ command: 'echo hi', branch: 'feature/x' });
    assert.ok(tab);
    assert.match(job.codeWarning, /may use the code from your project folder/, 'the Console run carries the warning');
    assert.match(jobsNote([{ ...chats.jobs.get(job.id), text: 'hi\n' }]), /careful, Python may have loaded the project folder's code/);
    await new Promise((resolve) => {
      const check = () => (chats.jobs.get(job.id)?.status === 'running' ? setTimeout(check, 20) : resolve());
      check();
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task\'s own folder gets its code first on PYTHONPATH, and Claude\'s instructions say so', () => {
  const dir = tmp();
  try {
    const { project, copy } = srcLayout(dir);
    const { site, env } = fakeEnv(dir);
    installSrc(site, project);
    const jobs = new Jobs(new Repo(project), path.join(dir, 'data'));
    const job = { branch: 'feature/x', base: 'main', kind: 'task', prompt: 'Do it', worktree: copy, env };
    const imports = jobs.importsOf(job);
    assert.deepEqual(imports.roots, [path.join(copy, 'src')]);
    assert.equal(jobs.jobEnv(job, imports).PYTHONPATH.split(path.delimiter)[0], path.join(copy, 'src'));
    assert.match(systemPrompt(job, { imports }), /PYTHONPATH puts this branch's copy first/);
    assert.doesNotMatch(systemPrompt(job), /PYTHONPATH puts this branch's copy first/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the card shows the warning from the command, or from its job', async () => {
  const { codeWarning } = await import('../web/src/chatRun.js');
  assert.equal(codeWarning({}), '');
  assert.equal(codeWarning({ codeWarning: 'Careful' }), 'Careful');
  assert.equal(codeWarning({}, { codeWarning: 'From the job' }), 'From the job');
  assert.equal(codeWarning(null), '');
});
