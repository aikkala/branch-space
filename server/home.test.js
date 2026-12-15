// Branch Space's own folder and `--home` (a separate test copy): run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  guardTestHome,
  applyHomeOption,
  defaultHome,
  homeFrom,
  homeOption,
  isTestCopy,
  realFolder,
  runningHome,
  sameFolder,
  sameHome,
} from './home.js';
import { accountsHome, addAccount } from './accounts.js';

const tmpDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-home-')));

test('the folder in use: BRANCH_SPACE_HOME when set, else ~/.branch-space', () => {
  const me = '/home/someone';
  assert.equal(defaultHome(me), '/home/someone/.branch-space');
  assert.equal(homeFrom({}, me), '/home/someone/.branch-space');
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: '' }, me), '/home/someone/.branch-space');
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: '   ' }, me), '/home/someone/.branch-space');
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: '/srv/bs-test' }, me), '/srv/bs-test');
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: '~/bs-test' }, me), '/home/someone/bs-test');
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: '~' }, me), '/home/someone');
  // A relative folder is taken from where the command runs.
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: 'bs-test' }, me), path.resolve('bs-test'));
});

test('reads --home <folder> and --home=<folder> from the command', () => {
  assert.deepEqual(homeOption([]), { folder: null });
  assert.deepEqual(homeOption(['.', '--no-open']), { folder: null });
  assert.deepEqual(homeOption(['--home', '/tmp/x', '.']), { folder: '/tmp/x' });
  assert.deepEqual(homeOption(['.', '--home=/tmp/y']), { folder: '/tmp/y' });
  assert.match(homeOption(['--home']).error, /--home needs a folder/);
  assert.match(homeOption(['--home', '--no-open']).error, /--home needs a folder/);
  assert.match(homeOption(['--home=']).error, /--home needs a folder/);
});

test('--home goes into BRANCH_SPACE_HOME (made absolute), overriding one set already', () => {
  const me = '/home/someone';
  let env = {};
  assert.equal(applyHomeOption(['--home', '~/test-copy', '.'], env, me), null);
  assert.equal(env.BRANCH_SPACE_HOME, '/home/someone/test-copy');

  env = { BRANCH_SPACE_HOME: '/srv/old' };
  applyHomeOption(['--home=rel'], env, me);
  assert.equal(env.BRANCH_SPACE_HOME, path.resolve('rel'));

  // Without --home, BRANCH_SPACE_HOME stays as it was.
  env = { BRANCH_SPACE_HOME: '/srv/old' };
  applyHomeOption(['.'], env, me);
  assert.equal(env.BRANCH_SPACE_HOME, '/srv/old');

  // A --home without a folder is an error and changes nothing.
  env = {};
  assert.match(applyHomeOption(['--home'], env, me), /needs a folder/);
  assert.equal(env.BRANCH_SPACE_HOME, undefined);

  // `branch-space map …` isn't about Branch Space's own folder.
  env = {};
  assert.equal(applyHomeOption(['map', 'status', '--home', '/x'], env, me), null);
  assert.equal(env.BRANCH_SPACE_HOME, undefined);
});

