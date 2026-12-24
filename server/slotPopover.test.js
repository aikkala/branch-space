// The Console's slot chips each open a small popover with just that slot, over the jobs (which stay in sight), instead
// of a full list of every slot in place of the jobs (see SlotPopover and SlotStrip in web/src/Slots.jsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { popoverPlace, samePlace, POPOVER_WIDTH } from '../web/src/slotPopover.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const slots = read('Slots.jsx');
const window_ = read('ConsoleWindow.jsx');
const app = read('App.jsx');
const css = read('styles.css');
const popover = slots.slice(slots.indexOf('export function SlotPopover'), slots.indexOf('export function SlotStrip'));
const strip = slots.slice(slots.indexOf('export function SlotStrip'), slots.indexOf('export function SlotsSection'));

const job = (id, status, slot, extra = {}) => ({ id, status, slot, command: `run ${id}`, queue: true, queuedAt: 1, ...extra });

test('the popover sits under its chip, lined up with it, and stays on the page', () => {
  const view = { w: 1400, h: 900 };
  const p = popoverPlace({ left: 600, right: 660, top: 100, bottom: 124 }, view);
  assert.deepEqual(p, { left: 600, width: POPOVER_WIDTH, top: 130, maxHeight: 900 - 130 - 8 });
  // A chip near the right edge: moved left so the whole popover is on the page.
  const right = popoverPlace({ left: 1300, right: 1360, top: 100, bottom: 124 }, view);
  assert.equal(right.left, 1400 - POPOVER_WIDTH - 8);
  // A narrow page: as wide as the page allows.
  const narrow = popoverPlace({ left: 20, right: 80, top: 100, bottom: 124 }, { w: 300, h: 600 });
  assert.equal(narrow.width, 284);
  assert.equal(narrow.left, 8);
  // Too little room under the chip: above it instead.
  const low = popoverPlace({ left: 100, right: 160, top: 800, bottom: 824 }, view);
  assert.equal(low.top, undefined);
  assert.equal(low.bottom, 900 - 800 + 6);
  assert.equal(low.maxHeight, 800 - 6 - 8);
  assert.ok(samePlace(p, { ...p }));
  assert.ok(!samePlace(p, right));
});

test('a chip opens only its own slot, closes again on a second press and switches on another chip', () => {
  assert.match(strip, /const \[at, setAt\] = useState\(null\);/);
  assert.match(strip, /onClick=\{\(\) => setAt\(here \? null : l\.slot\)\}/);
  assert.match(strip, /aria-haspopup="dialog" aria-expanded=\{here\}/);
  assert.match(strip, /<SlotPopover [^>]*line=\{open\}[^>]*sheet=\{sheet\}/);
  // (A temporary slot that went away closes its popover.)
  assert.match(strip, /const open = lines\.find\(\(l\) => l\.slot === at\) \?\? null;/);
  // In the popover: only that slot, with only the offers to move a job to it.
  assert.match(popover, /<SlotList [^>]*only=\{line\.slot\} bare /);
  assert.match(slots, /const lines = only == null \? all : all\.filter\(\(l\) => l\.slot === only\);/);
});

test('the popover closes with ×, Esc, a press outside it, and when a job\'s name opens the job', () => {
  assert.match(popover, /className="slot-pop-close" onClick=\{\(\) => onClose\(\{ focusChip: true \}\)\}/);
  assert.match(popover, /e\.key !== 'Escape'/);
  assert.match(popover, /window\.addEventListener\('keydown', key, true\)/, 'Esc is heard first, so the Console does not also leave full screen');
  assert.match(popover, /if \(box\.current\?\.contains\(e\.target\) \|\| e\.target\.closest\?\.\('\.slot-chips'\)\) return;\n\s+close\.current\(\);/);
  assert.match(popover, /onShowTab=\{\(id\) => \{\n\s+onClose\(\);\n\s+onShowTab\?\.\(id\);/);
  // "Pause the queue" in its header, "All slots…" (with more than one slot) opening the top bar's list of every slot.
  assert.match(popover, /<QueuePause toast=\{toast\} small all=\{several\} \/>/);
  assert.match(popover, /\{several && onAllSlots && \(/);
  assert.match(popover, /All slots…/);
  assert.match(window_, /onAllSlots=\{onAllSlots\}/);
  assert.match(app, /onAllSlots=\{queueText \? \(\) => setQueueOpen\(true\) : null\}/);
});

test('the popover floats over the jobs at the page\'s level, a sheet on a phone, its colours in variables', () => {
  assert.match(popover, /return createPortal\(/);
  assert.match(popover, /document\.body,\n\s+\);/);
  assert.match(window_, /<SlotStrip [^>]*sheet=\{small\}/);
  assert.doesNotMatch(window_, /slotsOpen|slot-pane|Back to the jobs/);
  assert.doesNotMatch(css, /\.slots-open|\.slot-pane/);
  const pop = css.match(/^\.slot-pop \{[^}]*\}/m)[0];
  assert.match(pop, /position: fixed; z-index: 19;/, 'above every window (7–17) and the top bar\'s menus (18), under dialogs (20)');
  assert.match(pop, /background: var\(--c-slot-pop-bg\)/);
  assert.match(pop, /box-shadow: 0 10px 32px var\(--c-slot-pop-shadow\)/);
  assert.match(css, /^\.slot-pop\.sheet \{ left: 0; right: 0; bottom: 0;/m);
  assert.match(css, /^\.slot-pop-scrim \{[^}]*background: var\(--c-slot-pop-scrim\)/m);
});

test('drawn: a slot\'s list shows only that slot, with only the offer to move a job to it', async (t) => {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return t.skip('needs the development packages (npm install)');
  }
  const server = await vite.createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { SlotList, SlotHeading } = await server.ssrLoadModule('/web/src/Slots.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const text = (el) => renderToStaticMarkup(el).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    // Slot 1 runs "a" with "b" waiting behind it; slot 2 runs "c"; slot 3 is free (so "b" could move there).
    const jobs = [job('a', 'running', 1), job('b', 'queued', 1, { queuedAt: 2 }), job('c', 'running', 2)];
    const one = text(createElement(SlotList, { jobs, slots: 3, only: 1, bare: true }));
    assert.match(one, /run a/);
    assert.match(one, /run b/);
    assert.doesNotMatch(one, /Running run c/, 'another slot\'s job is not in it (only named in "Move to slot…")');
    assert.doesNotMatch(one, /Pause the queue/, 'the pause button is in the popover\'s header instead');
    assert.doesNotMatch(one, /Slot 3 is free/, 'the offer belongs to the free slot');
    const free = text(createElement(SlotList, { jobs, slots: 3, only: 3, bare: true }));
    assert.match(free, /Slot 3 is free\. Move “run b”, next in slot 1, there\?/);
    assert.match(free, /Nothing runs or waits in this slot\./);
    const all = text(createElement(SlotList, { jobs, slots: 3 }));
    assert.match(all, /Pause all slots/);
    assert.match(all, /run a.*run b.*run c/);
    // Its heading: "Slot 3 · free"; with a single slot, "The queue".
    assert.equal(text(createElement(SlotHeading, { line: { slot: 3, running: [], waiting: [], temporary: false } })).trim(), 'Slot 3 · free');
    assert.equal(text(createElement(SlotHeading, { line: { slot: 1, running: [jobs[0]], waiting: [], temporary: false }, several: false })).trim(), 'The queue');
  } finally {
    await server.close();
  }
});
