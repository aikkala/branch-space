// Run with: npm test — the phone tour's --sense (scripts/tour-sense.mjs): each screen's situation, the headings and
// buttons read from the page (in a real headless browser, when Chrome or Chromium is there), which screenshots Claude
// is shown, what it is asked, how its answer is read (with a stand-in for claude) and the report's part for it; and the
// sample branch Claude is still building (its screens and their checks).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SCREENS, WORKING_BRANCH, WRAP_OK, parseTourArgs, report, gallery, findings, senseSection } from '../scripts/phone-tour.mjs';
import { outlineScript, senseShots, senseBatches, sensePrompt, parseSense, senseOfScreens } from '../scripts/tour-sense.mjs';
import { screenshot, findBrowser } from '../scripts/screenshot.mjs';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `tour-sense-${name}-`));

test('every screen says in plain words what situation the person is in', () => {
  const without = SCREENS.filter((s) => typeof s.situation !== 'string' || s.situation.trim().length < 20);
  assert.deepEqual(without.map((s) => s.name), []);
  for (const name of ['branch-done', 'branch-working', 'chat', 'console', 'tasks']) assert.ok(SCREENS.find((s) => s.name === name)?.situation, name);
});

test('the branch Claude is still building has its own screens, top and bottom, with what they must show', () => {
  const top = SCREENS.find((s) => s.name === 'branch-working');
  const end = SCREENS.find((s) => s.name === 'branch-working-end');
  assert.ok(top && end);
  assert.equal(top.page, 'project');
  assert.ok(top.shows.includes(WORKING_BRANCH));
  assert.ok(top.shows.some((t) => /steps done/.test(t)), 'the plan\'s "X of Y steps done"');
  assert.ok(top.shows.includes('Stop'));
  assert.ok(end.shows.includes('Results kept from its folder'));
  // Its progress line holds a sentence (the step Claude is on), so it may take two lines.
  assert.ok(WRAP_OK.includes('.plan-progress summary'));
});

test('--sense and --sense-model turn the check on; it is off by default', () => {
  assert.equal(parseTourArgs([]).sense, false);
  assert.equal(parseTourArgs(['--sense']).sense, true);
  const m = parseTourArgs(['--sense-model', 'haiku', '--look']);
  assert.equal(m.sense, true);
  assert.equal(m.senseModel, 'haiku');
  assert.equal(m.look, true, '--look stays its own check');
});

const rowsFor = (names) => names.flatMap((screen) => [
  { screen, size: '1280x800', file: `${screen}-1280x800.png`, shot: true, phone: false, outline: ['heading: Desk'] },
  { screen, size: '390x844', file: `${screen}-keyboard-390x844.png`, shot: true, phone: true, keyboardOpen: true },
  { screen, size: '390x844', file: `${screen}-390x844.png`, shot: true, phone: true, outline: ['heading: Settings', 'button: Save'] },
]);

test('Claude is shown one phone screenshot per screen with a situation, with its headings and buttons, a few screens at a time', () => {
  const screens = [{ name: 'a', situation: 'The person wants to save.' }, { name: 'b' }, { name: 'c', situation: 'The person reads.' }, { name: 'gone', situation: 'Not reached.' }];
  const rows = [...rowsFor(['a', 'b', 'c']), { screen: 'gone', size: '390x844', error: 'Nothing to press', phone: true }];
  const shots = senseShots(rows, screens);
  assert.deepEqual(shots.map((s) => s.screen), ['a', 'c'], 'screens without a situation, or not reached, are skipped');
  assert.equal(shots[0].row.file, 'a-390x844.png', 'the phone shot with the keyboard closed');
  assert.deepEqual(senseBatches([1, 2, 3, 4, 5, 6, 7], 3), [[1, 2, 3], [4, 5, 6], [7]]);
  const prompt = sensePrompt(shots);
  assert.match(prompt, /Screen "a" \(file a-390x844\.png, a phone screen of 390x844\)\nSituation: The person wants to save\.\nOn the screen, top to bottom:\n {2}1\. heading: Settings\n {2}2\. button: Save/);
  assert.match(prompt, /easy to find/);
  assert.match(prompt, /confusing/);
  assert.match(prompt, /Answer with only a JSON object/);
});

