// Run with: npm test — Claude's questions in a branch's chat (web/src/chatQuestion.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { questionState, openQuestionIndex, questionPictureFiles } from '../web/src/chatQuestion.js';

test('a question in the chat can be answered only while Claude waits on it', () => {
  const m = { role: 'question', text: 'Blue or green?', askedAt: 5 };
  assert.deepEqual(questionState(m, { status: 'question', askedAt: 5 }), { open: true, answered: false, answer: null, decided: false });
  assert.equal(questionState(m, { status: 'question', askedAt: 9 }).open, false, 'Claude now waits on a newer question');
  assert.equal(questionState(m, { status: 'question', endedAt: 5 }).open, true, 'older records only have when it stopped');
  assert.equal(questionState(m, { status: 'running' }).open, false);
  // Answered: the answer kept with the message, or else the one the job kept.
  assert.deepEqual(questionState({ ...m, answeredAt: 7, answer: 'Green' }, { status: 'running' }), { open: false, answered: true, answer: 'Green', decided: false });
  assert.deepEqual(questionState(m, { status: 'done', questions: [{ askedAt: 5, answer: 'Decide for yourself…', decided: true }] }), { open: false, answered: true, answer: null, decided: true });
  assert.equal(questionState(m, { status: 'done' }).answered, false);
});

test('the open question is the last one in the chat, if Claude still waits on it', () => {
  const job = { status: 'question', askedAt: 2 };
  const messages = [
    { role: 'question', askedAt: 1, answeredAt: 3, answer: 'A' },
    { role: 'user', text: 'Hi' },
    { role: 'question', askedAt: 2 },
    { role: 'user', text: 'What do you mean?' },
    { role: 'claude', text: 'This.' },
  ];
  assert.equal(openQuestionIndex(messages, job), 2);
  assert.equal(openQuestionIndex(messages, { status: 'running' }), -1);
  assert.equal(openQuestionIndex([], job), -1);
});

test('a question\'s pictures are shown from the branch\'s stored evidence', () => {
  assert.deepEqual(questionPictureFiles('feature/x', [{ name: 'a b.png', caption: 'Option A' }, { name: 'b.png', caption: null }]), [
    { id: 'a b.png', name: 'Option A', url: '/api/evidence/file?branch=feature%2Fx&name=a%20b.png', image: true },
    { id: 'b.png', name: 'b.png', url: '/api/evidence/file?branch=feature%2Fx&name=b.png', image: true },
  ]);
  assert.deepEqual(questionPictureFiles('x', undefined), []);
});
