// Run with: npm test — buttons that say what they do: every icon-only button has a title and an aria-label, and the
// ambiguous ones name what they act on (the queue vs a slot, a branch's environment vs Claude's work, hide vs delete…).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = (f) => fs.readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');
const tag = (text, anchor) => {
  const at = text.indexOf(anchor);
  assert.ok(at >= 0, `${anchor} is there`);
  return text.slice(text.lastIndexOf('<button', at), text.indexOf('</button>', at));
};

test('icon-only buttons (↑ ↓ ⤒ ✎ ⌂, the log download, the picture icons) have both a title and an aria-label', () => {
  const checks = [
    ['Slots.jsx', '>⤒<'], ['Slots.jsx', '>↑<'], ['Slots.jsx', '>↓<'],
    ['TasksPanel.jsx', '>✎<'], ['TasksPanel.jsx', '>↑<'], ['TasksPanel.jsx', '>↓<'],
    ['Launcher.jsx', '>↑<'], ['Launcher.jsx', '>⌂<'],
  ];
  for (const [file, mark] of checks) {
    const t = tag(src(file), mark);
    assert.match(t, /\btitle=/, `${file} ${mark}: title`);
    assert.match(t, /aria-label=/, `${file} ${mark}: aria-label`);
  }
  const console_ = src('Console.jsx');
  const dl = console_.slice(console_.indexOf('console-download'), console_.indexOf('console-download') + 900);
  assert.match(dl, /aria-label=/);
  assert.match(dl, /title=/);
  const chat = src('ChatRun.jsx');
  const tile = chat.slice(chat.indexOf('function PictureTile'), chat.indexOf('function PictureTile') + 2200);
  assert.equal((tile.match(/className="icon-btn"/g) ?? []).length, 3);
  assert.equal((tile.match(/aria-label=\{/g) ?? []).length, 3, 'each icon names its file');
  assert.equal((tile.match(/\btitle=\{/g) ?? []).length >= 3, true);
});

test('"Start now" says it runs outside the queue, beside what the slots run, in the same words everywhere', () => {
  for (const f of ['Slots.jsx', 'ChatRun.jsx', 'Console.jsx']) assert.match(src(f), /startNowTitle\(/, f);
  const runQueue = src('runQueue.js');
  assert.match(runQueue, /outside the queue: it runs beside whatever the slots are running, takes no slot/);
});

test('the slot popover pauses the whole queue and says so', () => {
  const slots = src('Slots.jsx');
  assert.match(slots, /Pause \$\{all \? 'all slots' : 'the queue'\}/);
  assert.match(slots, /Pauses every slot, not just this one/);
});

test('the ambiguous buttons name what they do', () => {
  assert.match(src('BranchPackages.jsx'), /Rebuilds this branch's package environment only[\s\S]*Claude's work on the branch and your own environment are not touched[\s\S]*Rebuild environment/);
  assert.match(src('SidePanel.jsx'), /Check PR status/);
  assert.match(src('SidePanel.jsx'), /Nothing on the branch changes; to have Claude add more work here, use “New task on this branch”/);
  assert.match(src('SidePanel.jsx'), /running \? 'Stop Claude and remove branch…' : 'Remove branch…'/);
  assert.match(src('KeptOutputs.jsx'), /Moves all of these files into the project's own folder[\s\S]*Nothing is committed[\s\S]*Move all to project folder/);
  assert.match(src('TasksPanel.jsx'), /Delete the finished tasks from this list for good; there is no undo[\s\S]*Delete done/);
  assert.match(src('Launcher.jsx'), /Close doesn't stop it/);
  assert.match(src('Launcher.jsx'), /nothing is stopped, and nothing is deleted/);
  assert.match(src('ChatRun.jsx'), /Moves this command into the Console as a job[\s\S]*Keep as a job/);
  assert.match(src('ChatRun.jsx'), />Bigger output</);
  const forceTitle = /End the process at once[\s\S]{0,120}kept in its log/;
  assert.match(src('ChatRun.jsx'), forceTitle);
  assert.match(src('Console.jsx'), forceTitle);
  assert.match(src('Console.jsx'), /Pick a command to make a job from/);
});

test('in the New task window "Talk it over first" and "Save as draft" are quiet links in muted text, not buttons', () => {
  const d = src('Dialogs.jsx');
  assert.match(tag(d, '>Save as draft'), /className="link"/);
  assert.match(tag(d, "'Talk it over first'"), /className="link"/);
  assert.match(d, /className="new-task-later muted small">\s*Not ready\?/);
  assert.match(d, /Nothing is built now/);
  assert.match(d, /Build it, but only after Claude first picks/);
  assert.match(d, /without Claude picking a model first/);
});
