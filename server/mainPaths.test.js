// Run with: npm test
// A run in a branch's copy whose variables or command name the project folder (or another branch's copy) by an
// absolute path would quietly use that code: its card warns, and Claude is told (see mainPaths.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { jobsNote } from './chatJobs.js';
import { Jobs, systemPrompt } from './jobs.js';
import { mergeVars } from './projectVars.js';
import { absolutePaths, mainPaths, mainPathsNote, mainPathsWarning } from './mainPaths.js';

const write = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const v = (name, value, secret = false) => ({ name, value, secret });

/**
 * A git project with src/pkg and train.py, a worktree for this run (feature/x) and one for another branch
 * (feature/other), a data folder outside the project and Branch Space's data folder. In a fresh temporary folder.
 */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-mainpaths-'));
  const project = path.join(dir, 'project');
  write(path.join(project, 'src', 'pkg', '__init__.py'), '');
  write(path.join(project, 'train.py'), 'print(1)\n');
  write(path.join(project, '.gitignore'), 'data/\n.venv/\n');
  await git(['init', '-q', '-b', 'main'], { cwd: project });
  await git(['add', '.'], { cwd: project });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: project });
  const data = path.join(dir, 'bs-data');
  const own = path.join(data, 'worktrees', 'feature_x');
  const other = path.join(data, 'worktrees', 'feature_other');
  await git(['worktree', 'add', '-q', '-b', 'feature/x', own], { cwd: project });
  await git(['worktree', 'add', '-q', '-b', 'feature/other', other], { cwd: project });
  const outside = path.join(dir, 'datasets', 'big.csv');
  write(outside, 'a,b\n');
  return { dir, project, own, other, data, outside, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a job variable into the project folder warns, naming it, the path and a relative one to use', async () => {
  const s = await setup();
  try {
    const found = mainPaths({ vars: [v('PYTHONPATH', path.join(s.project, 'src'))], folder: s.own, projectPath: s.project, dataDir: s.data });
    assert.equal(found.length, 1);
    assert.deepEqual({ ...found[0] }, { name: 'PYTHONPATH', path: path.join(s.project, 'src'), main: true, branch: null, rel: 'src' });
    const warning = mainPathsWarning(found);
    assert.match(warning, /^PYTHONPATH points into the project folder \(main\) at /);
    assert.ok(warning.includes(path.join(s.project, 'src')), warning);
    assert.match(warning, /not into this branch's copy, so this run may use main's code/);
    assert.match(warning, /PYTHONPATH=src/);
    assert.match(mainPathsNote(found, { who: 'your commands here' }), /^Careful, for your commands here: `PYTHONPATH` points into the project folder \(main\)/);
    // Any variable whose value is an absolute path into the project folder counts, also in a list of them.
    const list = mainPaths({ vars: [v('MY_CODE', `/usr/lib:${path.join(s.project, 'train.py')}`)], folder: s.own, projectPath: s.project });
    assert.equal(list.length, 1);
    assert.equal(list[0].rel, 'train.py');
  } finally {
    s.done();
  }
});

test('a relative path, a path into the run\'s own copy and a data file outside the project don\'t warn', async () => {
  const s = await setup();
  try {
    const vars = [
      v('PYTHONPATH', 'src'),
      v('PATH', path.join(s.own, 'bin')),
      v('DATA', s.outside),
      v('HOME_ISH', '/usr/local/share'),
      v('WANDB_DIR', path.join(s.data, 'outputs')),
      v('API_URL', 'https://example.com/api/v1'),
    ];
    assert.deepEqual(mainPaths({ vars, command: `python train.py --data ${s.outside} --out=${path.join(s.own, 'out')}`, folder: s.own, projectPath: s.project, dataDir: s.data }), []);
    assert.equal(mainPathsWarning([]), null);
    assert.equal(mainPathsNote([]), '');
  } finally {
    s.done();
  }
});

test('a run in the project folder itself never warns', async () => {
  const s = await setup();
  try {
    const found = mainPaths({ vars: [v('PYTHONPATH', path.join(s.project, 'src'))], command: `python ${path.join(s.project, 'train.py')}`, folder: s.project, projectPath: s.project });
    assert.deepEqual(found, []);
  } finally {
    s.done();
  }
});

