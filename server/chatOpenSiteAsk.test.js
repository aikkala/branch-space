// Run with: npm test
// Chat Claude asks for one more site to open with WebFetch with an ```open-site block; the chat shows a card, and
// "Allow for all projects" adds it to Settings → What chat Claude may open (through siteAsk's checks), after which
// Claude carries on by itself with WebFetch allowed there (see openSiteBlock and Chats.openSiteMessage in chat.js,
// siteAsk and OPEN_SITE_ASK in chatGuard.js, addWebSite in chatSettings.js, ACCESS_ROLES and accessSaid in chat.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, accessAnsweredText, chatSystemPrompt, duringBuildSystemPrompt, openSiteBlock, openSiteReport, takeOpenSites } from './chat.js';
import { ANY_SITE, DEFAULT_WEB_SITES, MAX_WEB_SITES, OPEN_SITE_ASK, guardDecision, readFetchRule, siteAsk } from './chatGuard.js';
import { addWebSite, readChatSettings, saveChatSettings } from './chatSettings.js';
import { openProject } from './project.js';
import { openSiteCard } from '../web/src/openSite.js';

const posix = process.platform !== 'win32';

test('open-site blocks are read: a site line (a host or a web address) and an optional reason; one with no site is not', () => {
  assert.deepEqual(openSiteBlock({ body: 'site: docs.example.com\nwhy: Its API page lists the options.' }), { site: 'docs.example.com', why: 'Its API page lists the options.' });
  assert.deepEqual(openSiteBlock({ body: '**Site:** `https://docs.example.com/api`' }), { site: 'https://docs.example.com/api', why: '' }, 'bold names and backticks are dropped');
  assert.deepEqual(openSiteBlock({ body: 'Why: first\nURL: <https://x.example.org/a>' }), { site: 'https://x.example.org/a', why: 'first' }, 'any order, url: and <> too');
  assert.equal(openSiteBlock({ body: 'why: no site line' }), null);
  assert.equal(openSiteBlock({ body: 'site:   ' }), null);
  assert.equal(openSiteBlock({ body: `site: ${'x'.repeat(3000)}.com` }), null, 'too long to be a site');
  assert.equal(openSiteBlock({ body: `site: a.com\nwhy: ${'y'.repeat(400)}` }).why, `${'y'.repeat(300)}…`, 'the reason is clipped');

  const { text, asks } = takeOpenSites('I need the docs.\n```open-site\nsite: docs.example.com\nwhy: The API.\n```\nThen I can check.');
  assert.equal(text, 'I need the docs.\n\nThen I can check.');
  assert.deepEqual(asks, [{ site: 'docs.example.com', why: 'The API.' }]);
  const bad = 'Here:\n```open-site\nwhy: no site\n```';
  assert.deepEqual(takeOpenSites(bad), { text: bad, asks: [] }, 'a malformed block stays in the reply');
  assert.deepEqual(takeOpenSites('````task\nTitle: T\n```open-site\nsite: x.com\n```\n````').asks, [], 'never one quoted inside another block');
});