test("Claude's answer is read per screen, and an unusable one is said so", () => {
  const found = parseSense('Sure:\n{"a": {"verdict": "confusing", "findings": ["The Save button is below three unrelated sections.", ""]}, "c": {"verdict": "great", "findings": []}, "x": {}}', ['a', 'c', 'd']);
  assert.deepEqual(found, {
    a: { verdict: 'confusing', findings: ['The Save button is below three unrelated sections.'] },
    c: { verdict: 'clear', findings: [] },
    d: null,
  });
  assert.throws(() => parseSense('I could not open the files.', ['a']), /did not answer/);
});

test('--sense puts what Claude judged on the screenshot it saw, and into the report', async () => {
  const screens = [{ name: 'a', situation: 'The person wants to save.' }, { name: 'c', situation: 'The person reads.' }];
  const rows = rowsFor(['a', 'c']);
  const asked = [];
  const run = async ({ prompt, folder }) => {
    asked.push({ prompt, folder });
    return '{"a": {"verdict": "confusing", "findings": ["Save is hard to find."]}, "c": {"verdict": "clear", "findings": []}}';
  };
  const n = await senseOfScreens(rows, { screens, folder: '/tmp/shots', run });
  assert.equal(n, 2);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].folder, '/tmp/shots');
  const a = rows.find((r) => r.file === 'a-390x844.png');
  assert.deepEqual(a.sense, { verdict: 'confusing', findings: ['Save is hard to find.'], situation: 'The person wants to save.' });
  assert.equal(rows.filter((r) => r.sense).length, 2, 'only the screenshot Claude saw');
  assert.deepEqual(findings(a).at(-1), ['Claude on whether it makes sense (confusing)', ['Save is hard to find.']]);
  const md = report(rows, { sense: true });
  assert.match(md, /Claude judged whether each screen with a situation makes sense/);
  assert.match(md, /Claude found something unclear\*\*: 1/);
  assert.match(md, /## Does it make sense\n\n.*\n\n- \*\*a\*\*: confusing · _The person wants to save\._\n {2}- Save is hard to find\.\n- \*\*c\*\*: clear/);
  assert.match(gallery(rows, { sense: true }), /Save is hard to find\./);
  assert.deepEqual(senseSection(rows, {}), [], 'nothing about it without --sense');
  // A group that failed says so on each of its screens.
  const again = rowsFor(['a']);
  await senseOfScreens(again, { screens, folder: '/tmp/shots', run: async () => { throw new Error('no answer within 15 minutes'); } });
  assert.deepEqual(findings(again.find((r) => r.sense)).at(-1), ["Claude couldn't judge whether it makes sense", ['no answer within 15 minutes']]);
  assert.match(report(again, { sense: true }), /couldn't judge it \(no answer within 15 minutes\)/);
});

const browser = findBrowser();

test('the headings, buttons and text boxes on screen are read top to bottom, leaving out what is covered or off screen', { skip: !browser && 'no Chrome or Chromium here' }, async () => {
  const dir = tmp('page');
  try {
    fs.writeFileSync(path.join(dir, 'page.html'), `<!doctype html><meta charset="utf-8"><body style="margin:0;font:16px sans-serif">
      <h2 style="position:absolute;top:0;left:0;margin:0">Branch panel</h2>
      <button style="position:absolute;top:40px;left:120px">Stop <span>Claude</span></button>
      <button style="position:absolute;top:40px;left:0" aria-label="Close"></button>
      <h3 style="position:absolute;top:80px;left:0;margin:0"><button>Claude's steps</button></h3>
      <a href="#x" style="position:absolute;top:120px;left:0">Open in Console</a>
      <textarea placeholder="Ask Claude" style="position:absolute;top:160px;left:0"></textarea>
      <button style="display:none">Hidden</button>
      <button style="position:absolute;top:900px;left:0">Below the screen</button>
      <button style="position:absolute;top:260px;left:0">Under the sheet</button>
      <div style="position:absolute;top:250px;left:0;width:400px;height:60px;background:#000"></div>
    </body>`);
    let found = null;
    await screenshot({ url: pathToFileURL(path.join(dir, 'page.html')).href, out: path.join(dir, 'shot.png'), width: 400, height: 600, wait: 100, timeout: 30000, steps: [], measure: outlineScript() }, { log: () => {}, onMeasure: (v) => (found = v) });
    assert.deepEqual(found, ['heading: Branch panel', 'button: Close', 'button: Stop Claude', "heading: Claude's steps", 'link: Open in Console', 'text box: Ask Claude']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
