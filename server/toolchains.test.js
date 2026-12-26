// Run with: npm test — non-Python projects (npm/pnpm/yarn/bun, Cargo, Go, CMake): found from their files, and Claude's
// tasks, the chat and files made for the person are told the commands, never to install globally, and the
// "New packages this branch needs" line (so the branch panel's list and the merge warning work for them too).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectTools, toolLabel } from './toolchains.js';
import { chatEnvNote, envHow, envPrompt, envState } from './projectEnv.js';
import { runHowTo } from './chatRuns.js';
import { chatStandingSections, chatSystemPrompt, turnPrompt } from './chat.js';
import { systemPrompt } from './jobs.js';
import { newPackages } from '../web/src/newPackages.js';
import { toolsWords } from '../web/src/environment.js';

function project(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-tools-'));
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}

function withProject(files, fn) {
  const dir = project(files);
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const pkg = (more = {}) => JSON.stringify({ name: 'app', scripts: { test: 'node --test', build: 'vite build', lint: 'eslint .' }, ...more });

test('Node projects: the package manager comes from the lock file, else packageManager, else npm', () => {
  withProject({ 'package.json': pkg(), 'package-lock.json': '{}' }, (dir) => {
    const [t] = projectTools(dir);
    assert.equal(t.id, 'node');
    assert.equal(t.manager, 'npm');
    assert.equal(t.why, 'package-lock.json');
    assert.deepEqual(t.scripts, ['test', 'build', 'lint']);
    assert.equal(toolLabel(t), 'Node (npm)');
  });
  withProject({ 'package.json': pkg(), 'pnpm-lock.yaml': '' }, (dir) => assert.equal(projectTools(dir)[0].manager, 'pnpm'));
  withProject({ 'package.json': pkg(), 'yarn.lock': '' }, (dir) => assert.equal(projectTools(dir)[0].manager, 'yarn'));
  withProject({ 'package.json': pkg(), 'bun.lock': '' }, (dir) => assert.equal(projectTools(dir)[0].manager, 'bun'));
  withProject({ 'package.json': pkg({ packageManager: 'pnpm@9.1.0' }) }, (dir) => {
    const [t] = projectTools(dir);
    assert.equal(t.manager, 'pnpm');
    assert.equal(t.why, 'package.json');
  });
  withProject({ 'package.json': '{ not json' }, (dir) => assert.equal(projectTools(dir)[0].manager, 'npm'));
});

test('Cargo, Go and CMake are found from Cargo.toml, go.mod and CMakeLists.txt', () => {
  withProject({ 'Cargo.toml': '[package]\nname = "x"\n', 'go.mod': 'module x\n', 'CMakeLists.txt': 'project(x)\n', 'vcpkg.json': '{}' }, (dir) => {
    const tools = projectTools(dir);
    assert.deepEqual(tools.map((t) => t.id), ['cargo', 'go', 'cmake']);
    assert.deepEqual(tools.map(toolLabel), ['Rust (Cargo)', 'Go', 'C/C++ (CMake, vcpkg)']);
  });
  withProject({ 'README.md': 'hi', 'main.py': '' }, (dir) => assert.deepEqual(projectTools(dir), []));
  assert.deepEqual(projectTools(null), []);
  assert.deepEqual(projectTools('/no/such/folder/here'), []);
});

test('one folder down: a frontend beside Python code is found, a workspace member of a kind already at the top is not', () => {
  withProject({ 'pyproject.toml': '', 'web/package.json': pkg(), 'web/package-lock.json': '{}', 'node_modules/x/package.json': '{}', '.hidden/go.mod': '' }, (dir) => {
    const tools = projectTools(dir);
    assert.deepEqual(tools.map((t) => [t.id, t.dir]), [['node', 'web']]);
    assert.equal(toolLabel(tools[0]), 'Node (npm) in web/');
  });
  withProject({ 'Cargo.toml': '[workspace]\n', 'crates/a/Cargo.toml': '', 'core/Cargo.toml': '' }, (dir) => {
    assert.deepEqual(projectTools(dir).map((t) => [t.id, t.dir]), [['cargo', '']]);
  });
});

test('a task in a Node project is told the commands, how to add a package, never to install globally, and the New packages line', () => {
  const text = withProject({ 'package.json': pkg(), 'pnpm-lock.yaml': '' }, (dir) => envPrompt(null, { work: dir, tools: projectTools(dir) }).join('\n'));
  assert.match(text, /How this project's code runs \(found from its files\):/);
  assert.match(text, /Node \(pnpm\) project \(found from its `pnpm-lock\.yaml`\)/);
  assert.match(text, /`pnpm run test`/);
  assert.match(text, /`pnpm add <package>`/);
  assert.match(text, /goes into package\.json and pnpm-lock\.yaml/);
  assert.match(text, /Never install anything globally or system-wide \(no `pnpm add -g`/);
  assert.match(text, /New packages this branch needs: <name and version, …>/);
  assert.match(text, /update their own copy after merging \(for example with `pnpm install`\)/);
  assert.doesNotMatch(text, /pip install|Python environment/);
});

test('Cargo, Go and CMake tasks get their own commands and package steps', () => {
  const text = withProject({ 'Cargo.toml': '', 'go.mod': '', 'CMakeLists.txt': '', 'CMakePresets.json': '{}' }, (dir) => envPrompt(null, { tools: projectTools(dir) }).join('\n'));
  assert.match(text, /`cargo test`/);
  assert.match(text, /`cargo add <crate>`, so it goes into Cargo\.toml and Cargo\.lock/);
  assert.match(text, /`go test \.\/\.\.\.`/);
  assert.match(text, /`go get <module>@<version>` and then `go mod tidy`/);
  assert.match(text, /`cmake -S \. -B build && cmake --build build`/);
  assert.match(text, /`cmake --preset <name>`/);
  assert.match(text, /`ctest --test-dir build`/);
  assert.match(text, /`FetchContent`/);
  assert.match(text, /Keep the build folder out of your commits/);
  for (const g of ['cargo install', 'go install', 'sudo apt install', 'make install']) assert.ok(text.includes(`\`${g}\``), g);
  assert.match(text, /New packages this branch needs/);
});

test('a project in a folder one down gets its commands with cd', () => {
  const text = withProject({ 'native/Cargo.toml': '' }, (dir) => envPrompt(null, { tools: projectTools(dir) }).join('\n'));
  assert.match(text, /Rust \(Cargo\) project in `native\/` \(found from its `native\/Cargo\.toml`\)/);
  assert.match(text, /`cd native && cargo test`/);
  assert.match(text, /`cd native && cargo add <crate>`/);
});

test('Python and Node together: both are told, each with its own never-rule, and one New packages line naming both updates', () => {
  const tools = [{ id: 'node', dir: 'web', manager: 'npm', why: 'package-lock.json', lock: 'package-lock.json', scripts: ['build'] }];
  const text = envPrompt({ kind: 'uv' }, { work: '/w', tools }).join('\n');
  assert.match(text, /its Python environment and its other tools/);
  assert.match(text, /`uv run <command>`/);
  assert.match(text, /`cd web && npm run build`/);
  assert.match(text, /Never install anything into an environment the person uses themselves/);
  assert.match(text, /Never install anything globally or system-wide \(no `npm install -g`/);
  assert.equal(text.match(/New packages this branch needs/g).length, 1);
  assert.match(text, /`uv sync`, `cd web && npm install`/);
});

test('nothing is said with neither a Python environment nor another toolchain', () => {
  assert.deepEqual(envPrompt(null, { tools: [] }), []);
  assert.equal(envHow(null, []), '');
  assert.equal(chatEnvNote(null, []), '');
  assert.equal(chatEnvNote(null), '');
});

test('the chat and files made for the person hear the commands too, and the chat never to ask for a global install', () => {
  const tools = [{ id: 'node', dir: '', manager: 'yarn', why: 'yarn.lock', lock: 'yarn.lock', scripts: ['test'] }, { id: 'go', dir: '', why: 'go.mod' }];
  const how = envHow(null, tools);
  assert.match(how, /Node \(yarn\): run its scripts with `yarn run <script>`, for example `yarn run test`/);
  assert.match(how, /Go: build, test and run it with `go build \.\/\.\.\.`/);
  const note = chatEnvNote(null, tools);
  assert.match(note, /Branch Space installs the Node packages from the lock file before a command runs/);
  assert.match(note, /Never ask to install packages globally or system-wide \(no `yarn global add`, `yarn link`, `go install`/);
  assert.match(note, /offer a task, which adds it to the branch's dependency list/);
  const both = chatEnvNote({ kind: 'uv' }, tools);
  assert.match(both, /uv run python script\.py.*It also builds and runs with these tools/);
  assert.match(both, /into an environment the person uses themselves or globally \(no `pip install`, `conda install`, `yarn global add`/);

  assert.match(runHowTo({ tools }), /yarn run test/);
  const told = chatStandingSections({ branch: 'main', tools }).map((s) => s.text).join('');
  assert.match(told, /yarn run test/);
  assert.doesNotMatch(chatSystemPrompt({ branch: 'main', defaultBranch: 'main', tools }), /yarn run/);
  assert.match(turnPrompt({ text: 'hi', branch: 'x', continuesBuild: true, standing: told }), /yarn run test/);
  assert.doesNotMatch(runHowTo(), /yarn run/);
});

test('a task\'s instructions in a Node project carry it, found from the task\'s own folder', () => {
  withProject({ 'package.json': pkg(), 'package-lock.json': '{}' }, (dir) => {
    const text = systemPrompt({ id: 'j', kind: 'task', branch: 'feature/x', base: 'main', worktree: dir, prompt: 'Do it', env: null });
    assert.match(text, /Node \(npm\) project/);
    assert.match(text, /`npm install <package>`/);
    assert.match(text, /New packages this branch needs/);
  });
});

test('Claude\'s line in the summary then shows in the branch panel and the merge warning, as for Python', () => {
  assert.equal(newPackages('Done.\n\nNew packages this branch needs: serde 1.0, tokio 1.38\n'), 'serde 1.0, tokio 1.38');
});

test('the "How the code runs" window lists the toolchains found', () => {
  withProject({ 'package.json': pkg(), 'yarn.lock': '', 'Cargo.toml': '' }, (dir) => {
    const state = envState({ dataDir: path.join(dir, '.data'), projectPath: dir });
    assert.deepEqual(state.tools.map((t) => t.label), ['Node (yarn)', 'Rust (Cargo)']);
    assert.equal(state.python, false);
    assert.equal(toolsWords(state), 'Node (yarn), Rust (Cargo)');
  });
  assert.equal(toolsWords({}), '');
});
