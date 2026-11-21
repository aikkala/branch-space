// Run with: npm test — "Make a task from this" in the chat fills in a task from Claude's reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatTaskPrompt, chatTaskTitle, questionFor } from '../web/src/chatTask.js';

const chat = [
  { role: 'user', text: 'Could we add a dark mode?' },
  { role: 'claude', text: '## Plan\nAdd a **toggle** in the header.' },
  { role: 'user', text: 'And keyboard shortcuts?' },
  { role: 'claude', text: 'Yes: `?` shows them.' },
];

test('the task is made from the reply and the question it answered', () => {
  assert.equal(questionFor(chat, 3).text, 'And keyboard shortcuts?');
  const prompt = chatTaskPrompt(chat, 1);
  assert.match(prompt, /^Build what we discussed below\./);
  assert.match(prompt, /I asked:\nCould we add a dark mode\?/);
  assert.match(prompt, /You suggested:\n## Plan\nAdd a \*\*toggle\*\* in the header\./);
  assert.doesNotMatch(prompt, /keyboard/);
});

test('the task is titled by the question, else by the start of the reply', () => {
  assert.equal(chatTaskTitle(chat, 1), 'Could we add a dark mode?');
  assert.equal(chatTaskTitle(chat, 3), 'And keyboard shortcuts?');
  const noQuestion = [{ role: 'claude', text: '\n## Ideas for **later**\nMore text' }];
  assert.equal(chatTaskTitle(noQuestion, 0), 'Ideas for later');
  assert.doesNotMatch(chatTaskPrompt(noQuestion, 0), /I asked/);
  assert.equal(chatTaskTitle([{ role: 'claude', text: '' }], 0), 'Idea from the chat');
});

test('long titles are shortened', () => {
  const long = [{ role: 'user', text: 'x'.repeat(200) }, { role: 'claude', text: 'ok' }];
  const title = chatTaskTitle(long, 1);
  assert.equal(title.length, 80);
  assert.ok(title.endsWith('…'));
});
