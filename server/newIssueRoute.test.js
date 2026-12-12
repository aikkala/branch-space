// "New issue" can post on another open project's GitHub page: the routes end to end, with two projects open and a
// stand-in for the GitHub command-line tool. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

async function makeRepo(dir, origin) {
  fs.mkdirSync(dir);
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  if (origin) await git(['remote', 'add', 'origin', origin], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
  await git(['add', '.'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: dir });
}

test('a new issue goes on the chosen open project\'s GitHub page, and its task on that project\'s list', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-new-issue-route-')));
  const saved = { ...process.env };
  const open = new Map();
  let server;
  try {
    await makeRepo(path.join(dir, 'here'), 'https://github.com/me/here.git');
    await makeRepo(path.join(dir, 'bike'), 'git@github.com:me/bike-fit.git');
    await makeRepo(path.join(dir, 'local'), null);
    // Stand-in for gh: logs what it was asked; "issue create" answers with an address in the repository it was given.
    const ghLog = path.join(dir, 'gh.log');
    const fakeGh = path.join(dir, 'fake-gh.sh');
    fs.writeFileSync(fakeGh, `#!/bin/sh
echo "$*" >> "${ghLog}"
if [ "$1 $2" = "issue create" ]; then echo "https://github.com/$4/issues/12"; exit 0; fi
if [ "$1" = "api" ]; then echo me; exit 0; fi
echo '[]'
`, { mode: 0o755 });
    Object.assign(process.env, { GH_BIN: fakeGh, CLAUDE_BIN: '/bin/false' });

    const opts = (key) => ({
      dataDir: path.join(dir, `data-${key}`), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0, downloadSeconds: 0,
      otherProjects: () => [...open.values()].filter((p) => p.dataDir !== path.join(dir, `data-${key}`)).map((p) => ({ id: p.id, name: p.name })),
      projectById: (id) => [...open.values()].find((p) => p.id === id) ?? null,
    });
    for (const key of ['here', 'bike', 'local']) open.set(key, await openProject(path.join(dir, key), opts(key)));
    const here = open.get('here');
    const bike = open.get('bike');

    const app = express();
    app.use(express.json());
    app.use('/api', here.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {});
      return { status: res.status, data: await res.json() };
    };

    // The choices: this project first, then the other open one on GitHub; the one not on GitHub is left out.
    const { data: { targets } } = await call('/github/issue-targets');
    assert.deepEqual(targets, [
      { id: here.id, name: here.name, github: 'me/here', current: true },
      { id: bike.id, name: bike.name, github: 'me/bike-fit', current: false },
    ]);

    // Sent to the other project, with a task: posted on its repository, the task on its list (not this one's).
    const { status, data } = await call('/github/issues', { title: 'Saddle too high', body: 'It is.', task: true, to: bike.id, base: 'main' });
    assert.equal(status, 200, data.error);
    assert.match(fs.readFileSync(ghLog, 'utf8'), /issue create --repo me\/bike-fit --title Saddle too high --body It is\./);
    assert.deepEqual(data.project, { id: bike.id, name: bike.name, github: 'me/bike-fit', current: false });
    assert.equal(data.issue.url, 'https://github.com/me/bike-fit/issues/12');
    assert.equal(data.overview, null, 'this project\'s list of what is open on GitHub is not touched');
    assert.equal(here.tasks.view().tasks.length, 0);
    const list = bike.tasks.view().tasks;
    assert.equal(list.length, 1);
    assert.equal(list[0].title, 'Issue #12: Saddle too high');
    assert.deepEqual(list[0].issue, { number: 12, url: 'https://github.com/me/bike-fit/issues/12', title: 'Saddle too high' });
    assert.equal(list[0].sentFrom, here.name);
    assert.equal(list[0].base, 'main');

    // Without a choice it still goes on this project's own page, as before.
    const mine = await call('/github/issues', { title: 'Here', body: '' });
    assert.equal(mine.status, 200, mine.data.error);
    assert.match(fs.readFileSync(ghLog, 'utf8'), /issue create --repo me\/here --title Here/);
    assert.equal(mine.data.project.current, true);
    assert.ok(mine.data.overview, 'this project\'s list comes back with the new issue');

    // A project that isn't open, or isn't on GitHub, is refused without posting anything.
    const before = fs.readFileSync(ghLog, 'utf8').split('\n').filter((l) => l.startsWith('issue create')).length;
    const gone = await call('/github/issues', { title: 'X', to: 'nope' });
    assert.equal(gone.status, 400);
    assert.match(gone.data.error, /isn't open any more/);
    const local = await call('/github/issues', { title: 'X', to: open.get('local').id });
    assert.match(local.data.error, /isn't on GitHub/);
    assert.equal(fs.readFileSync(ghLog, 'utf8').split('\n').filter((l) => l.startsWith('issue create')).length, before);
  } finally {
    server?.close();
    for (const p of open.values()) p.close();
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
