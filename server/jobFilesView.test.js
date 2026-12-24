// Run with: npm test
// "Also delete files" on the page (web/src/jobFiles.js and RemoveTab.jsx): what starts ticked, the totals, and the plain
// words for who else was at work, what is left out, jobs without a record, and how it went.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  commandWords, jobWords, keptWords, leftOutWords, notRecorded, nothingToDelete, othersAtWork, removedWords, removeLabel, startTicked, tickAll, ticked,
} from '../web/src/jobFiles.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const file = (key, size) => ({ key, path: key, size, run: 1, folder: 0 });
const quiet = { jobs: [], claude: false };
const offer = (over = {}) => ({ made: [], appeared: [], folders: [], leftOut: { changed: 0, tracked: 0 }, runs: [{ n: 1, why: null, others: quiet, unwatched: false }], bin: null, ...over });

test('only what the job was seen writing starts ticked; each tick counts in the total', () => {
  const o = offer({ made: [file('a', 10), file('b', 20)], appeared: [file('c', 5)] });
  let on = startTicked(o);
  assert.deepEqual([...on], ['a', 'b']);
  assert.deepEqual(ticked([...o.made, ...o.appeared], on), { n: 2, bytes: 30 });
  on = tickAll(on, o.appeared, true);
  on = tickAll(on, [o.made[1]], false);
  assert.deepEqual(ticked([...o.made, ...o.appeared], on), { n: 2, bytes: 15 });
  assert.equal(removeLabel(0), 'Remove tab');
  assert.equal(removeLabel(1), 'Remove tab and delete 1 file');
  assert.equal(nothingToDelete(o), null, 'there are files, so the tick is offered');
});

test('it says who else was at work in the folder, and during which run', () => {
  const jobs = (...list) => ({ jobs: list, claude: false });
  assert.deepEqual(othersAtWork(offer()), []);
  assert.deepEqual(othersAtWork(offer({ runs: [{ n: 1, why: null, others: { jobs: [], claude: true } }] })), ['Claude was working in the same folder while this job ran, so look twice at which files are whose.']);
  assert.deepEqual(othersAtWork(offer({ runs: [{ n: 1, why: null, others: quiet }, { n: 2, why: null, others: { jobs: ['npm test'], claude: true } }] })), ['Another job (“npm test”) and Claude were working in the same folder during run 2, so look twice at which files are whose.']);
  assert.match(othersAtWork(offer({ runs: [{ n: 1, why: null, others: jobs('a', 'b') }] }))[0], /^Other jobs \(“a” and “b”\) were working/);
  assert.match(othersAtWork(offer({ runs: [{ n: 1, why: null, others: jobs('a', 'b', 'c') }] }))[0], /^3 other jobs \(“a” and “b”, …\) were working/);
});

test('runs whose files can\'t be offered say why; a job from before just gets a short note', () => {
  const runs = (...whys) => offer({ runs: whys.map((why, i) => ({ n: i + 1, why, others: quiet })) });
  assert.equal(nothingToDelete(runs('old')), 'This job ran before Branch Space kept track of the files jobs make, so only the tab can be removed. Any files it made stay where they are.');
  assert.equal(nothingToDelete(runs('old', 'old')), 'These runs ran before Branch Space kept track of the files jobs make, so only the tab can be removed. Any files they made stay where they are.');
  assert.equal(nothingToDelete(runs('big')), 'It ran in a folder with too many files to compare before and after, so no files of it can be offered.');
  assert.deepEqual(notRecorded(runs('old', null, 'missing', 'old')), [
    'Runs 1 and 4 ran before Branch Space kept track of the files jobs make, so no files of theirs can be offered.',
    'Run 3 has no complete record (Branch Space may have stopped before it was saved), so no files of that run can be offered.',
  ]);
  for (const why of ['slow', 'many', 'birth', 'gone', 'error', 'something new']) assert.match(notRecorded(runs(why))[0], /^It (ran|left) .+, so no files of it can be offered\.$/);
  assert.match(nothingToDelete(offer()), /^Files in the project stay as they are: Branch Space found no new files from this job/);
  assert.equal(nothingToDelete(null), null, 'not known yet');
  const left = offer({ leftOut: { changed: 1, tracked: 2 } });
  assert.equal(leftOutWords(left), 'Left out: 1 file that changed after the run that made it, and 2 files that are tracked by git.');
  assert.equal(nothingToDelete(left), leftOutWords(left));
  assert.equal(leftOutWords(offer()), null);
});

