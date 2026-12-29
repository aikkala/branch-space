// Run with: npm test — Claude's question in the branch's chat: talked over there, answered with the answer button.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

/**
 * A stand-in for the claude CLI, for both the work and the chat. Each run is logged to runs.log. In the chat
 * (read-only tools) it replies "Option B is the green one."; working, it leaves a file and, while the file `ask`
 * exists, stops to ask a question.
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
case "$*" in *"--allowedTools WebSearch"*)
  echo '{"type":"result","result":"Option B is the green one.","session_id":"chat-1"}'
  exit 0;;
esac
echo work >> "work.txt"
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Working"}]}}'
if [ -e "${dir}/ask" ]; then
  printf '%s\\n' '{"type":"result","result":"Made the page.\\n\\nQUESTION: Option A (blue) or option B?"}'
  exit 0
fi
echo '{"type":"result","result":"All done"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

test('the question is in the branch chat; chatting does not answer it, the answer button carries on with the talk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-question-chat-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir);
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app);
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    fs.writeFileSync(path.join(app, 'a.txt'), 'a');
    await git(['add', '.'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: app });

    project = await openProject(app, {
      dataDir: path.join(dir, 'data'),
      log: { log() {}, error() {} },
      syncSeconds: 0,
      prCheckSeconds: 0,
      linkCheckSeconds: 0,
    });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    const jobOf = (branch) => project.jobs.list()[branch];
    const chatOf = (branch) => project.chats.viewOf(branch);
    const until = async (check) => {
      for (let i = 0; i < 300 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
      assert.ok(check());
    };
    // (Not the requests for a chat's short title, which run in the background: see chatTopic.js.)
    const runs = () => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean).filter((r) => !r.includes('Write a short topic title'));

    fs.writeFileSync(path.join(dir, 'ask'), '');
    let r = await call('/branches', { from: 'main', name: 'feature/page', prompt: 'Make a page' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => jobOf('feature/page')?.status === 'question');

    // The question is a message from Claude in the branch's chat.
    await until(() => chatOf('feature/page').messages.length === 1);
    const [asked] = chatOf('feature/page').messages;
    assert.equal(asked.role, 'question');
    assert.equal(asked.text, 'Option A (blue) or option B?');

    // The chat can be used while Claude waits, and a chat message is not the answer.
    r = await call('/chat', { branch: 'feature/page', text: 'What do you mean by option B?' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => chatOf('feature/page').status === 'idle' && chatOf('feature/page').messages.length === 3);
    assert.equal(chatOf('feature/page').error, null);
    assert.equal(jobOf('feature/page').status, 'question', 'the work is still waiting for the answer');
    const chatRun = runs().at(-1);
    // (Then the branch job's own log, as a single file, see chatJobLogs.js.)
    assert.match(chatRun, /--allowedTools WebSearch,Read\(\/\/[^,]*tasks\.json\),Read\(\/\/[^,]*\.jsonl\),WebFetch\(domain:/);
    assert.match(chatRun, /--resume s1 --fork-session/, 'the chat continues (a copy of) the conversation that asked');
    assert.match(chatRun, /not my answer yet/);

    // The answer button carries on the work, with what was said in the chat.
    fs.rmSync(path.join(dir, 'ask'));
    r = await call('/branches/answer', { branch: 'feature/page', answer: 'B, the green one' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => jobOf('feature/page')?.status === 'done');
    const resumed = runs().at(-1);
    assert.match(resumed, /--resume s1/);
    assert.doesNotMatch(resumed, /--fork-session/, "the work goes on in its own conversation, not the chat's");
    assert.match(resumed, /Person: What do you mean by option B\?[\s\S]*Claude \(in the chat\): Option B is the green one\.[\s\S]*The person answered your question:\n\nB, the green one/);
    assert.match(jobOf('feature/page').questions[0].talk, /What do you mean by option B/);

    // The question stays readable in the chat, with its answer.
    const kept = chatOf('feature/page').messages[0];
    assert.equal(kept.role, 'question');
    assert.equal(kept.answer, 'B, the green one');
    assert.equal(kept.decided, false);
  } finally {
    server?.close();
    project?.close();
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
