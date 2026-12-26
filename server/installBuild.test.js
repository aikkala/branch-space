// Run with: npm test
// scripts/install.sh and scripts/self-host.sh install without package.json's scripts and build the page exactly once,
// themselves, so a page that doesn't build stops them (and an update goes back) whether or not ignore-scripts is set.
// npm and npx are stood in for, so nothing is installed or built.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A copy of the two scripts, and stand-ins for npm and npx that note each call (npx fails when `failBuild`). */
function setup({ failBuild = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-install-build-'));
  const app = path.join(dir, 'app');
  fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
  for (const f of ['install.sh', 'self-host.sh']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(app, 'scripts', f));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(path.join(bin, 'npm'), `#!/usr/bin/env bash
if [ "$1" = prefix ]; then echo "${path.join(dir, 'prefix')}"; exit 0; fi
echo "npm $*" >> "${log}"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'npx'), `#!/usr/bin/env bash
echo "npx $*" >> "${log}"
exit ${failBuild ? 1 : 0}
`, { mode: 0o755 });
  // BRANCH_SPACE_STARTED_ON_RELEASE: skip install.sh's move to the newest release (see startOnRelease.test.js).
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, BRANCH_SPACE_STARTED_ON_RELEASE: '1', HOME: dir };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  return { dir, app, env, calls, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const builds = (calls) => calls.filter((c) => /^npx vite build\b/.test(c));
const installs = (calls) => calls.filter((c) => /^npm (install|link)\b/.test(c));

/** Runs only self-host.sh's build() on `folder` (never the server). */
function selfHostBuild(s, folder) {
  const script = `source <(sed -n '/^build() {/,/^}/p' "$1"); build "$2"`;
  return spawnSync('bash', ['-c', script, 'bash', path.join(s.app, 'scripts', 'self-host.sh'), folder], { env: s.env, encoding: 'utf8' });
}

test('install.sh installs without scripts and builds the page once, before linking the command', () => {
  const s = setup();
  try {
    const run = spawnSync('bash', [path.join(s.app, 'scripts', 'install.sh')], { env: s.env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const calls = s.calls();
    assert.equal(builds(calls).length, 1, calls.join('\n'));
    // npm install and npm link would each run "prepare" (another build) without --ignore-scripts.
    assert.deepEqual(installs(calls).map((c) => c.split(' ')[1]), ['install', 'link']);
    for (const c of installs(calls)) assert.match(c, /--ignore-scripts/, c);
    assert.deepEqual(calls.map((c) => c.split(' ').slice(0, 2).join(' ')), ['npm install', 'npx vite', 'npm link']);
  } finally {
    s.cleanup();
  }
});

test('install.sh stops when the page does not build', () => {
  const s = setup({ failBuild: true });
  try {
    const run = spawnSync('bash', [path.join(s.app, 'scripts', 'install.sh')], { env: s.env, encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    assert.ok(!s.calls().some((c) => c.startsWith('npm link')), 'the command is not linked');
    assert.doesNotMatch(run.stdout, /Done/);
  } finally {
    s.cleanup();
  }
});

test("self-host.sh's build() installs without scripts and builds the page once", () => {
  const s = setup();
  try {
    const run = selfHostBuild(s, s.app);
    assert.equal(run.status, 0, run.stderr);
    const calls = s.calls();
    assert.equal(builds(calls).length, 1, calls.join('\n'));
    assert.equal(installs(calls).length, 1);
    assert.match(installs(calls)[0], /^npm install .*--ignore-scripts/);
  } finally {
    s.cleanup();
  }
});

test("self-host.sh's build() fails when the page does not build", () => {
  const s = setup({ failBuild: true });
  try {
    assert.notEqual(selfHostBuild(s, s.app).status, 0);
  } finally {
    s.cleanup();
  }
});