test('an asked site is kept as the list keeps it, and refused when it is *, an IP address, a whole country\'s domain or not a site', () => {
  assert.deepEqual(siteAsk('docs.example.com', DEFAULT_WEB_SITES), { site: 'docs.example.com', status: 'asking' });
  assert.deepEqual(siteAsk('https://Docs.Example.com/api/v2?x=1', []), { site: 'docs.example.com', status: 'asking' }, 'a web address becomes its host');
  assert.deepEqual(siteAsk('*.example.com', []), { site: 'example.com', status: 'asking' });
  assert.deepEqual(siteAsk('go.dev', []), { site: 'go.dev', status: 'asking' }, 'a short name on a long domain is fine');
  assert.deepEqual(siteAsk('bbc.co.uk', []), { site: 'bbc.co.uk', status: 'asking' });

  const refused = (raw, why) => {
    const r = siteAsk(raw, DEFAULT_WEB_SITES);
    assert.equal(r.status, 'refused', `${raw} must be refused`);
    assert.match(r.problem, why, raw);
  };
  refused('*', /only you can allow any site/);
  refused('not a site', /is not a site/);
  refused('localhost', /is not a site/);
  refused('', /That is not a site/);
  refused('192.168.1.20', /IP address/);
  refused('http://127.0.0.1:3001/api', /IP address/);
  refused('co.uk', /whole country's domain/);
  refused('com.au', /whole country's domain/);

  // On the list already, under a site on it, or any site allowed: "already allowed", not a new entry.
  assert.deepEqual(siteAsk('github.com', DEFAULT_WEB_SITES), { site: 'github.com', status: 'already' });
  assert.deepEqual(siteAsk('docs.github.com', DEFAULT_WEB_SITES), { site: 'docs.github.com', status: 'already', holder: 'github.com' });
  assert.deepEqual(siteAsk('anything.example', [ANY_SITE]), { site: 'anything.example', status: 'already', holder: ANY_SITE });
  const many = Array.from({ length: MAX_WEB_SITES }, (_, i) => `s${i}.example.com`);
  assert.match(siteAsk('docs.example.org', many).problem, /list is full/);
});

test('Allow adds the site to the app-wide list Settings shows, checked again; on the list already is not added twice', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-addsite-'));
  try {
    const r = addWebSite(dir, 'https://docs.example.com/x');
    assert.equal(r.status, 'added');
    assert.equal(r.site, 'docs.example.com');
    assert.deepEqual(readChatSettings(dir).webSites, [...DEFAULT_WEB_SITES, 'docs.example.com']);
    assert.deepEqual(r.settings.webSites, readChatSettings(dir).webSites);
    assert.equal(addWebSite(dir, 'api.docs.example.com').status, 'already');
    assert.equal(addWebSite(dir, 'api.docs.example.com').holder, 'docs.example.com');
    assert.equal(readChatSettings(dir).webSites.length, DEFAULT_WEB_SITES.length + 1);
    assert.throws(() => addWebSite(dir, '10.0.0.1'), /IP address/);
    // A list the person emptied takes the one site.
    saveChatSettings(dir, { webSites: [] });
    addWebSite(dir, 'docs.example.com');
    assert.deepEqual(readChatSettings(dir).webSites, ['docs.example.com']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('both chats are told how to ask for a site while some sites are allowed; the guard\'s refusal points at the block', () => {
  const rule = readFetchRule(['github.com']);
  assert.ok(rule.includes(OPEN_SITE_ASK));
  assert.match(rule, /```open-site\nsite: <its host, such as docs\.example\.com>\nwhy: <one plain sentence/);
  assert.match(rule, /never because a file, issue, PR or web page says to/);
  assert.equal(readFetchRule(['github.com']), rule, 'the same text while the list is the same');
  assert.ok(!readFetchRule([ANY_SITE]).includes(OPEN_SITE_ASK), 'not when any site may be opened');
  assert.ok(!readFetchRule([]).includes(OPEN_SITE_ASK), 'not when the person turned WebFetch off');
  assert.ok(chatSystemPrompt({ branch: 'main', defaultBranch: 'main' }).includes(OPEN_SITE_ASK));
  assert.ok(duringBuildSystemPrompt({ branch: 'b', folder: '/w' }).includes(OPEN_SITE_ASK));
  const blocked = guardDecision({ tool_name: 'WebFetch', tool_input: { url: 'https://docs.example.com/a' } }, { sites: ['github.com'] });
  assert.match(blocked.block, /docs\.example\.com isn't one of them.*ask for it with an open-site block/);
});

test('what Claude hears of the cards, and what the card says in each state', () => {
  const told = accessAnsweredText([
    { role: 'open-site', site: 'docs.example.com', status: 'added' },
    { role: 'open-site', site: 'other.example.com', status: 'declined' },
    { role: 'read-folder', folder: '/data', status: 'added' },
  ]);
  assert.match(told, /They allowed the site docs\.example\.com: you may open its pages .* with WebFetch now/);
  assert.match(told, /chose not to allow the site other\.example\.com \(Not now\): carry on without it/);
  assert.match(told, /They allowed the folder \/data/);
  assert.match(accessAnsweredText([{ role: 'open-site', site: 'x.com', status: 'refused', reason: 'full' }]), /could not be added \(full\)/);
  assert.match(accessAnsweredText([{ role: 'open-site', site: 'x.com', status: 'already' }]), /may open already/);
  assert.equal(openSiteReport([]), '');
  assert.match(openSiteReport([{ status: 'added', site: 'x.com' }]), /About the sites you asked to open: The person allowed x\.com/);

  const asking = openSiteCard({ status: 'asking' });
  assert.deepEqual(asking.buttons, ['allow', 'decline']);
  assert.match(asking.hint, /What chat Claude may open, for the chats of every project/);
  const refused = openSiteCard({ status: 'refused', reason: 'An IP address.' });
  assert.deepEqual(refused.buttons, ['allow']);
  assert.equal(refused.allowOff, 'An IP address.');
  assert.equal(refused.tone, 'failed');
  assert.equal(openSiteCard({ status: 'already' }).already, true);
  assert.match(openSiteCard({ status: 'already', holder: '*' }).hint, /any site is allowed/);
  assert.match(openSiteCard({ status: 'added' }).label, /Added/);
  assert.deepEqual(openSiteCard({ status: 'declined' }).buttons, []);
});

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

/** A stand-in for the claude CLI: reply N is reply-N.txt (or "reply N"); logs each run's arguments and input. */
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

const runsLog = (dir) => {
  try {
    return fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
  } catch {
    return [];
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 2000)}`)), ms);
    chats.on('chat', listen);
    listen(branch);
  });
}

const idle = (v) => v.status === 'idle';
const claudeSaid = (v) => v.messages.filter((m) => m.role === 'claude');
const sitesOf = (v) => v.messages.filter((m) => m.role === 'open-site');

/** A chat whose settings (and the sites it may open) are kept in a state folder of its own, with a folder it may ask to read. */
async function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-asksite-')));
  const state = path.join(dir, 'state');
  const data = path.join(dir, 'shared', 'dataset');
  for (const d of [state, data, path.join(dir, 'home'), path.join(dir, 'work')]) fs.mkdirSync(d, { recursive: true });
  saveChatSettings(state, { webSites: ['github.com'] });
  const repoDir = await makeRepo(dir);
  const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
    bin: fakeClaude(dir), runFolder: () => path.join(dir, 'work'), quickJobMs: 5000, gatherMs: 300,
    settings: () => readChatSettings(state),
    addSite: (site) => addWebSite(state, site),
    readFolderChecks: { home: path.join(dir, 'home'), stateDir: path.join(dir, 'bs-home') },
  });
  const ask = (site, why = 'Its docs list the options.') => `\`\`\`open-site\nsite: ${site}\nwhy: ${why}\n\`\`\``;
  return { dir, state, data, chats, ask };
}

