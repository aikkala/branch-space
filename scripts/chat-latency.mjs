#!/usr/bin/env node
// Measures chat replies end to end with the real `claude` CLI: a throwaway clone of a project, the app's own chat code
// (server/chat.js), a list of messages sent one after another, and for each reply the numbers Chats keeps with it
// (see replyStats in server/chatStats.js) plus the size of the turn message and whether the system prompt changed.
// It uses your Claude usage (the chat model chosen in Settings → Claude models), so keep the chats short.
//
//   node scripts/chat-latency.mjs --out <folder> [--repo <project folder>] [--tasks <tasks.json>] [--chat short|long|both]
//
// Writes <out>/chat-latency-<chat>.json and prints a table. Nothing in the project or the app's own data changes: the
// clone, the chat's data and its folders are made in a temporary folder and removed afterwards.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { git } from '../server/git.js';
import { Repo } from '../server/repo.js';
import { Chats } from '../server/chat.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const out = opt('out');
if (!out) {
  console.error('Usage: node scripts/chat-latency.mjs --out <folder> [--repo <folder>] [--tasks <tasks.json>] [--chat short|long|both]');
  process.exit(2);
}
const repoFrom = path.resolve(opt('repo', path.join(here, '..')));
const tasksFrom = opt('tasks');
const which = opt('chat', 'both');

const CHATS = {
  short: [
    'In two sentences: what is server/chatStats.js for?',
    'Is there a risk in how contextSize picks the last API call? Answer in two sentences.',
    'Thanks. Sum up our talk in one sentence.',
  ],
  long: [
    'In two sentences: what does server/chat.js do?',
    'How does a chat reply get started: which function spawns Claude? Two sentences.',
    'What does prepareFolder do, in two sentences?',
    'Where does the task list Claude is told about come from? Two sentences.',
    'What is folderNewsFor for? Two sentences.',
    'Which file has the run block rules for commands? One sentence.',
    'What does chatGuardArgs restrict? Two sentences.',
    'Sum up our talk in two sentences.',
  ],
};

const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 10);

async function measure(name, messages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-latency-'));
  try {
    const repoDir = path.join(dir, 'repo');
    await git(['clone', '-q', '--no-hardlinks', repoFrom, repoDir]);
    // (Its branches as local ones, as in a real project, for the list of other branches Claude is told.)
    const { stdout } = await git(['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin'], { cwd: repoDir });
    for (const b of stdout.split('\n').filter((b) => b && b !== 'HEAD').slice(0, 40)) await git(['branch', '-q', '-f', b, `origin/${b}`], { cwd: repoDir, allowFail: true });
    await git(['checkout', '-q', '-B', 'main'], { cwd: repoDir, allowFail: true });
    const dataDir = path.join(dir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    let tasks = [];
    if (tasksFrom) {
      const raw = JSON.parse(fs.readFileSync(tasksFrom, 'utf8'));
      tasks = Array.isArray(raw) ? raw : raw.tasks ?? [];
      fs.writeFileSync(path.join(dataDir, 'tasks.json'), JSON.stringify({ tasks }, null, 2));
    }
    const sent = [];
    class Measured extends Chats {
      run(branch, runArgs, cwd, input, o) {
        const sys = runArgs[runArgs.indexOf('--append-system-prompt') + 1] ?? '';
        sent.push({ systemPrompt: sha(sys), systemChars: sys.length, inputChars: input.length, resumed: !!o.resumed });
        return super.run(branch, runArgs, cwd, input, o);
      }
    }
    const nope = async () => {
      throw new Error('not in this measurement');
    };
    const chats = new Measured(new Repo(repoDir), dataDir, {
      bin: process.env.CLAUDE_BIN || 'claude',
      folderFor: (b) => path.join(dataDir, 'worktrees', b.replace(/[^\w.-]+/g, '_')),
      listTasks: () => tasks,
      editTask: nope,
      removeTask: nope,
      addTask: nope,
      resources: async () => ({ memory: { total: os.totalmem(), available: os.freemem() }, cpu: { cores: os.cpus().length } }),
    });
    const rows = [];
    for (const [i, text] of messages.entries()) {
      await chats.send(text, 'main', { defaultBranch: 'main' });
      let view;
      do [, view] = await once(chats, 'chat');
      while (view.status === 'thinking');
      if (view.error) throw new Error(`Turn ${i + 1} failed: ${view.error}`);
      const reply = view.messages.filter((m) => m.role === 'claude').at(-1);
      rows.push({ turn: i + 1, ...sent.at(-1), ...reply?.stats, context: view.context ?? null });
      const s = reply?.stats ?? {};
      console.log(`${name} ${i + 1}: spawn ${s.spawnMs}ms, first event ${s.firstEventMs}ms, first text ${s.firstTextMs}ms, total ${s.totalMs}ms; in ${s.inputTokens} read ${s.cacheReadTokens} write ${s.cacheWriteTokens} out ${s.outputTokens}; context ${s.contextTokens}/${s.contextLimit}; turn message ${sent.at(-1).inputChars} chars; system prompt ${sent.at(-1).systemPrompt}; prep ${JSON.stringify(s.prepMs)}`);
    }
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, `chat-latency-${name}.json`), JSON.stringify(rows, null, 2));
    return rows;
  } finally {
    await git(['worktree', 'prune'], { cwd: path.join(dir, 'repo'), allowFail: true }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

for (const name of which === 'both' ? ['short', 'long'] : [which]) await measure(name, CHATS[name]);
process.exit(0);
