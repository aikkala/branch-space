// Longer Markdown text (tasks, release notes, the issue report's extras) is shown formatted and has the write/preview switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');

test('task descriptions are shown formatted, not as raw text', () => {
  assert.doesNotMatch(read('Dialogs.jsx'), /task-prompt">\{task\.prompt\}/);
  assert.equal(read('Dialogs.jsx').match(/<Markdown text=\{task\.prompt\} \/>/g).length, 4);
  assert.doesNotMatch(read('ChatPanel.jsx'), /msg-task-prompt">\{m\.prompt\}/);
  assert.doesNotMatch(read('styles.css'), /\.msg-task-prompt \{ white-space: pre-wrap/);
});

test('the task, edit, branch, release-note and report boxes have the preview switch', () => {
  const dialogs = read('Dialogs.jsx');
  for (const label of ['What should be done?', 'What should this branch do?']) assert.match(dialogs, new RegExp(`MarkdownField[^]*?${label}`));
  assert.equal(dialogs.match(/<MarkdownField\b/g).length, 5);
  assert.match(read('Releases.jsx'), /<MarkdownField label="Release notes"/);
  assert.match(read('ReportIssue.jsx'), /<MarkdownField label="Claude’s guess at the cause"/);
  assert.match(read('ReportIssue.jsx'), /<MarkdownField label="Extra information Branch Space added"/);
});

test('MarkdownField passes key, paste and drop handlers and a ref on to its text box', () => {
  const field = read('MarkdownField.jsx');
  assert.match(field, /textareaRef/);
  assert.match(field, /\.\.\.textareaProps/);
});
