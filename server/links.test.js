// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Links, linkedCheckout } from './links.js';
import { withMadeFor, madeForText, madeForMergeWarnings, depText, depMergeWarnings, depChipShows, depChips, chipRow, chipWidth, CHIP_ROW_MAX, CHIP_ROW_MAX_PHONE, depColour, DEP_COLOURS, depChoices, branchPage, branchToShow, loadShowDepChips, unsavedForChoice, unsavedNotice } from '../web/src/linked.js';
import { labelWidth } from '../web/src/branchLabel.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text, message = `edit ${file}`) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', message], { cwd });
}

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `branch-space-${name}-`));

test('links are saved per project, without duplicates or the project itself, and can be removed', () => {
  const dataDir = tmp('links');
  try {
    const self = path.join(dataDir, 'me');
    const links = new Links(dataDir, self);
    assert.deepEqual(links.list(), []);

    links.set(['/work/lib', '/work/lib/', '/work/other', self, '', 42]);
    assert.deepEqual(links.list(), ['/work/lib', '/work/other']);
    assert.ok(links.has('/work/lib/'));

    // Loaded again (e.g. after a restart): the same links.
    const again = new Links(dataDir, self);
    assert.deepEqual(again.list(), ['/work/lib', '/work/other']);

    again.remove('/work/lib');
    again.add('/work/third');
    assert.deepEqual(new Links(dataDir, self).list(), ['/work/other', '/work/third']);

    again.set([]);
    assert.deepEqual(new Links(dataDir, self).list(), []);

    // A damaged file means no links rather than a crash.
    fs.writeFileSync(path.join(dataDir, 'links.json'), '{not json');
    assert.deepEqual(new Links(dataDir, self).list(), []);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("a linked project's current checkout: branch, exact save point, unsaved changes and Claude working elsewhere", async () => {
  const dir = tmp('linked');
  const jobDir = `${dir}-job`;
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1', 'First version');
    await commit(dir, 'a.txt', '2', 'Second version');

    let info = await linkedCheckout(dir);
    assert.equal(info.name, path.basename(dir));
    assert.equal(info.defaultBranch, 'main');
    assert.equal(info.checkout.branch, 'main');
    assert.equal(info.checkout.subject, 'Second version');
    assert.equal('unsaved' in info.checkout, false);
    assert.deepEqual(info.working, []);

    // Edits to tracked files are counted; a new untracked file isn't.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed');
    fs.writeFileSync(path.join(dir, 'new.txt'), 'new');
    info = await linkedCheckout(dir);
    assert.equal('unsaved' in info.checkout, false);
    await git(['checkout', '-q', '--', 'a.txt'], { cwd: dir });
    fs.rmSync(path.join(dir, 'new.txt'));

    // Claude works on a branch in its own folder while the main folder stays on main: that is the mismatch.
    await git(['worktree', 'add', '-q', '-b', 'feature/y', jobDir], { cwd: dir });
    await commit(jobDir, 'b.txt', '1', 'Claude was here');
    const jobs = {
      'feature/y': { branch: 'feature/y', status: 'running', activity: 'Editing b.txt' },
      'old/done': { branch: 'old/done', status: 'done' },
    };
    info = await linkedCheckout(dir, { jobs });
    assert.equal(info.checkout.branch, 'main');
    assert.equal(info.checkout.subject, 'Second version', "Claude's commits elsewhere don't change what the main folder has");
    assert.deepEqual(info.working, [{ branch: 'feature/y', activity: 'Editing b.txt' }]);

    // The main folder on a bare commit: no branch, but which branch is at the same point.
    const { stdout: first } = await git(['rev-parse', 'HEAD~1'], { cwd: dir });
    await git(['checkout', '-q', '--detach', 'main'], { cwd: dir });
    info = await linkedCheckout(dir);
    assert.equal(info.checkout.branch, null);
    assert.equal(info.checkout.at, 'main');
    await git(['checkout', '-q', '--detach', first.trim()], { cwd: dir });
    info = await linkedCheckout(dir);
    assert.equal(info.checkout.subject, 'First version');
    assert.equal(info.checkout.at, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
});

test('a linked project whose folder is gone, or is not a project, is reported as missing', async () => {
  const dir = tmp('notrepo');
  try {
    assert.equal((await linkedCheckout(path.join(dir, 'nope'))).missing, true);
    // (A plain folder outside any git project.)
    if ((await git(['rev-parse', '--git-dir'], { cwd: dir, allowFail: true })).code !== 0) {
      assert.equal((await linkedCheckout(dir)).missing, true);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a branch's card says which branch of the other project it used, and when that is out of step", () => {
  const base = { path: '/work/bike-fit', name: 'bike-fit', branch: 'fix-saddle-search', defaultBranch: 'main', newCommits: 0, unmerged: false };
  let t = depText({ ...base, state: 'ok' }, { branch: 'feature/a', project: 'cyclist' });
  assert.equal(t.label, 'bike-fit: fix-saddle-search');
  assert.equal(t.note, null);
  assert.equal(t.warn, false);
  assert.match(t.title, /own copy of bike-fit/);

  t = depText({ ...base, state: 'moved', newCommits: 2 });
  assert.equal(t.note, '2 new commits since');
  assert.equal(t.warn, true);
  t = depText({ ...base, state: 'merged' });
  assert.equal(t.note, "in bike-fit's main now");
  assert.equal(t.warn, false);
  assert.equal(depText({ ...base, state: 'gone' }).note, 'branch removed');
  assert.equal(depText({ ...base, state: 'in-use' }).note, null);
  assert.match(depText({ ...base, state: 'ok', created: true, from: 'main' }, { branch: 'feature/a' }).title, /made a new branch of bike-fit, fix-saddle-search \(from main\)/);
  assert.match(depText({ ...base, state: 'ok', unmerged: true }, { project: 'cyclist' }).title, /bring both in together/);
  assert.equal(t.done, false);
});

test("a branch already in this project's main line: no note or warning about the other project, and a faded line", () => {
  const base = { path: '/work/bike-fit', name: 'bike-fit', branch: 'fix-saddle-search', defaultBranch: 'main', newCommits: 0, unmerged: false, mainLine: false, finished: true };
  const opts = { branch: 'feature/a', project: 'cyclist' };
  for (const state of ['ok', 'moved', 'merged', 'gone', 'missing']) {
    const t = depText({ ...base, state, newCommits: state === 'moved' ? 3 : 0 }, opts);
    assert.equal(t.note, null, state);
    assert.equal(t.warn, false, state);
    assert.equal(t.done, true, state);
    assert.doesNotMatch(t.title, /new changes? since|may not fit/, state);
    assert.match(t.title, /feature\/a is in cyclist's main line now, so its work with bike-fit is finished/, state);
  }
  // Worked straight on the other project's main line: just as quiet.
  const onMain = depText({ ...base, branch: 'main', mainLine: true, state: 'moved', newCommits: 3 }, opts);
  assert.deepEqual([onMain.note, onMain.warn, onMain.done], [null, false, true]);
  assert.doesNotMatch(onMain.title, /new changes/);
  // Changes Claude left unsaved: said in the hover text only.
  const left = depText({ ...base, state: 'ok', unsavedIn: '/tmp/copy' }, opts);
  assert.deepEqual([left.note, left.warn], [null, false]);
  assert.match(left.title, /still in \/tmp\/copy/);
  // Claude is working on it again: not finished any more.
  assert.equal(depText({ ...base, state: 'in-use' }, opts).done, false);
});

test("an open branch that used the other project's main line: its moving on is said calmly, not as a warning", () => {
  const base = { path: '/work/bike-fit', name: 'bike-fit', branch: 'main', defaultBranch: 'main', newCommits: 0, unmerged: false, mainLine: true, finished: false };
  const opts = { branch: 'feature/a', project: 'cyclist' };
  let t = depText({ ...base, state: 'moved', newCommits: 3 }, opts);
  assert.equal(t.note, null);
  assert.equal(t.warn, false);
  assert.equal(t.done, false);
  assert.match(t.title, /bike-fit's main line has 3 new commits since Claude worked with it\./);
  assert.match(t.title, /used bike-fit's main line \(main\)/);
  assert.match(depText({ ...base, state: 'moved', newCommits: 1 }, opts).title, /has 1 new commit since/);
  // Known as the main line from its name too (older answers from the server have no `mainLine`).
  const { mainLine, ...older } = base;
  assert.equal(depText({ ...older, state: 'moved', newCommits: 2 }, opts).warn, false);
  // A branch Claude made or picked for the work: the warning stays as it was.
  t = depText({ ...base, branch: 'fix-saddle-search', mainLine: false, created: true, state: 'moved', newCommits: 3 }, opts);
  assert.equal(t.note, '3 new commits since');
  assert.equal(t.warn, true);
  assert.match(t.title, /fix-saddle-search has 3 new commits since Claude last worked with it, so feature\/a may not fit/);
  t = depText({ ...base, branch: 'fix-saddle-search', mainLine: false, state: 'moved', newCommits: 2 }, opts);
  assert.deepEqual([t.note, t.warn], ['2 new commits since', true]);
  // Other troubles with the main line still show as before.
  assert.deepEqual([depText({ ...base, state: 'missing' }, opts).warn, depText({ ...base, state: 'ok', unsavedIn: '/tmp/x' }, opts).warn], [true, true]);
});

test('merging into the main line warns when the other project branch is not in its main line yet', () => {
  const depStatus = {
    'feature/a': [{ name: 'bike-fit', branch: 'fix', defaultBranch: 'main', unmerged: true, state: 'ok' }],
    'feature/b': [{ name: 'bike-fit', branch: 'main', defaultBranch: 'main', unmerged: false, state: 'moved' }],
    'feature/c': [{ name: 'bike-fit', branch: 'old', defaultBranch: 'main', unmerged: true, state: 'gone' }],
  };
  const w = depMergeWarnings('feature/a', 'main', { depStatus, defaultBranch: 'main' });
  assert.equal(w.length, 1);
  assert.match(w[0], /feature\/a uses bike-fit's branch fix, which isn't in bike-fit's main yet/);
  assert.deepEqual(depMergeWarnings('feature/a', 'feature/x', { depStatus, defaultBranch: 'main' }), [], 'only into the main line');
  assert.deepEqual(depMergeWarnings('feature/b', 'main', { depStatus, defaultBranch: 'main' }), []);
  assert.deepEqual(depMergeWarnings('feature/c', 'main', { depStatus, defaultBranch: 'main' }), []);
  assert.deepEqual(depMergeWarnings('nothing', 'main', { defaultBranch: 'main' }), []);
});

test("using another project's main line gets no chip, unless something there needs a look", () => {
  const plain = { path: '/work/cyclist', name: 'cyclist', branch: 'main', defaultBranch: 'main', mainLine: true, state: 'moved', newCommits: 3 };
  const fix = { path: '/work/cyclist', name: 'cyclist', branch: 'fix', defaultBranch: 'main', mainLine: false, state: 'ok', unmerged: true };
  const leftUnsaved = { ...plain, state: 'ok', unsavedIn: '/data/deps/feature_c/cyclist' };
  const touched = { ...plain, state: 'ok', touchedOwn: 2 };
  assert.equal(depChipShows(plain), false, 'the main line moving on is normal');
  assert.equal(depChipShows(fix), true, "the other project's branch isn't merged there yet: the two go in together");
  assert.equal(depChipShows(leftUnsaved), true, 'unsaved changes left: a warning');
  assert.equal(depChipShows(touched), true, "Claude's commands touched its own folder: a notice");
  const state = { repo: { name: 'app' }, depStatus: { 'feature/a': [plain], 'feature/b': [fix], 'feature/c': [leftUnsaved] } };
  assert.deepEqual(depChips('feature/a', state), []);
  assert.deepEqual(depChips('feature/b', state).map((c) => c.label), ['⇄ cyclist: fix']);
  assert.deepEqual(depChips('nothing', state), []);
  // The side panel still says which version was used.
  assert.match(depText({ ...plain, state: 'ok', sha: 'abcdef1234567' }, { branch: 'feature/a' }).title, /used cyclist's main line \(main\), as it was at version abcdef1/);
});

test("a chip shows while the other project's branch isn't merged there yet, or when its words warn", () => {
  const fix = { path: '/w/bike', name: 'bike-fit', branch: 'feature/x', defaultBranch: 'main', mainLine: false, state: 'ok', unmerged: true };
  assert.equal(depChipShows(fix), true);
  // Merged into bike-fit's main line since, this branch not yet: nothing left to act on there.
  assert.equal(depChipShows({ ...fix, state: 'merged', unmerged: false }), false);
  // Moved on, removed, missing: warnings, so the chip shows (and looks like a warning).
  for (const st of ['moved', 'gone', 'missing']) {
    const dep = { ...fix, state: st, newCommits: 2, unmerged: st === 'moved' };
    assert.equal(depChipShows(dep), true, st);
    const [chip] = depChips('feature/a', { depStatus: { 'feature/a': [dep] } });
    assert.equal(chip.warn, true, st);
    assert.match(chip.label, /^⚠ bike-fit: feature\/x$/);
  }
  const [calm] = depChips('feature/a', { depStatus: { 'feature/a': [fix] } });
  assert.equal(calm.warn, false);
  assert.equal(calm.label, '⇄ bike-fit: feature/x');
});

test('a chip goes once this branch is finished and the other side is merged or was its main line', () => {
  const fix = { path: '/w/bike', name: 'bike-fit', branch: 'feature/x', defaultBranch: 'main', mainLine: false, state: 'ok', unmerged: true, finished: true };
  // Finished here, theirs still to go in: still something to do there.
  assert.equal(depChipShows(fix), true);
  const [chip] = depChips('feature/a', { depStatus: { 'feature/a': [fix] } });
  assert.deepEqual([chip.warn, chip.done], [false, true]);
  // Finished here and merged there: gone.
  assert.equal(depChipShows({ ...fix, state: 'merged', unmerged: false }), false);
  // Finished here and it used their main line, even one that moved on or with notices: gone.
  const main = { path: '/w/bike', name: 'bike-fit', branch: 'main', defaultBranch: 'main', mainLine: true, finished: true };
  assert.equal(depChipShows({ ...main, state: 'moved', newCommits: 4 }), false);
  assert.equal(depChipShows({ ...main, state: 'ok', unsavedIn: '/tmp/x', touchedOwn: 1 }), false);
  // Finished here, theirs removed since: nothing left to act on.
  assert.equal(depChipShows({ ...fix, state: 'gone' }), false);
  // While Claude works with it, the branch isn't counted as finished.
  assert.equal(depChipShows({ ...main, state: 'in-use', unmerged: false }), false);
  assert.equal(depChipShows({ ...fix, state: 'in-use' }), true);
});

test("a chip's hover text is depText's, in that project's colour, and opens the same menu", () => {
  const fix = { path: '/w/maps', name: 'maps', branch: 'feature/x', defaultBranch: 'main', mainLine: false, state: 'moved', newCommits: 3, unmerged: true };
  const state = { repo: { name: 'app' }, links: [{ path: '/w/bike' }, { path: '/w/maps', openId: 'maps-1' }], depStatus: { 'feature/a': [fix] } };
  const [chip] = depChips('feature/a', state);
  assert.ok(chip.title.startsWith(depText(fix, { branch: 'feature/a', project: 'app' }).title));
  assert.match(chip.title, /Click to look at maps, or to say feature\/a doesn't use it/);
  assert.equal(chip.colour, 2);
  assert.equal(chip.openId, 'maps-1');
  assert.equal(chip.note, '3 new commits since');
  assert.equal(chip.dep, fix);
  assert.deepEqual(depChoices(chip.dep, { branch: chip.branch }).choices.map((c) => c.id), ['branch', 'project', 'hide', 'unuse']);
});

test('several chips fold into one with a count when they would take too much room', () => {
  const chip = (name, warn = false) => ({ key: `b\u0000${name}`, branch: 'b', label: `⇄ ${name}: feature/x`, colour: 1, warn, title: 't' });
  const one = chipRow([chip('bike-fit')]);
  assert.equal(one.chips.length, 1);
  assert.equal(one.width, chipWidth('⇄ bike-fit: feature/x'));
  const two = chipRow([chip('bike-fit'), chip('maps')]);
  assert.deepEqual(two.chips.map((c) => c.x), [0, chipWidth('⇄ bike-fit: feature/x') + 6]);
  assert.ok(two.width <= CHIP_ROW_MAX);
  // On a phone the same two don't fit: one chip with a count, a warning when one of them is.
  const folded = chipRow([chip('bike-fit'), chip('maps', true)], { max: CHIP_ROW_MAX_PHONE });
  assert.equal(folded.chips.length, 1);
  assert.equal(folded.chips[0].collapsed, true);
  assert.equal(folded.chips[0].label, '⚠ 2 linked branches');
  assert.equal(folded.chips[0].warn, true);
  assert.equal(folded.chips[0].chips.length, 2);
  assert.match(folded.chips[0].title, /bike-fit: feature\/x\nmaps: feature\/x\nClick to pick one/);
  // Even a lone long chip stays a chip of its own.
  assert.equal(chipRow([chip('x'.repeat(80))], { max: CHIP_ROW_MAX_PHONE }).chips[0].collapsed, undefined);
  assert.deepEqual(chipRow([]), { chips: [], width: 0 });
});

test('the layout leaves room for the chips after a branch name', () => {
  const state = { defaultBranch: 'main', commitCounts: {} };
  const bare = labelWidth('feature/a', false, state, { nameRow: true });
  const row = chipRow([{ key: 'k', branch: 'feature/a', label: '⇄ bike-fit: feature/x', colour: 1 }]);
  assert.equal(labelWidth('feature/a', false, state, { nameRow: true, chips: row.width }), bare + 10 + row.width);
  assert.ok(labelWidth('feature/a', false, state, { chips: row.width }) >= bare + row.width, 'the whole label too');
});

test('clicking a chip offers to look at that project or its branch, or to say this branch does not use it', () => {
  const dep = { path: '/work/bike-fit', name: 'bike-fit', branch: 'fix-saddle', state: 'current' };
  const menu = depChoices(dep, { branch: 'feature/a', openId: 'bike-1' });
  assert.match(menu.heading, /feature\/a used bike-fit's branch fix-saddle/);
  assert.deepEqual(menu.choices.map((c) => c.id), ['branch', 'project', 'hide', 'unuse']);
  assert.match(menu.choices[2].hint, /back on in Settings/);
  assert.match(menu.choices[0].label, /Look at fix-saddle in bike-fit/);
  assert.match(menu.choices[3].label, /feature\/a doesn't use bike-fit/);
  assert.match(depChoices(dep, { branch: 'feature/a' }).choices[1].hint, /in Branch Space/, 'not open yet: it is opened');
  assert.deepEqual(depChoices({ ...dep, state: 'gone' }, { branch: 'b' }).choices.map((c) => c.id), ['project', 'hide', 'unuse']);
  assert.deepEqual(depChoices({ ...dep, state: 'missing' }, { branch: 'b' }).choices.map((c) => c.id), ['hide', 'unuse']);
  assert.deepEqual(depChoices({ ...dep, state: 'in-use' }, { branch: 'b' }).choices.map((c) => c.id), ['branch', 'project', 'hide'], 'not while Claude uses it');
});

test("another project's page can be opened on one of its branches", () => {
  const page = branchPage('/p/bike-1/', 'feature/fix saddle');
  assert.equal(page, '/p/bike-1/?branch=feature%2Ffix%20saddle');
  assert.equal(branchToShow(page.slice(page.indexOf('?'))), 'feature/fix saddle');
  assert.equal(branchToShow(''), null);
});

test('each linked project gets its own colour, the same on every branch, in the order they were linked', () => {
  const links = [{ path: '/w/bike' }, { path: '/w/maps' }, { path: '/w/shop' }];
  assert.equal(depColour('/w/bike', links), 1);
  assert.equal(depColour('/w/maps', links), 2);
  assert.equal(depColour('/w/shop', links), 3);
  // A project no longer in the list still gets a colour of its own, after the listed ones.
  const seen = ['/w/maps', '/w/old', '/w/bike', '/w/older', '/w/old'];
  assert.equal(depColour('/w/old', links, seen), 4);
  assert.equal(depColour('/w/older', links, seen), 5);
  // More projects than colours: they take turns.
  const many = Array.from({ length: DEP_COLOURS + 1 }, (_, i) => ({ path: `/w/p${i}` }));
  assert.equal(depColour(`/w/p${DEP_COLOURS}`, many), 1);
  assert.equal(depColour('/w/x', undefined), 1);
});

test('every colour a linked project can get is defined in the page styles', async () => {
  const css = await import('node:fs').then((fs) => fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8'));
  for (let i = 1; i <= DEP_COLOURS; i++) {
    assert.match(css, new RegExp(`--c-dep-${i}:`));
    assert.match(css, new RegExp(`--c-dep-${i}-text:`));
  }
  assert.match(css, /\.dep-chip rect \{[^}]*stroke: var\(--dep,/);
  assert.match(css, /\.dep-chip\.warn rect \{[^}]*stroke: var\(--c-link-warn\)/);
  assert.doesNotMatch(css, /\.link-line|\.run-line/, 'the lines from space are gone');
});

test("the new-task form and the branch's card say when the other project's own folder had unsaved edits", () => {
  const lib = { name: 'lib', open: 'main', unsaved: 3 };
  assert.equal(unsavedForChoice(lib, { branch: 'main' }), 3);
  assert.equal(unsavedForChoice(lib, { create: true, from: 'main' }), 3);
  assert.equal(unsavedForChoice(lib, { branch: 'fix' }), 0);
  assert.equal(unsavedForChoice(lib, { skip: true }), 0);
  assert.equal(unsavedForChoice({ ...lib, unsaved: 0 }, { branch: 'main' }), 0);
  assert.equal(unsavedForChoice({ ...lib, open: null }, { branch: 'main' }), 0);
  assert.equal(
    unsavedNotice('lib', 1),
    "lib has changes that aren't saved yet (1 file). Claude won't see them: save them in lib first if this task needs them.",
  );
  const t = depText({ name: 'lib', branch: 'main', state: 'ok', ownUnsaved: 2 }, { branch: 'feature/a' });
  assert.equal(t.notice, "lib had changes that weren't saved yet (2 files) when Claude started, so Claude didn't see them.");
  assert.match(t.title, /weren't saved yet/);
  assert.equal(depText({ name: 'lib', branch: 'main', state: 'ok' }).notice, null);
  for (const words of [unsavedNotice('lib', 2), t.notice]) assert.doesNotMatch(words, /commit|stash|worktree|HEAD/i);
});

test('chips for linked projects are shown unless turned off', () => {
  assert.equal(loadShowDepChips('bike-1'), true);
});

test('a branch made for another project says what for, and reminds that the two go in together', () => {
  const mark = { path: '/work/bike-fit', name: 'bike-fit', branch: 'fix-saddle', task: 'Fix the saddle height', state: 'ok', merged: false, defaultBranch: 'main' };
  let t = madeForText(mark, { branch: 'fix-saddle', project: 'cyclist' });
  assert.equal(t.label, 'bike-fit · fix-saddle');
  assert.equal(t.warn, false);
  assert.match(t.title, /Claude made fix-saddle while working on bike-fit's branch fix-saddle: “Fix the saddle height”/);
  assert.match(t.title, /The two go in together/);
  // bike-fit's branch went in first: this one should follow.
  t = madeForText({ ...mark, merged: true }, { branch: 'fix-saddle', project: 'cyclist' });
  assert.equal(t.warn, true);
  assert.match(t.note, /merge this too/);
  // Both in: nothing to do.
  t = madeForText({ ...mark, merged: true }, { branch: 'fix-saddle', project: 'cyclist', merged: true });
  assert.equal(t.warn, false);
  assert.equal(t.note, "in bike-fit's main");
  assert.equal(madeForText({ ...mark, state: 'gone' }).note, 'fix-saddle removed in bike-fit');

  const madeFor = { 'fix-saddle': mark };
  assert.match(madeForMergeWarnings('fix-saddle', 'main', { madeFor, defaultBranch: 'main' })[0], /made for bike-fit's branch fix-saddle, which isn't in bike-fit's main yet/);
  assert.deepEqual(madeForMergeWarnings('fix-saddle', 'other', { madeFor, defaultBranch: 'main' }), []);
  assert.deepEqual(madeForMergeWarnings('fix-saddle', 'main', { madeFor: { 'fix-saddle': { ...mark, merged: true } }, defaultBranch: 'main' }), []);
  assert.deepEqual(madeForMergeWarnings('nothing', 'main', { madeFor, defaultBranch: 'main' }), []);
});

test('a branch made for another project gets its own chip, with a menu to look at that branch', () => {
  const mark = { path: '/work/bike-fit', name: 'bike-fit', branch: 'fix-saddle', task: 'x', state: 'ok', merged: false, defaultBranch: 'main', openId: 'bike-1' };
  const [chip] = depChips('fix-saddle', { repo: { name: 'cyclist' }, madeFor: { 'fix-saddle': mark } });
  assert.equal(chip.dep.madeFor, true);
  assert.equal(chip.label, 'made for bike-fit: fix-saddle');
  assert.equal(chip.openId, 'bike-1');
  assert.ok(chip.title.startsWith(madeForText(mark, { branch: 'fix-saddle', project: 'cyclist' }).title));
  const menu = depChoices(chip.dep, { branch: 'fix-saddle' });
  assert.equal(menu.heading, "fix-saddle was made for bike-fit's branch fix-saddle");
  assert.deepEqual(menu.choices.map((c) => c.id), ['branch', 'project', 'hide'], 'no "doesn\'t use it" for a made-for chip');
  assert.equal(madeForText({ ...mark, merged: true }, { merged: true }).done, true);
  // bike-fit's branch went in first: the chip warns.
  const [warn] = depChips('fix-saddle', { madeFor: { 'fix-saddle': { ...mark, merged: true } } });
  assert.deepEqual([warn.warn, warn.label], [true, '⚠ made for bike-fit: fix-saddle']);
});

test("a made-for chip goes once both branches are in their main lines; the side panel still says what it was for", () => {
  const mark = { path: '/work/bike-fit', name: 'bike-fit', branch: 'fix-saddle', task: 'x', state: 'ok', merged: false, defaultBranch: 'main' };
  const count = (m, vsDefault = {}) => depChips('fix-saddle', { madeFor: { 'fix-saddle': m }, vsDefault }).length;
  assert.equal(count(mark), 1, 'neither in yet');
  assert.equal(count({ ...mark, merged: true }), 1, 'theirs in, this one not: still worth a chip (it warns)');
  assert.equal(count({ ...mark, finishedHere: true }), 1, 'this one in, theirs not');
  assert.equal(count({ ...mark, merged: true, finishedHere: true }), 0, 'both in: no chip');
  assert.equal(count({ ...mark, merged: true }, { 'fix-saddle': { status: 'merged' } }), 0);
  assert.equal(withMadeFor({}, { 'fix-saddle': { ...mark, merged: true } }, { mergedHere: (b) => b === 'fix-saddle' })['fix-saddle'], undefined);
  // The server's "finished here" (e.g. a PR accepted on GitHub) counts like a merge seen on the page.
  const t = madeForText({ ...mark, merged: true, finishedHere: true });
  assert.deepEqual([t.warn, t.done], [false, true]);
});

test("a branch whose tags name a project that two projects on this computer are called says so", () => {
  const t = madeForText({ path: null, name: 'app', branch: 'fix', task: '', state: 'unknown', several: true, merged: false });
  assert.match(t.title, /More than one project on this computer is called app/);
  assert.doesNotMatch(t.title, /There is no project called/);
});
