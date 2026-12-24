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
import { SCREENS, WORKING_BRANCH, WRAP_OK, parseTourArgs, report, gallery, findings, senseSection, tourJobs, partialNote } from '../scripts/phone-tour.mjs';
import { outlineScript, senseShots, senseBatches, sensePrompt, parseSense, senseOfScreens, senseScreens, earlierSense, compareSense, verdictLine } from '../scripts/tour-sense.mjs';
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
  // Its working layout ends with removing the branch (no "Once Claude finishes" line any more).
  assert.ok(!end.shows.some((t) => /^Once Claude finishes/.test(t)));
  assert.ok(end.shows.includes('Remove branch'));
  // The untracked files from Claude's copy have a screen of their own, on the finished branch.
  const kept = SCREENS.find((s) => s.name === 'branch-kept-files');
  assert.ok(kept?.situation);
  assert.ok(kept.shows.includes("Untracked files from Claude's copy"));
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

test('--desktop-only takes only the desktop sizes (so --sense judges only them), and is a partial run', () => {
  assert.equal(parseTourArgs([]).desktopOnly, false);
  const opts = parseTourArgs(['--sense', '--desktop-only']);
  assert.equal(opts.desktopOnly, true);
  assert.equal(opts.sense, true);
  assert.throws(() => parseTourArgs(['--phone-only', '--desktop-only']), /go against each other/);
  const screens = [{ name: 'chat', typing: { input: 'textarea' } }, { name: 'more', only: 'phone' }, { name: 'chat-console', only: 'desktop' }];
  const jobs = tourJobs(screens, opts);
  assert.ok(jobs.length && jobs.every((j) => j.size.phone === false && !j.size.keyboard), 'no phone sizes, no keyboard shots');
  assert.deepEqual([...new Set(jobs.map((j) => j.screen.name))], ['chat', 'chat-console']);
  assert.match(partialNote([], { desktopOnly: true }), /Phone sizes were not run/);
});

// Each screen at the first desktop size, a second desktop size, a phone size with the keyboard open, and a phone size.
const rowsFor = (names) => names.flatMap((screen) => [
  { screen, size: '1280x800', file: `${screen}-1280x800.png`, shot: true, phone: false, outline: ['heading: Desk'] },
  { screen, size: '1920x1080', file: `${screen}-1920x1080.png`, shot: true, phone: false, outline: ['heading: Desk'] },
  { screen, size: '390x844', file: `${screen}-keyboard-390x844.png`, shot: true, phone: true, keyboardOpen: true },
  { screen, size: '390x844', file: `${screen}-390x844.png`, shot: true, phone: true, outline: ['heading: Settings', 'button: Save'] },
]);

