// Run with: npm test — which Claude account (its settings folder) each project uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_ACCOUNT,
  accountEnv,
  accountFolder,
  accountSlug,
  addAccount,
  accountsRouter,
  confirmAccount,
  defaultAccount,
  listAccounts,
  projectAccount,
  removeAccount,
  renameAccount,
  setProjectAccount,
  signInCommand,
  signInStatus,
} from './accounts.js';
import { spawnClaude, setAccountLookup, setLimitsStore } from './claude.js';
import { AccountLimits, rateLimits } from './limits.js';

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('"Default" is always there and uses no settings folder of its own', () => {
  const stateDir = tmp('bs-acc-');
  assert.deepEqual(listAccounts(stateDir), [DEFAULT_ACCOUNT]);
  assert.deepEqual(accountEnv(DEFAULT_ACCOUNT), {});
  assert.equal(projectAccount('/some/project', { stateDir }).id, 'default');
  assert.throws(() => removeAccount('default', { stateDir }), /always there/);
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('a new account gets its own settings folder in the home folder, named after it', () => {
  const stateDir = tmp('bs-acc-');
  const home = '/home/someone';
  const team = addAccount('  Team plan ', { stateDir, home });
  assert.deepEqual(team, { id: 'team-plan', name: 'Team plan', dir: path.join(home, '.claude-team-plan'), pending: true });
  confirmAccount(team.id, { stateDir });
  assert.equal(accountFolder('personal', home), path.join(home, '.claude-personal'));
  assert.deepEqual(accountEnv(team), { CLAUDE_CONFIG_DIR: path.join(home, '.claude-team-plan') });
  assert.equal(signInCommand(team, home), 'CLAUDE_CONFIG_DIR=~/.claude-team-plan claude auth login');
  assert.deepEqual(listAccounts(stateDir).map((a) => a.name), ['Default', 'Team plan']);
  // Names are unique; an id already taken gets a number.
  assert.throws(() => addAccount('team PLAN', { stateDir, home }), /already an account/);
  assert.equal(addAccount('Team-plan!', { stateDir, home }).id, 'team-plan-2');
  assert.throws(() => addAccount('   ', { stateDir, home }), /Give the account a name/);
  assert.throws(() => addAccount('default', { stateDir, home }), /already an account/);
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("a new account can't be used until its sign-in has worked, and can be dropped", () => {
  const stateDir = tmp('bs-acc-');
  const home = '/home/someone';
  const team = addAccount('Team', { stateDir, home });
  assert.deepEqual(listAccounts(stateDir).map((a) => a.id), ['default']);
  assert.deepEqual(listAccounts(stateDir, { withPending: true }).map((a) => a.id), ['default', 'team']);
  assert.throws(() => setProjectAccount('/work/app', team.id, { stateDir }), /isn't signed in yet/);
  assert.equal(projectAccount('/work/app', { stateDir }).id, 'default');
  // Given up: gone, and the name is free again.
  removeAccount(team.id, { stateDir });
  assert.deepEqual(listAccounts(stateDir, { withPending: true }).map((a) => a.id), ['default']);
  const again = addAccount('Team', { stateDir, home });
  assert.equal(again.id, 'team');
  // Signed in: usable.
  assert.equal(confirmAccount(again.id, { stateDir }).pending, undefined);
  setProjectAccount('/work/app', again.id, { stateDir });
  assert.equal(projectAccount('/work/app', { stateDir }).id, 'team');
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('checking the sign-in finishes adding an account once it is signed in', async () => {
  const stateDir = tmp('bs-acc-');
  const signedIn = new Set();
  const router = accountsRouter({ stateDir, status: async (a) => ({ signedIn: a.id === 'default' || signedIn.has(a.id), plan: null }) });
  const express = (await import('express')).default;
  const app = express().use('/api/accounts', router);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/accounts`;
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  try {
    const { account } = await post('/add', { name: 'Personal' });
    assert.equal(account.pending, true);
    let list = await fetch(`${base}?status=1`).then((r) => r.json());
    assert.equal(list.accounts.find((a) => a.id === 'personal').pending, true);
    assert.equal(list.accounts.find((a) => a.id === 'personal').signedIn, false);
    assert.equal((await post('/project', { path: '/mine', account: 'personal' })).error.includes("isn't signed in"), true);
    signedIn.add('personal');
    list = await fetch(`${base}?status=1`).then((r) => r.json());
    assert.equal(list.accounts.find((a) => a.id === 'personal').pending, undefined);
    assert.deepEqual(listAccounts(stateDir).map((a) => a.id), ['default', 'personal']);
    // And it can be removed.
    list = await post('/remove', { id: 'personal' });
    assert.deepEqual(list.accounts.map((a) => a.id), ['default']);
  } finally {
    server.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('the default account can be given its own name, shown everywhere, and still not removed', () => {
  const stateDir = tmp('bs-acc-');
  const home = '/home/someone';
  const personal = confirmAccount(addAccount('Personal', { stateDir, home }).id, { stateDir });
  setProjectAccount('/work/app', personal.id, { stateDir });
  const renamed = renameAccount('default', '  Kielo   work ', { stateDir });
  assert.deepEqual(renamed, { id: 'default', name: 'Kielo work', dir: null });
  assert.equal(defaultAccount(stateDir).name, 'Kielo work');
  assert.deepEqual(listAccounts(stateDir).map((a) => [a.id, a.name]), [['default', 'Kielo work'], ['personal', 'Personal']]);
  assert.equal(projectAccount('/other', { stateDir }).name, 'Kielo work');
  assert.deepEqual(accountEnv(projectAccount('/other', { stateDir })), {});
  assert.throws(() => removeAccount('default', { stateDir }), /"Kielo work" is your normal Claude login/);
  // Other accounts and projects' choices are kept.
  assert.equal(projectAccount('/work/app', { stateDir }).id, 'personal');
  // Names stay unique, whichever account is renamed; "Default" is free once it is renamed.
  assert.throws(() => renameAccount('default', 'PERSONAL', { stateDir }), /already an account called "PERSONAL"/);
  assert.throws(() => addAccount('kielo WORK', { stateDir, home }), /already an account/);
  assert.throws(() => renameAccount('personal', 'kielo work', { stateDir }), /already an account/);
  assert.equal(addAccount('Default', { stateDir, home }).id, 'default-2');
  assert.throws(() => renameAccount('default', 'default', { stateDir }), /already an account/);
  removeAccount('default-2', { stateDir });
  // Renaming to the same name in another case is fine; long names are cut short.
  assert.equal(renameAccount('default', 'KIELO WORK', { stateDir }).name, 'KIELO WORK');
  assert.equal(renameAccount('default', 'x'.repeat(60), { stateDir }).name.length, 40);
  // An empty name goes back to "Default".
  assert.deepEqual(renameAccount('default', '   ', { stateDir }), DEFAULT_ACCOUNT);
  assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, 'accounts.json'), 'utf8')).defaultName, undefined);
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('other accounts can be renamed; their settings folder stays the same', () => {
  const stateDir = tmp('bs-acc-');
  const home = '/home/someone';
  const team = confirmAccount(addAccount('Team', { stateDir, home }).id, { stateDir });
  const renamed = renameAccount(team.id, 'Work plan', { stateDir });
  assert.deepEqual(renamed, { id: 'team', name: 'Work plan', dir: path.join(home, '.claude-team') });
  assert.throws(() => renameAccount(team.id, '  ', { stateDir }), /Give the account a name/);
  assert.throws(() => renameAccount('nobody', 'X', { stateDir }), /no such account/);
  assert.throws(() => renameAccount(team.id, 'default', { stateDir }), /already an account/);
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('renaming through the routes tells the server which account changed', async () => {
  const stateDir = tmp('bs-acc-');
  const renamed = [];
  const router = accountsRouter({ stateDir, onRename: (id) => renamed.push(id), status: async () => ({ signedIn: true, plan: null }) });
  const express = (await import('express')).default;
  const server = express().use('/api/accounts', router).listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/accounts`;
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  try {
    const res = await post('/rename', { id: 'default', name: 'Kielo' });
    assert.equal(res.account.name, 'Kielo');
    assert.equal(res.account.command, 'claude auth login');
    assert.equal(res.accounts[0].name, 'Kielo');
    assert.deepEqual(renamed, ['default']);
    await post('/add', { name: 'Personal' });
    assert.match((await post('/rename', { id: 'personal', name: 'kielo' })).error, /already an account/);
  } finally {
    server.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('account names become short ids', () => {
  assert.equal(accountSlug('Personal'), 'personal');
  assert.equal(accountSlug('Työ / Äiti'), 'tyo-aiti');
  assert.equal(accountSlug('★★'), '');
});

test('each project remembers its own account; a removed account sends its projects back to "Default"', () => {
  const stateDir = tmp('bs-acc-');
  const home = '/home/someone';
  const team = confirmAccount(addAccount('Team', { stateDir, home }).id, { stateDir });
  const personal = confirmAccount(addAccount('Personal', { stateDir, home }).id, { stateDir });
  setProjectAccount('/work/app', team.id, { stateDir });
  setProjectAccount('/mine/game/', personal.id, { stateDir });
  assert.equal(projectAccount('/work/app', { stateDir }).id, 'team');
  assert.equal(projectAccount('/mine/game', { stateDir }).id, 'personal');
  assert.equal(projectAccount('/other', { stateDir }).id, 'default');
  assert.throws(() => setProjectAccount('/work/app', 'nobody', { stateDir }), /no such account/);
  // Back to "Default".
  setProjectAccount('/mine/game', 'default', { stateDir });
  assert.equal(projectAccount('/mine/game', { stateDir }).id, 'default');
  setProjectAccount('/mine/game', personal.id, { stateDir });
  assert.deepEqual(removeAccount('personal', { stateDir }), [path.resolve('/mine/game')]);
  assert.equal(projectAccount('/mine/game', { stateDir }).id, 'default');
  assert.equal(projectAccount('/work/app', { stateDir }).id, 'team');
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("a folder that doesn't exist yet isn't signed in", async () => {
  const status = await signInStatus({ id: 'x', name: 'X', dir: path.join(os.tmpdir(), 'bs-no-such-claude-folder') });
  assert.deepEqual(status, { signedIn: false, plan: null, expiresAt: null });
});

test("sign-in status reads Claude Code's answer for the account's folder", async () => {
  const dir = tmp('bs-acc-bin-');
  const bin = path.join(dir, 'fake-claude');
  // Signed in only when asked with this folder.
  fs.writeFileSync(bin, `#!/bin/sh\nif [ "$CLAUDE_CONFIG_DIR" = "${dir}" ]; then echo '{"loggedIn":true,"subscriptionType":"team","orgName":"Acme"}'; else echo '{"loggedIn":false}'; fi\n`, { mode: 0o755 });
  assert.deepEqual(await signInStatus({ id: 't', name: 'T', dir }, { bin }), { signedIn: true, plan: 'Team plan, Acme', expiresAt: null });
  assert.deepEqual(await signInStatus({ id: 'o', name: 'O', dir: os.tmpdir() }, { bin }), { signedIn: false, plan: null, expiresAt: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("every Claude run uses its project's account folder, and its limits go to that account", async () => {
  const stateDir = tmp('bs-acc-');
  const dir = tmp('bs-acc-bin-');
  const team = confirmAccount(addAccount('Team', { stateDir, home: dir }).id, { stateDir });
  setProjectAccount('/work/app', team.id, { stateDir });
  const bin = path.join(dir, 'fake-claude');
  // Prints the settings folder it was given, and a usage-limit report.
  const event = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.5, resetsAt: 4e9 } };
  fs.writeFileSync(bin, `#!/bin/sh\ncat >/dev/null\necho "dir=\${CLAUDE_CONFIG_DIR:-none}"\necho '${JSON.stringify(event)}'\n`, { mode: 0o755 });
  const store = new AccountLimits();
  setLimitsStore(store);
  setAccountLookup((project) => projectAccount(project, { stateDir }));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  const run = async (opts) => {
    const child = spawnClaude(['-p'], { cwd: dir, input: 'hi', bin, ...opts });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    await new Promise((resolve) => child.on('close', resolve));
    return out.split('\n')[0];
  };
  try {
    assert.equal(await run({ project: '/work/app' }), `dir=${team.dir}`);
    assert.equal(store.get('team').windows.five_hour.used, 0.5);
    assert.equal(store.get('default'), null);
    // Another project, and runs not tied to a project, use the normal login.
    assert.equal(await run({ project: '/other' }), 'dir=none');
    assert.equal(await run({}), 'dir=none');
    assert.equal(store.get('default').windows.five_hour.used, 0.5);
    // A change is picked up by the next run.
    setProjectAccount('/work/app', 'default', { stateDir });
    assert.equal(await run({ project: '/work/app' }), 'dir=none');
  } finally {
    if (saved !== undefined) process.env.CLAUDE_CONFIG_DIR = saved;
    setLimitsStore(rateLimits);
    setAccountLookup((project) => projectAccount(project));
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('each account keeps its limits in its own file', () => {
  const dir = tmp('bs-acc-limits-');
  const event = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.3, resetsAt: 4e9 } };
  const a = new AccountLimits();
  a.useDir(dir);
  const changes = [];
  a.on('change', (id) => changes.push(id));
  a.record(event, 'team', 5);
  assert.deepEqual(changes, ['team']);
  assert.ok(fs.existsSync(path.join(dir, 'limits-team.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'limits.json')));
  const b = new AccountLimits();
  b.useDir(dir);
  assert.equal(b.get('team').windows.seven_day.used, 0.3);
  assert.equal(b.get('default'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