test('afterwards it says what went to the bin, what stayed and why, and what became of the tab', () => {
  const all = removedWords({ moved: [{ path: 'a', size: 1500 }], kept: [], gone: 0, removed: ['t'] });
  assert.equal(all.title, 'Tab removed');
  assert.match(all.moved, /^1 file, 1\.5 KB, moved to your computer's bin\. You can take it back[^]*freed only when you empty the bin\.$/);
  assert.deepEqual([all.kept, all.gone, all.tab], [null, null, null]);
  const some = removedWords({ moved: [], kept: [{ path: 'b', why: 'changed' }, { path: 'c', why: 'locked' }], gone: 1, removed: [] });
  assert.deepEqual(some, { title: 'Some files couldn\'t be deleted', moved: null, gone: '1 file wasn\'t there any more.', kept: '2 files were left where they are:', tab: 'The tab is kept, so you can try again.' });
  assert.match(removedWords({ moved: [{ path: 'a', size: 1 }], kept: [], gone: 0, removed: [] }).tab, /opened again meanwhile/);
  for (const why of ['changed', 'tracked', 'unsure', 'link', 'busy', 'locked', 'refused']) assert.ok(keptWords(why).length > 10 && !/saved version|undefined/.test(keptWords(why)), why);
});

test('"Remove" opens a window in the app\'s style, with "Also delete files" unticked; "Remove all" says files stay', () => {
  const panel = read('Console.jsx');
  const dialog = read('RemoveTab.jsx');
  assert.match(panel, /createPortal\(<RemoveTabDialog/);
  assert.doesNotMatch(panel, /confirm\('Remove this tab/);
  assert.match(panel, /createPortal\(\s*<RemoveAllTabsDialog/, '"Remove all" asks in the app\'s own window');
  assert.doesNotMatch(panel, /window\.confirm/);
  assert.match(dialog, /Files the jobs made in the project stay\./);
  assert.match(dialog, /api\('\/api\/console\/closed\/remove', \{\}\)/, 'Remove all never sends files');
  assert.match(dialog, /items\.map\(\(t\)/, 'lists the tabs about to go');
  assert.match(dialog, /<Modal /);
  assert.match(dialog, /useState\(false\);\n  const \[picked/, 'unticked to start with');
  for (const words of ['Made by this job', 'Appeared while it ran', 'freed only when you empty the bin']) assert.ok(dialog.includes(words), words);
  const css = read('styles.css');
  const own = css.slice(css.indexOf('.modal.remove-tab'), css.indexOf('/* A command\'s card once its job is in the Console'));
  assert.ok(own.length > 500);
  assert.doesNotMatch(own, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'colours only from the variables');
});

test('opened from a version\'s badge, the window talks about the command, not the tab or a job', () => {
  assert.equal(commandWords(removeLabel(0)), 'Remove command');
  assert.equal(commandWords(removeLabel(2)), 'Remove command and delete 2 files');
  assert.equal(commandWords('Tab removed'), 'Command removed');
  assert.equal(commandWords('The tab is kept, so you can try again.'), 'The command is kept, so you can try again.');
  assert.equal(commandWords('Made by this job'), 'Made by this command');
  assert.equal(commandWords('Another job was working in the same folder'), 'Another command was working in the same folder');
  const all = Object.values(removedWords({ moved: [], kept: [{ path: 'b', why: 'busy' }], gone: 0, removed: [] })).concat(keptWords('busy'), removedWords({ moved: [{ path: 'a', size: 1 }], kept: [], gone: 0, removed: [] }).tab);
  for (const text of all.filter(Boolean)) assert.doesNotMatch(commandWords(text), /\b(tab|job)s?\b/i, text);
  const dialog = read('RemoveTab.jsx');
  assert.match(dialog, /command \? 'Remove this job\?' : 'Remove this tab\?'/);
  assert.equal(jobWords('Tab removed'), 'Job removed');
  assert.equal(jobWords('Made by this job'), 'Made by this job');
  assert.doesNotMatch(dialog, /Remove this command|Command removed/);
  // (It says how many runs go in all, on every version, and how many ran on this one: see removeJobWords.)
  assert.match(dialog, /removeJobWords\(\{ n: tab\.n, total: runs, here \}\)/);
  assert.match(dialog, /'Remove this tab\?'/, 'from the Console it still says tab');
  assert.match(read('App.jsx'), /command: true/);
});