test('Claude is shown one phone and one desktop screenshot per screen with a situation, with its headings and buttons, a few screens at a time', () => {
  const screens = [{ name: 'a', situation: 'The person wants to save.' }, { name: 'b' }, { name: 'c', situation: 'The person reads.' }, { name: 'gone', situation: 'Not reached.' }, { name: 'desk', situation: 'On a computer.' }];
  const rows = [...rowsFor(['a', 'b', 'c']), { screen: 'gone', size: '390x844', error: 'Nothing to press', phone: true }, rowsFor(['desk'])[0]];
  const shots = senseShots(rows, screens);
  assert.deepEqual(shots.map((s) => `${s.screen} ${s.kind}`), ['a phone', 'a desktop', 'c phone', 'c desktop', 'desk desktop'], 'screens without a situation, or not reached, are skipped');
  assert.equal(shots[0].row.file, 'a-390x844.png', 'the phone shot with the keyboard closed');
  assert.equal(shots[1].row.file, 'a-1280x800.png', 'the first desktop size');
  // A --phone-only run has no desktop rows, so only phones are judged.
  assert.deepEqual(senseShots(rows.filter((r) => r.phone), screens).map((s) => s.kind), ['phone', 'phone']);
  assert.deepEqual(senseBatches([1, 2, 3, 4, 5, 6, 7].map((n) => ({ n, kind: 'phone' })), 3).map((b) => b.map((x) => x.n)), [[1, 2, 3], [4, 5, 6], [7]]);
  const batches = senseBatches(shots, 6);
  assert.deepEqual(batches.map((b) => b.map((x) => `${x.screen} ${x.kind}`)), [['a phone', 'c phone'], ['a desktop', 'c desktop', 'desk desktop']], 'phone and desktop in groups of their own, each screen once per group');
  const prompt = sensePrompt(batches[0]);
  assert.match(prompt, /Screen "a" \(file a-390x844\.png, a phone screen of 390x844\)\nSituation: The person wants to save\.\nOn the screen, top to bottom:\n {2}1\. heading: Settings\n {2}2\. button: Save/);
  assert.match(sensePrompt(batches[1]), /Screen "a" \(file a-1280x800\.png, a computer screen of 1280x800\)\nSituation: The person wants to save\.\nOn the screen, top to bottom:\n {2}1\. heading: Desk/);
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

// A stand-in for claude: one answer for the phone groups, another for the desktop ones.
const answers = (phone, desktop) => async ({ prompt }) => JSON.stringify(/a computer screen/.test(prompt) ? desktop : phone);

test('--sense puts what Claude judged on each screenshot it saw, phone and desktop apart, and into the report', async () => {
  const screens = [{ name: 'a', situation: 'The person wants to save.' }, { name: 'c', situation: 'The person reads.' }];
  const rows = rowsFor(['a', 'c']);
  const asked = [];
  const stand = answers(
    { a: { verdict: 'confusing', findings: ['Save is hard to find.'] }, c: { verdict: 'clear', findings: [] } },
    { a: { verdict: 'mostly clear', findings: ['The side panel hides Save.'] }, c: { verdict: 'clear', findings: [] } },
  );
  const run = async (o) => { asked.push(o); return stand(o); };
  const n = await senseOfScreens(rows, { screens, folder: '/tmp/shots', run });
  assert.equal(n, 4);
  assert.equal(asked.length, 2, 'one group of phones, one of desktops');
  assert.equal(asked[0].folder, '/tmp/shots');
  const a = rows.find((r) => r.file === 'a-390x844.png');
  const aDesk = rows.find((r) => r.file === 'a-1280x800.png');
  assert.deepEqual(a.sense, { verdict: 'confusing', findings: ['Save is hard to find.'], situation: 'The person wants to save.' });
  assert.deepEqual(aDesk.sense, { verdict: 'mostly clear', findings: ['The side panel hides Save.'], situation: 'The person wants to save.' });
  assert.equal(rows.filter((r) => r.sense).length, 4, 'only the screenshots Claude saw');
  assert.equal(rows.find((r) => r.file === 'a-1920x1080.png').sense, undefined, 'not the second desktop size');
  assert.deepEqual(findings(a).at(-1), ['Claude on whether it makes sense (confusing)', ['Save is hard to find.']]);
  const md = report(rows, { sense: true });
  assert.match(md, /Claude judged whether each screen with a situation makes sense for it, on phones and on desktop apart/);
  assert.match(md, /Claude found something unclear on a phone\*\*: 1 \(a 390x844\)/);
  assert.match(md, /Claude found something unclear on desktop\*\*: 1 \(a 1280x800\)/);
  assert.match(md, /Claude looked at one phone screenshot and one desktop screenshot of each screen/);
  assert.match(md, /- Phone: 1 confusing, 1 clear\n- Desktop: 1 mostly clear, 1 clear/);
  assert.match(md, /### Phone and desktop differ\n\n- \*\*a\*\*: phone: confusing · desktop: mostly clear\n/);
  assert.match(md, /### Every screen judged\n\n- \*\*a\*\*: phone: confusing · desktop: mostly clear · _The person wants to save\._\n {2}- phone: Save is hard to find\.\n {2}- desktop: The side panel hides Save\.\n- \*\*c\*\*: phone: clear · desktop: clear/);
  assert.match(md, /### a\n\nMakes sense\? phone: confusing · desktop: mostly clear\n/);
  assert.doesNotMatch(md, /Seen on many screenshots/, "Claude's findings are not counted as a finding seen on many screenshots");
  const html = gallery(rows, { sense: true });
  assert.match(html, /Save is hard to find\./);
  assert.match(html, /The side panel hides Save\./);
  assert.match(html, /<p class="sense">Makes sense\? <span class="v v-confusing">phone: confusing<\/span> · <span class="v v-mostly-clear">desktop: mostly clear<\/span><\/p>/);
  assert.match(html, /Phone and desktop differ on: <a href="#s-a">a<\/a>/);
  assert.match(html, /phone: 1 confusing, 1 clear; desktop: 1 mostly clear, 1 clear/);
  assert.deepEqual(senseSection(rows, {}), [], 'nothing about it without --sense');
  // A group that failed says so on each of its screens.
  const again = rowsFor(['a']);
  await senseOfScreens(again, { screens, folder: '/tmp/shots', run: async () => { throw new Error('no answer within 15 minutes'); } });
  assert.deepEqual(findings(again.find((r) => r.sense)).at(-1), ["Claude couldn't judge whether it makes sense", ['no answer within 15 minutes']]);
  assert.match(report(again, { sense: true }), /couldn't judge it \(no answer within 15 minutes\)/);
});

test('the same finding on many screenshots is still counted once per screenshot, with phone and desktop verdicts beside it', async () => {
  const screens = ['a', 'b', 'c'].map((name) => ({ name, situation: 'The person reads.' }));
  const rows = rowsFor(['a', 'b', 'c']).map((r) => ({ ...r, clipped: ['the Save button'] }));
  const all = (verdict) => Object.fromEntries(['a', 'b', 'c'].map((n) => [n, { verdict, findings: verdict === 'clear' ? [] : ['Hard to read.'] }]));
  await senseOfScreens(rows, { screens, folder: '/tmp/shots', run: answers(all('clear'), all('confusing')) });
  const md = report(rows, { sense: true });
  assert.match(md, /- Text cut off: the Save button — on 12 /, 'every screenshot, phone and desktop');
  assert.doesNotMatch(md, /Hard to read\. — on/, "Claude's findings stay out of that list");
  assert.match(md, /- Phone: 3 clear\n- Desktop: 3 confusing/);
  assert.doesNotMatch(md, /Claude found something unclear on a phone/);
  assert.match(md, /Claude found something unclear on desktop\*\*: 3 /);
});

test('verdicts are compared with the earlier run phone and desktop apart, and a desktop-only run shows the earlier phone verdicts', async () => {
  const dir = tmp('earlier');
  try {
    // The earlier run judged a's phone (clear) and a's desktop (clear), and b's phone only (confusing).
    const before = [
      { screen: 'a', size: '390x844', phone: true, file: 'a-390x844.png', sense: { verdict: 'clear', findings: [], situation: 'S' } },
      { screen: 'a', size: '1280x800', phone: false, file: 'a-1280x800.png', sense: { verdict: 'clear', findings: [], situation: 'S' } },
      { screen: 'b', size: '390x844', phone: true, file: 'b-390x844.png', sense: { verdict: 'confusing', findings: ['Two Save buttons.'], situation: 'T' } },
      { screen: 'b', size: '1280x800', phone: false, file: 'b-1280x800.png' },
    ];
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(before));
    const earlier = earlierSense(dir);
    assert.deepEqual(Object.keys(earlier).sort(), ['a', 'b']);
    assert.equal(earlier.a.phone.verdict, 'clear');
    assert.equal(earlier.b.desktop, undefined, "b's desktop was not judged");
    assert.deepEqual(earlierSense(path.join(dir, 'none')), {}, 'no earlier report, nothing to compare');
    assert.deepEqual(earlierSense(null), {});

    // Now a --desktop-only run: a's desktop got confusing, b's desktop is clear.
    const screens = [{ name: 'a', situation: 'S' }, { name: 'b', situation: 'T' }];
    const rows = rowsFor(['a', 'b']).filter((r) => r.phone === false);
    await senseOfScreens(rows, { screens, folder: dir, run: answers({}, { a: { verdict: 'confusing', findings: ['Lost in the side panel.'] }, b: { verdict: 'clear', findings: [] } }) });
    assert.deepEqual(compareSense(rows, earlier), [{ screen: 'a', kind: 'desktop', was: 'clear', now: 'confusing' }]);
    const items = senseScreens(rows, earlier);
    const a = items.find((it) => it.screen === 'a');
    assert.equal(a.desktop.was, 'clear', "compared with the earlier desktop verdict, not the phone's");
    assert.equal(a.phone.earlier, true);
    assert.equal(verdictLine(a), 'phone: clear (earlier run) · desktop: confusing (was clear)');
    const b = items.find((it) => it.screen === 'b');
    assert.equal(b.desktop.was, undefined, 'no earlier desktop verdict to compare with');
    assert.equal(verdictLine(b), 'phone: confusing (earlier run) · desktop: clear');
    assert.equal(b.differs, true, 'a problem on phones only stands out');
    const md = report(rows, { sense: true, desktopOnly: true, earlier: dir, earlierSense: earlier });
    assert.match(md, /Claude looked at one desktop screenshot of each screen/);
    assert.match(md, /- Desktop: 1 confusing, 1 clear\n/);
    assert.doesNotMatch(md, /- Phone: /, "the earlier run's phone verdicts are not counted as this run's");
    assert.match(md, /### Phone and desktop differ\n\n- \*\*a\*\*: phone: clear \(earlier run\) · desktop: confusing \(was clear\)\n- \*\*b\*\*: phone: confusing \(earlier run\) · desktop: clear\n/);
    assert.match(md, /### Changed since the earlier run\n\n- \*\*a\*\* desktop: clear → confusing\n/);
    assert.match(md, / {2}- phone \(earlier run\): Two Save buttons\./);
    assert.match(md, /PARTIAL RUN\. Phone sizes were not run\./);
    assert.deepEqual(findings(rows.find((r) => r.file === 'a-1280x800.png')).at(-1), ['Claude on whether it makes sense (confusing, was clear in the earlier run)', ['Lost in the side panel.']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
      <svg style="position:absolute;top:200px;left:0" width="200" height="30">
        <g role="button" aria-label="1 job ran on this version (1 still running). Click to see them."><rect width="40" height="20" /><text x="5" y="15">▶ 1</text><title>1 job ran on this version (1 still running). Click to see them.</title></g>
        <g role="button" transform="translate(100,0)"><rect width="40" height="20" /><text x="5" y="15">▶ 3</text><title>3 jobs ran here</title></g>
      </svg>
    </body>`);
    let found = null;
    await screenshot({ url: pathToFileURL(path.join(dir, 'page.html')).href, out: path.join(dir, 'shot.png'), width: 400, height: 600, wait: 100, timeout: 30000, steps: [], measure: outlineScript() }, { log: () => {}, onMeasure: (v) => (found = v) });
    // (A version's "▶ 1" badge in the picture is read by its label, never run together with its hover text as "▶ 11 job ran…".)
    assert.deepEqual(found, ['heading: Branch panel', 'button: Close', 'button: Stop Claude', "heading: Claude's steps", 'link: Open in Console', 'text box: Ask Claude', 'button: 1 job ran on this version (1 still running). Click to see them.', 'button: ▶ 3']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
