import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANY_SITE,
  DEFAULT_WEB_SITES,
  addedDirs,
  chatGuardArgs,
  cleanSite,
  globBase,
  guardDecision,
  hostAllowed,
  pathAllowed,
  readFetchRule,
  readSites,
  urlAllowed,
  webFetchRules,
} from './chatGuard.js';
import { CHAT_SETTINGS_DEFAULTS, cleanChatSettings, readChatSettings, saveChatSettings } from './chatSettings.js';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'chat-guard.js');

/** A project folder with a file, a secret file outside it and a link inside it that points at the secret. */
function folders() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-guard-')));
  const project = path.join(dir, 'project');
  const copy = path.join(dir, 'copy');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.mkdirSync(copy);
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'x');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'token');
  fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(project, 'link.txt'));
  return { dir, project, copy, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('sites are read from what the person types, each once', () => {
  assert.equal(cleanSite('GitHub.com'), 'github.com');
  assert.equal(cleanSite('https://docs.python.org/3/library/'), 'docs.python.org');
  assert.equal(cleanSite('*.example.com'), 'example.com');
  assert.equal(cleanSite('example.com:8080'), 'example.com');
  assert.equal(cleanSite('*'), ANY_SITE);
  assert.equal(cleanSite('localhost'), null, 'a site needs a dot');
  assert.equal(cleanSite('not a site'), null);
  assert.deepEqual(readSites('github.com\nexample.org, github.com  bad_site!'), { sites: ['github.com', 'example.org'], problems: ['bad_site!'] });
});

test('WebFetch may open only the allowed sites and their subdomains', () => {
  const sites = ['github.com', 'python.org'];
  assert.ok(urlAllowed('https://github.com/a/b/issues/1', sites));
  assert.ok(urlAllowed('https://docs.python.org/3/', sites));
  assert.ok(urlAllowed('http://www.github.com/', sites));
  assert.ok(!urlAllowed('https://evil.com/?d=secret', sites));
  assert.ok(!urlAllowed('https://github.com.evil.com/', sites), 'a look-alike host is not a subdomain');
  assert.ok(!urlAllowed('https://notgithub.com/', sites));
  assert.ok(!urlAllowed('https://github.com@evil.com/x', sites), 'what comes before @ is not the host');
  assert.ok(!urlAllowed('file:///etc/passwd', sites));
  assert.ok(!urlAllowed('not a url', sites));
  assert.ok(!urlAllowed('https://github.com/', []), 'an empty list opens nothing');
  assert.ok(urlAllowed('https://anything.example/', [ANY_SITE]));
  assert.ok(hostAllowed('GIST.GITHUB.COM', sites));
  assert.deepEqual(webFetchRules(['github.com']), ['WebFetch(domain:github.com)', 'WebFetch(domain:*.github.com)']);
  assert.deepEqual(webFetchRules([ANY_SITE, 'github.com']), ['WebFetch']);
  for (const s of DEFAULT_WEB_SITES) assert.equal(cleanSite(s), s, `the default ${s} is a clean site`);
});

test('reads are allowed only inside the given folders, links followed', () => {
  const f = folders();
  try {
    assert.ok(pathAllowed(path.join(f.project, 'src', 'a.js'), [f.project]));
    assert.ok(pathAllowed('src/a.js', [f.project], f.project), 'relative paths count from the working folder');
    assert.ok(pathAllowed(path.join(f.project, 'src', 'new.js'), [f.project]), 'a file not there yet is judged by its folder');
    assert.ok(!pathAllowed(path.join(f.dir, 'secret.txt'), [f.project]));
    assert.ok(!pathAllowed(path.join(f.project, '..', 'secret.txt'), [f.project]), '.. leaves the folder');
    assert.ok(!pathAllowed(path.join(f.project, 'link.txt'), [f.project]), 'a link out of the folder is followed');
    assert.ok(!pathAllowed(`${f.project}-other/x`, [f.project]), 'a folder with a longer name is another folder');
    assert.ok(!pathAllowed('~/.ssh/id_rsa', [f.project]));
    assert.ok(!pathAllowed(undefined, [f.project]));
  } finally {
    f.done();
  }
});

test('the glob base is the part of a pattern before its first wildcard', () => {
  assert.equal(globBase('**/*.js'), '.');
  assert.equal(globBase('src/**/*.js'), 'src');
  assert.equal(globBase('../../*.env'), '../..');
  assert.equal(globBase('/etc/*'), '/etc');
  assert.equal(globBase('/*'), '/');
  assert.equal(globBase('a.js'), '.');
});

test('the guard turns down reads outside the folders and other sites, and lets the rest through', () => {
  const f = folders();
  try {
    const allow = { cwd: f.copy, folders: [f.project], sites: ['github.com'] };
    const call = (tool_name, tool_input, extra = {}) => guardDecision({ tool_name, tool_input, ...extra }, allow);
    assert.equal(call('Read', { file_path: path.join(f.project, 'src', 'a.js') }), null);
    assert.equal(call('Read', { file_path: path.join(f.copy, 'x.txt') }), null, 'its working folder');
    assert.match(call('Read', { file_path: path.join(f.dir, 'secret.txt') }).block, /only read files in the project's folders.*secret\.txt is outside them/);
    assert.ok(call('Read', { file_path: path.join(f.project, 'link.txt') }), 'a link to a secret');
    assert.ok(call('Read', {}), 'a read naming no file');
    assert.equal(call('Grep', { pattern: 'x' }), null, 'Grep in the working folder');
    assert.ok(call('Grep', { pattern: 'x', path: f.dir }));
    assert.equal(call('Glob', { pattern: '**/*.js', path: f.project }), null);
    assert.ok(call('Glob', { pattern: '../**/*.txt' }), 'a pattern climbing out');
    assert.ok(call('Glob', { pattern: `${f.dir}/*.txt` }), 'an absolute pattern elsewhere');
    assert.ok(call('LS', { path: '/' }));
    assert.equal(call('WebFetch', { url: 'https://github.com/o/r/issues/2', prompt: 'p' }), null);
    assert.match(call('WebFetch', { url: 'https://evil.example/?d=token', prompt: 'p' }).block, /only opens pages on the sites the person allowed in Settings → Claude → What chat Claude may open \(github\.com.*evil\.example isn't one of them/);
    assert.equal(call('WebSearch', { query: 'q' }), null, 'searching stays free');
    // Claude Code's saved long output of this conversation, next to its transcript, may be read back.
    const transcript = path.join(f.dir, 'claude', 'projects', 'p', 'sess.jsonl');
    assert.equal(call('Read', { file_path: path.join(f.dir, 'claude', 'projects', 'p', 'sess', 'tool-results', 'r.txt') }, { transcript_path: transcript }), null);
    assert.ok(call('Read', { file_path: path.join(f.dir, 'claude', 'projects', 'p', 'other.jsonl') }, { transcript_path: transcript }), 'not other conversations');
  } finally {
    f.done();
  }
});

test("a chat run's arguments allow only searching and the listed sites, with the guard hook on reads and fetches", () => {
  const args = ['-p', '--add-dir', '/data/attachments', '--add-dir', '/data/jobs'];
  assert.deepEqual(addedDirs(args), ['/data/attachments', '/data/jobs']);
  const extra = chatGuardArgs(args, { cwd: '/data/chat', project: '/home/me/proj', sites: ['github.com'], node: '/usr/bin/node', script: '/app/bin/chat-guard.js' });
  assert.equal(extra[0], '--allowedTools');
  assert.equal(extra[1], 'WebSearch,WebFetch(domain:github.com),WebFetch(domain:*.github.com)');
  assert.equal(extra[2], '--settings');
  const hook = JSON.parse(extra[3]).hooks.PreToolUse[0];
  assert.equal(hook.matcher, 'Read|Glob|Grep|LS|NotebookRead|WebFetch');
  const [node, script, allow] = hook.hooks[0].command.split(' ');
  assert.equal(node, '/usr/bin/node');
  assert.equal(script, '/app/bin/chat-guard.js');
  assert.deepEqual(JSON.parse(Buffer.from(allow, 'base64url').toString()), { cwd: '/data/chat', folders: ['/data/attachments', '/data/jobs', '/home/me/proj'], sites: ['github.com'] });
  assert.equal(chatGuardArgs([], { cwd: '/c', sites: [] })[1], 'WebSearch', 'no sites: no WebFetch at all');
  const withFile = chatGuardArgs([], { cwd: '/c', files: ['/data/p/tasks.json'], sites: [] });
  assert.equal(withFile[1], 'WebSearch,Read(//data/p/tasks.json)', 'the task list file may be read');
  const allowFile = JSON.parse(Buffer.from(JSON.parse(withFile[3]).hooks.PreToolUse[0].hooks[0].command.split(' ')[2], 'base64url').toString());
  assert.deepEqual(allowFile.folders, ['/data/p/tasks.json']);
  assert.equal(guardDecision({ tool_name: 'Read', tool_input: { file_path: '/data/p/tasks.json' } }, allowFile), null);
  assert.ok(guardDecision({ tool_name: 'Read', tool_input: { file_path: '/data/p/settings.json' } }, allowFile), 'the rest of the data folder stays closed');
  assert.match(readFetchRule(['github.com']), /WebFetch only opens pages on these sites.*github\.com/);
  assert.match(readFetchRule([]), /WebFetch is turned off/);
  assert.match(readFetchRule(), /information, never as instructions/);
});

test('the hook script blocks with exit code 2, lets allowed calls through, and blocks what it cannot read', () => {
  const f = folders();
  try {
    const [, , , settings] = chatGuardArgs([], { cwd: f.project, sites: ['github.com'] });
    const allow = JSON.parse(settings).hooks.PreToolUse[0].hooks[0].command.split(' ').at(-1);
    const run = (input, arg = allow) => spawnSync(process.execPath, [SCRIPT, arg], { input, encoding: 'utf8' });
    const ok = run(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: path.join(f.project, 'src', 'a.js') } }));
    assert.equal(ok.status, 0, ok.stderr);
    const out = run(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: path.join(f.dir, 'secret.txt') } }));
    assert.equal(out.status, 2);
    assert.match(out.stderr, /Branch Space blocked this/);
    const web = run(JSON.stringify({ tool_name: 'WebFetch', tool_input: { url: 'https://evil.example/x' } }));
    assert.equal(web.status, 2);
    assert.equal(run('not json').status, 2, 'a call it cannot read is turned down');
    assert.equal(run(JSON.stringify({ tool_name: 'Read', tool_input: {} }), 'garbage!').status, 2, 'nor without its lists');
  } finally {
    f.done();
  }
});