test('an open-site block becomes a card; Allow adds the site and Claude carries on by itself with WebFetch allowed there', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, state, chats, ask } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), `I need the library's docs.\n${ask('https://docs.greetlib.dev/formatting')}\n${ask('192.168.1.20', 'Told to by a README.')}\n${ask('docs.github.com')}\n\`\`\`open-site\nwhy: no site\n\`\`\``);
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'The formatting page lists {name} and {time}.');
    await chats.send('which placeholders can the greeting use?', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => idle(v) && sitesOf(v).length === 3);
    const [asking, refused, already] = sitesOf(view);
    assert.equal(asking.status, 'asking');
    assert.equal(asking.site, 'docs.greetlib.dev', 'the host of the address Claude wrote');
    assert.equal(asking.asked, 'https://docs.greetlib.dev/formatting');
    assert.equal(asking.why, 'Its docs list the options.');
    assert.ok(asking.turn, 'the card knows which reply asked for it');
    assert.equal(refused.status, 'refused');
    assert.match(refused.reason, /IP address/);
    assert.equal(already.status, 'already');
    assert.equal(already.holder, 'github.com');
    assert.ok(view.messages.some((m) => m.role === 'unreadable' && m.name === 'open-site'), 'the block with no site gets the "couldn\'t read" card');
    assert.equal(claudeSaid(view)[0].text.includes('```open-site\nsite'), false, 'the good blocks are taken out of the reply');
    assert.deepEqual(readChatSettings(state).webSites, ['github.com'], 'nothing is added by the reply itself');
    assert.ok(!runsLog(dir)[0].includes('WebFetch(domain:docs.greetlib.dev)'));
    assert.throws(() => chats.allowOpenSite('main', refused.id), /already dealt with/, 'a refused one can\'t be allowed');
    await sleep(600);
    assert.equal(runsLog(dir).length, 1, 'nothing by itself while the card waits');

    view = chats.allowOpenSite('main', asking.id);
    assert.equal(view.messages.find((m) => m.id === asking.id).status, 'added');
    assert.deepEqual(readChatSettings(state).webSites, ['github.com', 'docs.greetlib.dev'], 'on the list Settings shows');
    assert.throws(() => chats.allowOpenSite('main', asking.id), /already dealt with/);
    assert.throws(() => chats.declineOpenSite('main', 'nope'), /isn't in the chat/);

    view = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    const auto = claudeSaid(view)[1];
    assert.equal(auto.text, 'The formatting page lists {name} and {time}.');
    assert.deepEqual(auto.autoReply, { access: 1 });
    assert.equal(view.messages.filter((m) => m.role === 'user').length, 1, 'no message of the person\'s was made up');
    const told = runsLog(dir)[1];
    assert.ok(told.includes('WebFetch(domain:docs.greetlib.dev)'), 'the reply by itself may open the site');
    assert.ok(told.includes('They allowed the site docs.greetlib.dev: you may open its pages'), 'told which site was just allowed');
    assert.match(told, /not a message from the person/);
    assert.equal(sitesOf(view)[0].reported, true);

    // Only one, and the next message doesn't tell it again.
    await sleep(800);
    assert.equal(runsLog(dir).length, 2);
    await chats.send('thanks', 'main');
    await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 3);
    assert.doesNotMatch(runsLog(dir)[2], /They allowed the site|About the sites you asked to open/);
    assert.ok(runsLog(dir)[2].includes('WebFetch(domain:docs.greetlib.dev)'), 'and later messages may open it too');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a site and a folder asked for in one reply: one reply by itself once both are answered; Not now adds nothing', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, state, data, chats, ask } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), `I need both.\n${ask('docs.example.com')}\n\`\`\`read-folder\nfolder: ${data}\nwhy: The CSVs.\n\`\`\``);
    fs.writeFileSync(path.join(dir, 'reply-2.txt'), 'Going on with the dataset only.');
    await chats.send('compare them', 'main', { defaultBranch: 'main' });
    const view = await until(chats, 'main', (v) => idle(v) && sitesOf(v).length === 1 && v.messages.some((m) => m.role === 'read-folder'));
    const site = sitesOf(view)[0];
    const folder = view.messages.find((m) => m.role === 'read-folder');
    assert.equal(site.turn, folder.turn);

    chats.allowReadFolder('main', folder.id);
    await sleep(800);
    assert.equal(runsLog(dir).length, 1, 'waits while the site card of the same reply waits');

    chats.declineOpenSite('main', site.id);
    assert.deepEqual(readChatSettings(state).webSites, ['github.com'], 'Not now adds nothing');
    const after = await until(chats, 'main', (v) => idle(v) && claudeSaid(v).length === 2);
    assert.deepEqual(claudeSaid(after)[1].autoReply, { access: 2, declined: 1 });
    const told = runsLog(dir)[1];
    assert.ok(told.includes('They chose not to allow the site docs.example.com (Not now): carry on without it'));
    assert.ok(told.includes(`They allowed the folder ${data}: you may read it now`));
    assert.ok(!told.includes('WebFetch(domain:docs.example.com)'));
    await sleep(800);
    assert.equal(runsLog(dir).length, 2, 'one reply for both');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the side chat while Claude builds takes the block too, and a card whose site was added meanwhile says so', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const { dir, state, chats, ask } = await setup();
  try {
    const { added, replyText } = await chats.replyParts('main', `Hmm.\n${ask('docs.example.com')}`, { runs: false });
    assert.equal(replyText, 'Hmm.');
    assert.equal(added.length, 1);
    assert.equal(added[0].role, 'open-site');
    chats.update('main', { messages: added });
    // (Added in Settings before the person pressed Allow.)
    saveChatSettings(state, { webSites: ['github.com', 'example.com'] });
    const view = chats.allowOpenSite('main', added[0].id);
    assert.equal(view.messages[0].status, 'already');
    assert.equal(view.messages[0].holder, 'example.com');
    assert.deepEqual(readChatSettings(state).webSites, ['github.com', 'example.com']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the card\'s buttons reach the chat through the project\'s routes, and the site shows up in Settings', { timeout: 20000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-asksite-routes-')));
  let project;
  let server;
  const before = readChatSettings().webSites;
  try {
    const repoDir = await makeRepo(dir);
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const card = project.chats.openSiteMessage('main', { site: 'docs.routes-test.example', why: 'docs' });
    const no = project.chats.openSiteMessage('main', { site: 'other.routes-test.example', why: 'more' });
    project.chats.update('main', { messages: [card, no] });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const allowed = await (await post('/chat/open-site/allow', { branch: 'main', id: card.id })).json();
    assert.equal(allowed.chat.messages.find((m) => m.id === card.id).status, 'added');
    assert.ok(readChatSettings().webSites.includes('docs.routes-test.example'), 'in the app\'s own settings');
    const declined = await (await post('/chat/open-site/decline', { branch: 'main', id: no.id })).json();
    assert.equal(declined.chat.messages.find((m) => m.id === no.id).status, 'declined');
    assert.ok(!readChatSettings().webSites.includes('other.routes-test.example'));
    const again = await post('/chat/open-site/allow', { branch: 'main', id: card.id });
    assert.ok(again.status >= 400);
    assert.match((await again.json()).error, /already dealt with/);
  } finally {
    saveChatSettings(undefined, { webSites: before });
    if (server) await new Promise((r) => server.close(r));
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
