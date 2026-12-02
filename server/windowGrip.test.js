import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Every window shows a small bar along its top that shows where to drag it (Window.jsx's .win-grip). The chat draws
// its own top bar, so it had none; and the bar was drawn in the border colour, so faint that it couldn't be seen on
// the translucent branch panel.
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the chat has the same small drag bar as the other windows', () => {
  const chat = read('../web/src/ChatPanel.jsx');
  const head = chat.match(/className="chat-head"[\s\S]*?<h2>/);
  assert.ok(head, 'ChatPanel.jsx has a chat-head with its title');
  assert.match(head[0], /className="win-grip chat-grip"/, 'the drag bar sits in the chat\'s top bar');
  const css = read('../web/src/styles.css');
  const grip = css.match(/\n\.chat-grip \{([^}]*)\}/);
  assert.ok(grip, 'styles.css places the chat\'s drag bar');
  assert.match(grip[1], /position: absolute/);
  assert.match(grip[1], /left: 50%/);
});

test('the drag bar is drawn in a colour that shows on the translucent panels', () => {
  const css = read('../web/src/styles.css');
  const grip = css.match(/\n\.win-grip \{([^}]*)\}/);
  assert.ok(grip, 'styles.css has a .win-grip block');
  assert.doesNotMatch(grip[1], /background: var\(--border\)/, 'the border colour is too faint for a drag bar');
  assert.match(grip[1], /background: var\(--muted\)/);
});
