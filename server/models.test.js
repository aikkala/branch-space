// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { MODEL_USES, cleanModelChoices, readModelChoices, saveModelChoices, modelArgs, modelsRouter } from './models.js';
import { spawnClaude, setModelChoices, setLimitsStore } from './claude.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-models-'));

test('nothing chosen: every kind of work uses the defaults', () => {
  const choices = readModelChoices(tmp());
  assert.deepEqual(Object.keys(choices), MODEL_USES.map((u) => u.id));
  for (const c of Object.values(choices)) assert.deepEqual(c, { model: '', effort: '' });
  assert.deepEqual(modelArgs('build', choices, undefined), []);
});

test('choices are saved, kept per kind of work, and unknown values are refused or dropped', () => {
  const dir = tmp();
  saveModelChoices(dir, { write: { model: 'haiku' } });
  saveModelChoices(dir, { write: { effort: 'low' }, build: { model: 'opus', effort: 'max' }, nonsense: { model: 'x' } });
  const choices = readModelChoices(dir);
  assert.deepEqual(choices.write, { model: 'haiku', effort: 'low' });
  assert.deepEqual(choices.build, { model: 'opus', effort: 'max' });
  assert.deepEqual(choices.chat, { model: '', effort: '' });
  assert.equal('nonsense' in choices, false);
  assert.throws(() => saveModelChoices(dir, { chat: { model: 'gpt' } }), /Unknown model/);
  assert.throws(() => saveModelChoices(dir, { chat: { effort: 'huge' } }), /Unknown reasoning level/);
  // A hand-edited file with odd values reads back as defaults for those.
  assert.deepEqual(cleanModelChoices({ chat: { model: 'gpt', effort: 3 } }).chat, { model: '', effort: '' });
});

test('the arguments Claude Code gets: chosen model and effort, else CLAUDE_MODEL for the model', () => {
  const choices = cleanModelChoices({ write: { model: 'haiku', effort: 'low' }, chat: { effort: 'high' } });
  assert.deepEqual(modelArgs('write', choices, 'opus'), ['--model', 'haiku', '--effort', 'low']);
  assert.deepEqual(modelArgs('chat', choices, 'opus'), ['--model', 'opus', '--effort', 'high']);
  assert.deepEqual(modelArgs('chat', choices, undefined), ['--effort', 'high']);
  assert.deepEqual(modelArgs(null, choices, undefined), []);
});

test('spawnClaude adds the model and effort chosen for its kind of work', async () => {
  setLimitsStore({ record() {} });
  setModelChoices(() => cleanModelChoices({ review: { model: 'sonnet', effort: 'medium' } }));
  const saved = process.env.CLAUDE_MODEL;
  delete process.env.CLAUDE_MODEL;
  try {
    const child = spawnClaude(['-p'], { cwd: os.tmpdir(), input: '', bin: 'echo', use: 'review' });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    await new Promise((r) => child.on('close', r));
    assert.equal(out.trim(), '-p --strict-mcp-config --model sonnet --effort medium');
  } finally {
    if (saved !== undefined) process.env.CLAUDE_MODEL = saved;
    setModelChoices(() => cleanModelChoices(null));
  }
});

test('the Settings routes list the choices and change them', async () => {
  const dir = tmp();
  const app = express();
  app.use('/api/models', modelsRouter(dir));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/models`;
  try {
    const got = await (await fetch(base)).json();
    assert.equal(got.uses.length, MODEL_USES.length);
    assert.ok(got.models.some((m) => m.id === 'haiku'));
    assert.ok(got.efforts.some((e) => e.id === 'xhigh'));
    const post = (body) => fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const changed = await (await post({ choices: { write: { model: 'sonnet' } } })).json();
    assert.equal(changed.choices.write.model, 'sonnet');
    assert.equal(readModelChoices(dir).write.model, 'sonnet');
    const bad = await post({ choices: { write: { model: 'nope' } } });
    assert.equal(bad.status, 400);
    // "Let Claude choose a model for each task" and "Models Claude may use".
    assert.deepEqual(got.planModels, { suggest: true, allowed: ['fable', 'opus', 'sonnet', 'haiku'] });
    const limited = await (await post({ planModels: { allowed: ['sonnet', 'haiku'] } })).json();
    assert.deepEqual(limited.planModels, { suggest: true, allowed: ['sonnet', 'haiku'] });
    assert.equal(limited.choices.write.model, 'sonnet', 'the other choices are untouched');
    assert.equal((await post({ planModels: { allowed: [] } })).status, 400, 'at least one must stay ticked');
    const off = await (await post({ planModels: { suggest: false } })).json();
    assert.deepEqual(off.planModels, { suggest: false, allowed: ['sonnet', 'haiku'] });
  } finally {
    server.close();
  }
});
