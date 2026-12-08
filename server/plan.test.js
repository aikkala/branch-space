// Run with: npm test — Claude's plan for a job (its checklist of steps) and the progress bar made from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs, systemPrompt } from './jobs.js';
import { parsePlan, planText, planPath, readPlanIfChanged, restorePlan, planPrompt, MAX_STEPS } from './plan.js';
import { planProgress, planCount, workingText } from '../web/src/planProgress.js';

test('a checklist becomes the plan: ticked steps are done, other lines are ignored', () => {
  const plan = parsePlan('# Plan\n\nSome words first.\n- [x] Look around\n- [X] Write the code\n* [ ] Add tests\n1. [ ] Commit\n- not a step\n');
  assert.deepEqual(plan, {
    steps: [
      { text: 'Look around', done: true },
      { text: 'Write the code', done: true },
      { text: 'Add tests', done: false },
      { text: 'Commit', done: false },
    ],
    done: 2,
    total: 4,
  });
  assert.equal(parsePlan('no steps here'), null);
  assert.equal(parsePlan(''), null);
  const many = Array.from({ length: 50 }, (_, i) => `- [ ] step ${i}`).join('\n');
  assert.equal(parsePlan(many).total, MAX_STEPS);
  // Written back, it reads the same.
  assert.deepEqual(parsePlan(planText(plan)), plan);
});

test('the plan file is read again only when it changed, and put back when work carries on in a new folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-plan-'));
  try {
    assert.equal(readPlanIfChanged(dir, null), null); // no plan yet
    assert.equal(restorePlan(dir, { steps: [{ text: 'One', done: true }, { text: 'Two', done: false }] }), true);
    const first = readPlanIfChanged(dir, null);
    assert.equal(first.plan.done, 1);
    assert.equal(first.plan.total, 2);
    assert.equal(readPlanIfChanged(dir, first.mtimeMs), null); // unchanged
    // A plan already there is kept.
    assert.equal(restorePlan(dir, { steps: [{ text: 'Other', done: false }] }), false);
    assert.match(fs.readFileSync(planPath(dir), 'utf8'), /One/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every job is told to keep its plan as a checklist', () => {
  const prompt = systemPrompt({ branch: 'b', base: 'main', kind: 'task', prompt: 'x' });
  assert.ok(prompt.includes(planPrompt().join('\n')));
  assert.match(prompt, /\.branch-space-run\/plan\.md/);
  const clash = systemPrompt({ branch: 'b', base: 'main', kind: 'resolve', mergeSource: 'main', prompt: 'x' });
  assert.match(clash, /plan\.md/);
});

test('the page shows how far along the plan is', () => {
  assert.equal(planProgress({}), null);
  assert.equal(planProgress({ plan: { steps: [] } }), null);
  const job = { activity: 'Edit: web/src/App.jsx', plan: { steps: [{ text: 'Look', done: true }, { text: 'Build', done: false }, { text: 'Test', done: false }] } };
  const p = planProgress(job);
  assert.equal(p.done, 1);
  assert.equal(p.total, 3);
  assert.equal(p.current, 'Build');
  assert.equal(p.label, '1 of 3 steps done');
  assert.ok(Math.abs(p.fraction - 1 / 3) < 1e-9);
  assert.equal(planCount(job), '1/3');
  assert.equal(workingText(job), 'Claude working · 1/3 · Edit: web/src/App.jsx');
  assert.equal(workingText({ activity: 'Reading' }), 'Claude working · Reading');
  // The text under the name never grows past the room kept for it.
  assert.equal(workingText({ ...job, activity: 'x'.repeat(100) }).length, 'Claude working · '.length + 48);
  const all = planProgress({ plan: { steps: [{ text: 'A', done: true }] } });
  assert.equal(all.label, 'The one step is done');
  assert.equal(planProgress({ plan: { steps: [{ text: 'A', done: false }] } }).label, '0 of 1 step done');
  assert.equal(all.current, null);
});

/** A stand-in for Claude: writes a plan of three steps, ticks off two, and (with the file `ask`) stops to ask. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
echo "$*" >> "${dir}/args.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ ! -e .branch-space-run/plan.md ]; then
  mkdir -p .branch-space-run
  printf -- '- [ ] Look around\\n- [ ] Build it\\n- [ ] Test it\\n' > .branch-space-run/plan.md
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Planned"}]}}'
  sleep 0.05
  printf -- '- [x] Look around\\n- [x] Build it\\n- [ ] Test it\\n' > .branch-space-run/plan.md
  echo work > work.txt
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Built"}]}}'
else
  cp .branch-space-run/plan.md "${dir}/restored.md"
  sed -i 's/\\[ \\]/[x]/' .branch-space-run/plan.md
  echo more > more.txt
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Tested"}]}}'
fi
if [ -e "${dir}/ask" ]; then
  rm "${dir}/ask"
  printf '%s\\n' '{"type":"result","result":"Half done.\\n\\nQUESTION: Blue or green?"}'
  exit 0
fi
echo '{"type":"result","result":"All done"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

function ended(jobs, branch) {
  return new Promise((resolve) => {
    const on = (job) => {
      if (job.branch === branch && job.status !== 'running') {
        jobs.off('job', on);
        resolve(job);
      }
    };
    jobs.on('job', on);
  });
}

test('a job keeps the plan Claude ticked off, and carries it on after a question', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-plan-job-'));
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir);
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    await git(['config', 'user.name', 'T'], { cwd: repoDir });
    await git(['config', 'user.email', 't@example.com'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    const jobs = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'ask'), '');

    const plans = [];
    jobs.on('job', (j) => j.plan && plans.push(`${j.plan.done}/${j.plan.total}`));
    let done = ended(jobs, 'feature/x');
    await jobs.start({ branch: 'feature/x', base: 'main', prompt: 'Do x' });
    const first = await done;
    assert.equal(first.status, 'question');
    assert.deepEqual(first.plan.steps.map((s) => s.done), [true, true, false]);
    assert.equal(first.plan.done, 2);
    assert.ok(plans.includes('2/3'), `the page heard of the progress: ${plans.join(', ')}`);
    assert.equal(first.planSeen, undefined, 'not kept in the saved record');
    const saved = JSON.parse(fs.readFileSync(jobs.file, 'utf8'));
    assert.equal(saved[0].plan.done, 2);
    assert.equal('planSeen' in saved[0], false);

    // Answered: the plan is put back in the new folder and Claude ticks off the rest.
    done = ended(jobs, 'feature/x');
    await jobs.answer({ branch: 'feature/x', answer: 'Blue' });
    const second = await done;
    assert.equal(second.status, 'done');
    assert.match(fs.readFileSync(path.join(dir, 'restored.md'), 'utf8'), /- \[x\] Build it\n- \[ \] Test it/);
    assert.equal(second.plan.done, 3);
    assert.equal(planProgress(second).label, 'All 3 steps done');
    // The plan file is never committed.
    const files = (await git(['ls-tree', '-r', '--name-only', 'feature/x'], { cwd: repoDir })).stdout;
    assert.doesNotMatch(files, /plan\.md/);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
