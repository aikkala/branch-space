import test from 'node:test';
import assert from 'node:assert/strict';
import { systemPrompt } from './jobs.js';
import { chatSystemPrompt, duringBuildSystemPrompt } from './chat.js';
import { PROJECT_FILE_RULES, PROJECT_FILE_CHAT_RULE } from './projectRules.js';

test('every kind of build job is told how CLAUDE.md and Branch Space split the say', () => {
  const base = { branch: 'feature/x', base: 'main', worktree: '/nowhere' };
  for (const job of [{ kind: 'task' }, { kind: 'resolve', mergeSource: 'main' }, { kind: 'catch-up', mergeSource: 'main' }]) {
    const prompt = systemPrompt({ ...base, ...job });
    for (const line of PROJECT_FILE_RULES) assert.ok(prompt.includes(line));
  }
  assert.match(PROJECT_FILE_RULES.join(' '), /Actually run the checks/);
  assert.match(PROJECT_FILE_RULES.join(' '), /these instructions win/);
});

test('both chat prompts carry the same rule', () => {
  assert.ok(chatSystemPrompt({ branch: 'main', defaultBranch: 'main' }).includes(PROJECT_FILE_CHAT_RULE));
  assert.ok(duringBuildSystemPrompt({ branch: 'x', folder: '/f' }).includes(PROJECT_FILE_CHAT_RULE));
});