test('the command\'s own text counts: a script by its absolute path, an inline PYTHONPATH', async () => {
  const s = await setup();
  try {
    const script = mainPaths({ command: `python ${path.join(s.project, 'train.py')} --epochs 3`, folder: s.own, projectPath: s.project });
    assert.equal(script.length, 1);
    assert.equal(script[0].name, null);
    assert.match(mainPathsWarning(script), /^the command points into the project folder \(main\) at .*train\.py.*\(such as train\.py rather than /);
    const inline = mainPaths({ command: `PYTHONPATH=${path.join(s.project, 'src')}:lib python -m pkg`, folder: s.own, projectPath: s.project });
    assert.deepEqual(inline.map((f) => [f.name, f.rel]), [['PYTHONPATH', 'src']]);
  } finally {
    s.done();
  }
});

test('a path into another branch\'s copy warns with that branch\'s name; one through a symlink is resolved', async () => {
  const s = await setup();
  try {
    const found = mainPaths({ vars: [v('PYTHONPATH', path.join(s.other, 'src'))], folder: s.own, projectPath: s.project, dataDir: s.data });
    assert.deepEqual(found.map((f) => [f.main, f.branch, f.rel]), [[false, 'feature/other', 'src']]);
    assert.match(mainPathsWarning(found), /PYTHONPATH points into branch feature\/other's copy at .*so this run may use that copy's code/);

    const link = path.join(s.dir, 'proj-link');
    fs.symlinkSync(s.project, link);
    const viaLink = mainPaths({ vars: [v('PYTHONPATH', path.join(link, 'src'))], folder: s.own, projectPath: s.project });
    assert.deepEqual(viaLink.map((f) => [f.main, f.rel]), [[true, 'src']]);
  } finally {
    s.done();
  }
});

test('environments, secrets and what only the project folder has are left alone (unless they load code)', async () => {
  const s = await setup();
  try {
    // A venv kept in the project folder (git ignores it): the environment's own folder.
    write(path.join(s.project, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
    fs.mkdirSync(path.join(s.project, '.venv', 'bin'), { recursive: true });
    // An untracked data folder only the project folder has.
    write(path.join(s.project, 'data', 'x.csv'), '1\n');
    const quiet = mainPaths({
      vars: [v('PATH', path.join(s.project, '.venv', 'bin')), v('DATA_DIR', path.join(s.project, 'data')), v('SECRET_PATH', path.join(s.project, 'src'), true)],
      folder: s.own,
      projectPath: s.project,
    });
    assert.deepEqual(quiet, []);
    // On PYTHONPATH it is code, though, wherever it is.
    const code = mainPaths({ vars: [v('PYTHONPATH', path.join(s.project, 'data'))], folder: s.own, projectPath: s.project });
    assert.equal(code.length, 1);
    // A conda prefix given as the environment's folder.
    assert.deepEqual(mainPaths({ vars: [v('PYTHONPATH', path.join(s.project, 'src'))], folder: s.own, projectPath: s.project, envPrefixes: [path.join(s.project, 'src')] }), []);
  } finally {
    s.done();
  }
});

test('the absolute paths in a text: lists, options, quotes; not URLs', () => {
  assert.deepEqual(absolutePaths('/a/b:/c "/d e" --x=/f rel ./g https://host/p'), ['/a/b', '/c', '/d', '/f']);
});

/** Chats for the test project, its commands on feature/x running in that worktree, with `vars` as the project's. */
function chatsFor(s, folder, vars = [], more = {}) {
  return new Chats(new Repo(s.project), s.data, { bin: '/bin/false', runFolder: () => folder, projectVars: (jobVars) => mergeVars(vars, jobVars), ...more });
}

async function ended(chats, id) {
  await new Promise((resolve) => {
    const check = () => (chats.jobs.get(id)?.status === 'running' ? setTimeout(check, 20) : resolve());
    check();
  });
}

test('a Console job on a branch carries the warning for a project variable or its own, and Claude hears it', async () => {
  const s = await setup();
  try {
    const chats = chatsFor(s, s.own, [v('PYTHONPATH', path.join(s.project, 'src'))]);
    const { job } = await chats.consoleRun({ command: 'echo hi', branch: 'feature/x' });
    assert.match(job.codeWarning, /PYTHONPATH points into the project folder \(main\)/);
    assert.match(chats.jobs.get(job.id).codeWarning, /PYTHONPATH=src/, 'kept with the job\'s record');
    assert.match(jobsNote([{ ...chats.jobs.get(job.id), text: 'hi\n' }]), /careful, it may have used other code than this branch's.*PYTHONPATH points into the project folder/);
    await ended(chats, job.id);

    // The job's own variable (no project ones) and the command itself.
    const plain = chatsFor(s, s.own);
    const own = await plain.consoleRun({ command: 'echo hi', branch: 'feature/x', jobVars: [v('EXTRA', path.join(s.project, 'train.py'))] });
    assert.match(own.job.codeWarning, /^EXTRA points into the project folder \(main\)/);
    await ended(plain, own.job.id);
    const cmd = await plain.consoleRun({ command: `cat ${path.join(s.project, 'train.py')}`, branch: 'feature/x' });
    assert.match(cmd.job.codeWarning, /^the command points into the project folder/);
    await ended(plain, cmd.job.id);
    const fine = await plain.consoleRun({ command: `cat train.py ${s.outside}`, branch: 'feature/x' });
    assert.equal(fine.job.codeWarning, null);
    await ended(plain, fine.job.id);
  } finally {
    s.done();
  }
});

test('a run in the project folder gets no warning; with an import warning too, the card shows both', async () => {
  const s = await setup();
  try {
    const vars = [v('PYTHONPATH', path.join(s.project, 'src'))];
    const inProject = chatsFor(s, s.project, vars);
    assert.equal(inProject.codeWarningFor(s.project, { command: `python ${path.join(s.project, 'train.py')}` }), null);

    // A pretend conda environment with the project installed editable from the project folder, with compiled parts.
    const site = path.join(s.dir, 'env', 'lib', 'python3.11', 'site-packages');
    write(path.join(site, '__editable__.pkg-0.1.pth'), `${path.join(s.project, 'src')}\n`);
    write(path.join(s.project, 'src', 'pkg', '_fast.so'), 'ELF');
    const env = { kind: 'conda', name: 'env', prefix: path.join(s.dir, 'env'), python: path.join(s.dir, 'env', 'bin', 'python'), found: true };
    const both = chatsFor(s, s.own, vars, { projectEnv: () => env });
    const warning = both.codeWarningFor(s.own);
    assert.match(warning, /may use the code from your project folder/);
    assert.match(warning, /PYTHONPATH points into the project folder \(main\)/);
  } finally {
    s.done();
  }
});

test('a task whose project variables name the project folder: Claude\'s instructions say so', async () => {
  const s = await setup();
  try {
    const jobs = new Jobs(new Repo(s.project), s.data);
    const job = { branch: 'feature/x', base: 'main', kind: 'task', prompt: 'Do it', worktree: s.own, env: null };
    const vars = [v('PYTHONPATH', path.join(s.project, 'src'))];
    const paths = jobs.pathsOf(job, vars);
    assert.equal(paths.length, 1);
    const prompt = systemPrompt(job, { vars, paths });
    assert.match(prompt, /Careful, for your commands here: `PYTHONPATH` points into the project folder \(main\)/);
    assert.match(prompt, /`PYTHONPATH=src`/);
    assert.doesNotMatch(systemPrompt(job, { vars: [v('PYTHONPATH', 'src')], paths: jobs.pathsOf(job, [v('PYTHONPATH', 'src')]) }), /points into the project folder/);
  } finally {
    s.done();
  }
});

/** A stand-in for `claude` that logs what it was given and replies with `reply-<n>.txt` from `dir`. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

function until(chats, branch, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      chats.off('chat', listen);
      fn(value);
    };
    const listen = (b) => {
      if (b === branch && check(chats.viewOf(branch))) done(resolve, chats.viewOf(branch));
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 1500)}`)), ms);
    chats.on('chat', listen);
    listen(branch);
  });
}

test('a chat\'s command card on a branch warns about a script named by its absolute path, and the chat\'s Claude is told about the variables', async () => {
  const s = await setup();
  try {
    const fake = fakeClaude(s.dir);
    fs.writeFileSync(path.join(s.dir, 'reply-1.txt'), `Running it.\n\n\`\`\`run\npython ${path.join(s.project, 'train.py')}\n\`\`\``);
    const chats = chatsFor(s, s.own, [v('PYTHONPATH', path.join(s.project, 'src'))], { bin: fake });
    await chats.send('train it', 'feature/x', { defaultBranch: 'main' });
    const view = await until(chats, 'feature/x', (x) => x.status === 'idle' && x.messages.some((m) => m.role === 'run' && !m.checking));
    const card = view.messages.filter((m) => m.role === 'run').at(-1);
    assert.match(card.codeWarning, /PYTHONPATH points into the project folder \(main\) at [^;]*; the command points into the project folder \(main\) at .*train\.py\. None of these is in this branch's copy, so this run may use main's code/);
    const log = fs.readFileSync(path.join(s.dir, 'runs.log'), 'utf8');
    assert.match(log, /Careful, for the commands run from this chat: `PYTHONPATH` points into the project folder \(main\)/);
  } finally {
    s.done();
  }
});
