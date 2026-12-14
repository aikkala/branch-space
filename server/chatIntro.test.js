// Run with: npm test — the chat intro line says long or heavy runs can go to the Console as jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TASKS_HINT } from '../web/src/chatIntro.js';

test('the chat intro mentions that long or heavy runs can go to the Console as jobs', () => {
  assert.match(TASKS_HINT, /long or heavy runs/);
  assert.match(TASKS_HINT, /job in the Console/);
});

test('the chat intro still mentions the project\'s scripts and the task list', () => {
  assert.match(TASKS_HINT, /project's scripts/);
  assert.match(TASKS_HINT, /task list/);
});
