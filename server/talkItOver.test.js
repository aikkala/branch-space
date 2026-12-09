// Run with: npm test — "Talk it over first" in the New task form: the message drafted in the chat, and whether the
// branch's chat starts afresh for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addToTyped, chatForDraft, focusNote, talkItOverText } from '../web/src/talkItOver.js';

test('the drafted message is the text written so far, trimmed', () => {
  assert.equal(talkItOverText('  Make the buttons bigger \n'), 'Make the buttons bigger');
  assert.equal(talkItOverText('Make the buttons bigger', null), 'Make the buttons bigger');
});

test('a task started from Code Space says which part of the code it is about', () => {
  // (As Code Space's focusOf makes it.)
  const focus = { id: 'x', kind: 'function', name: 'Modal', path: 'web/src/Dialogs.jsx', label: 'the function Modal()' };
  assert.equal(talkItOverText('Make it close on Enter too', focus), 'This is about the function Modal() in web/src/Dialogs.jsx.\n\nMake it close on Enter too');
});

test('the note about the code reads plainly for files, labels and missing parts', () => {
  assert.equal(focusNote(null), null);
  assert.equal(focusNote({ kind: 'file', name: 'App.jsx', path: 'web/src/App.jsx', label: 'the file web/src/App.jsx' }), 'This is about the file web/src/App.jsx.');
  assert.equal(focusNote({ kind: 'subsystem', name: 'Branch picture', path: null, label: 'the part “Branch picture”' }), 'This is about the part “Branch picture”.');
  assert.equal(focusNote({ kind: 'method', name: 'Chats.reset', path: 'server/chat.js' }), 'This is about Chats.reset in server/chat.js.');
  assert.equal(focusNote({ kind: 'area', label: 'Branch picture' }), 'This is about Branch picture.');
  assert.equal(focusNote({ kind: 'file', path: 'server/chat.js' }), 'This is about server/chat.js.');
  assert.equal(focusNote({}), null);
});

test('text already typed in the chat is kept, with the draft after it', () => {
  assert.equal(addToTyped('', 'Draft'), 'Draft');
  assert.equal(addToTyped('  \n', 'Draft'), 'Draft');
  assert.equal(addToTyped('Something I was asking\n', 'Draft'), 'Something I was asking\n\nDraft');
});

test('a chat with an earlier conversation starts afresh, unless Claude is still replying there', () => {
  assert.equal(chatForDraft(undefined), 'keep');
  assert.equal(chatForDraft({ messages: [] }), 'keep');
  assert.equal(chatForDraft({ messages: [{ role: 'user', text: 'hi' }], status: 'idle' }), 'new');
  assert.equal(chatForDraft({ messages: [{ role: 'user', text: 'hi' }], status: 'thinking' }), 'busy');
});

test('the New task form has the "Talk it over first" button, disabled like the others', () => {
  const src = readFileSync(new URL('../web/src/Dialogs.jsx', import.meta.url), 'utf8');
  const form = src.slice(src.indexOf('export function NewTaskDialog'), src.indexOf('export function TaskDialog'));
  const button = form.match(/<button[^>]*onClick=\{talk\}[^>]*>[^<]*<\/button>/)?.[0];
  assert.ok(button, 'the button is in the form');
  assert.match(button, /Talk it over first/);
  assert.match(button, /disabled=\{busy \|\| attach\.busy \|\| !prompt\.trim\(\)\}/);
  assert.match(button, /title=\{TALK_TITLE\}/);
  assert.match(src.match(/const TALK_TITLE = '([^']*)'/)?.[1] ?? '', /Discuss it with Claude in the chat first\. Nothing gets built\./);
});

test('the page hands the draft to the chat, which keeps what is typed and takes the files', () => {
  const app = readFileSync(new URL('../web/src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /onTalk=\{talkItOver\}/);
  assert.match(app, /draft=\{chatDraft\}/);
  const chat = readFileSync(new URL('../web/src/ChatPanel.jsx', import.meta.url), 'utf8');
  assert.match(chat, /setText\(\(t\) => addToTyped\(t, draft\.text\)\)/);
  assert.match(chat, /attach\.put|putAttached\(draft\.attachments\)/);
});