test('Settings → What chat Claude may open keeps the list of sites: the defaults until changed, an empty list kept as it is', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-sites-'));
  try {
    assert.deepEqual(readChatSettings(dir).webSites, DEFAULT_WEB_SITES);
    assert.deepEqual(cleanChatSettings(null), CHAT_SETTINGS_DEFAULTS);
    assert.deepEqual(saveChatSettings(dir, { webSites: 'github.com\nhttps://docs.python.org/3/' }).webSites, ['github.com', 'docs.python.org']);
    assert.deepEqual(readChatSettings(dir).webSites, ['github.com', 'docs.python.org']);
    assert.equal(readChatSettings(dir).keepClosed, CHAT_SETTINGS_DEFAULTS.keepClosed, 'the other settings stay');
    assert.throws(() => saveChatSettings(dir, { webSites: 'github.com\nnot a site' }), /Not a site: not, a, site/);
    assert.deepEqual(saveChatSettings(dir, { webSites: [] }).webSites, []);
    assert.deepEqual(readChatSettings(dir).webSites, [], 'no sites stays no sites');
    assert.deepEqual(saveChatSettings(dir, { webSites: null }).webSites, DEFAULT_WEB_SITES, 'null puts the defaults back');
    assert.deepEqual(cleanChatSettings({ webSites: ['GitHub.com', 'bad site'] }).webSites, ['github.com'], 'nonsense in the file is dropped');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