test('the same folder, also when reached through a link (symlink), or written differently', () => {
  const tmp = tmpDir();
  try {
    const real = path.join(tmp, 'real-home');
    fs.mkdirSync(real);
    const link = path.join(tmp, 'link-home');
    fs.symlinkSync(real, link);
    assert.equal(realFolder(link), real);
    assert.ok(sameFolder(link, real));
    assert.ok(sameFolder(`${real}/`, path.join(tmp, 'x', '..', 'real-home')));
    assert.ok(!sameFolder(real, path.join(tmp, 'other')));
    // A folder that isn't there yet: the links in the part that is there are followed.
    assert.equal(realFolder(path.join(link, 'not-yet')), path.join(real, 'not-yet'));
    assert.ok(sameFolder(path.join(link, 'not-yet'), path.join(real, 'not-yet')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a running Branch Space is joined only when it uses the same folder; an older one (no folder said) uses ~/.branch-space', () => {
  const tmp = tmpDir();
  try {
    const me = path.join(tmp, 'me');
    const usual = defaultHome(me);
    const test1 = path.join(tmp, 'test-1');
    fs.mkdirSync(test1);
    const linkToTest = path.join(tmp, 'link-to-test');
    fs.symlinkSync(test1, linkToTest);

    // An older Branch Space doesn't say which folder it uses: it is the usual one.
    assert.equal(runningHome({ app: 'branch-space', mode: 'host' }, me), usual);
    assert.ok(sameHome({ app: 'branch-space', mode: 'host' }, usual, me));
    assert.ok(!sameHome({ app: 'branch-space', mode: 'host' }, test1, me));
    assert.ok(!sameHome({ app: 'branch-space' }, test1, me)); // even older: one project at a time

    // One that says.
    assert.ok(sameHome({ home: test1 }, test1, me));
    assert.ok(sameHome({ home: test1 }, linkToTest, me)); // through a link
    assert.ok(sameHome({ home: linkToTest }, test1, me));
    assert.ok(!sameHome({ home: usual }, test1, me));
    assert.ok(!sameHome({ home: test1 }, usual, me));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a test copy is any folder but ~/.branch-space (also when that is reached through a link)', () => {
  const tmp = tmpDir();
  try {
    const me = path.join(tmp, 'me');
    fs.mkdirSync(path.join(me, '.branch-space'), { recursive: true });
    fs.symlinkSync(path.join(me, '.branch-space'), path.join(tmp, 'usual-link'));
    assert.equal(isTestCopy(defaultHome(me), me), false);
    assert.equal(isTestCopy(path.join(tmp, 'usual-link'), me), false);
    assert.equal(isTestCopy(path.join(tmp, 'elsewhere'), me), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("new Claude accounts in a test copy get their settings folders inside the test folder, never the real ones'", () => {
  const tmp = tmpDir();
  try {
    const me = path.join(tmp, 'me');
    const usual = defaultHome(me);
    const testHome = path.join(tmp, 'test-home');
    fs.mkdirSync(usual, { recursive: true });
    fs.mkdirSync(testHome);

    assert.equal(accountsHome(usual, me), me);
    assert.equal(accountsHome(testHome, me), testHome);

    // The usual Branch Space: ~/.claude-<id>.
    const real = addAccount('Team', { stateDir: usual, home: accountsHome(usual, me) });
    assert.equal(real.dir, path.join(me, '.claude-team'));
    // A test copy: inside its own folder, even for an account with the same name.
    const inTest = addAccount('Team', { stateDir: testHome, home: accountsHome(testHome, me) });
    assert.equal(inTest.dir, path.join(testHome, '.claude-team'));
    assert.notEqual(inTest.dir, real.dir);

    // Without being told where (as the server does), a test copy's folder is inside it too.
    assert.equal(addAccount('Personal', { stateDir: testHome }).dir, path.join(testHome, '.claude-personal'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('guardTestHome: under the test runner a temporary home is chosen, and the real one is refused', () => {
  const real = '/h/.branch-space';
  let made = 0;
  const makeTemp = () => { made++; return '/tmp/made-home'; };
  const env = { NODE_TEST_CONTEXT: 'child-v8' };
  assert.equal(guardTestHome(env, '/h', makeTemp, '/x/a.test.js'), '/tmp/made-home');
  assert.equal(env.BRANCH_SPACE_HOME, undefined, 'the environment is left alone');
  assert.equal(guardTestHome({ NODE_TEST_CONTEXT: '1', BRANCH_SPACE_HOME: '/x/mine' }, '/h', makeTemp, '/x/a.test.js'), '/x/mine');
  assert.equal(made, 1, 'a home already chosen is kept');
  assert.throws(() => guardTestHome({ NODE_TEST_CONTEXT: 'child-v8', BRANCH_SPACE_HOME: real }, '/h', makeTemp, '/x/a.test.js'), /real Branch Space folder/);
  // A program a test starts (it inherits NODE_TEST_CONTEXT, but runs no test file) is not touched.
  assert.equal(guardTestHome({ NODE_TEST_CONTEXT: '1' }, '/h', makeTemp, '/app/bin/branch-space.js'), real);
  // Outside the test runner nothing changes.
  const plain = {};
  assert.equal(guardTestHome(plain, '/h', makeTemp), real);
  assert.equal(plain.BRANCH_SPACE_HOME, undefined);
});

test('under the test runner the app\'s own folder is never the real home', async () => {
  const { STATE_DIR } = await import('./projects.js');
  assert.notEqual(STATE_DIR, path.join(os.homedir(), '.branch-space'));
});
