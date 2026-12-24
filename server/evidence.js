import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { git } from './git.js';
import { branchSlug } from './branchFolder.js';
import { fileRole } from './codemap.js';
import { EVIDENCE_DIR } from './codespace.js';
import { safeFileName } from './attachments.js';
import { copiesEnv } from './deps.js';
import { envProcess } from './projectEnv.js';
import { packageWords } from './branchEnvs.js';
import { withVars } from './projectVars.js';
import { ownImports, importEnv } from './ownImports.js';
import { withDepEnv } from './runDepAdapters.js';
import { installInCopies, nodeLock, onPath } from './nodeInstall.js';

/**
 * Evidence: what shows that a branch's work does what was asked (see docs/evidence.md).
 *
 * While working on a task, Claude keeps a small evidence file in the branch, `.branch-space/evidence/<branch>.yaml`:
 * what counts as done, and its claims, each linked to the done-conditions it meets, the changes it accounts for and
 * its evidence (a test, a command to rerun, a table, a picture, a GIF, …). Pictures and other big outputs are kept
 * in Branch Space's own storage (the project's data folder, evidence/<branch>/), never in the branch.
 *
 * The review view's Evidence step (evidenceView) shows each claim with its evidence, marked "Claude says" or
 * "Branch Space checked". Branch Space's own checks (EvidenceChecks) run in fresh copies of the two commits: the
 * test files the branch added or changed, on the old code (with the new tests) and on the new, and the evidence
 * commands Claude wrote down. Done-conditions with no evidence are gaps; changed files no claim accounts for are
 * unexplained changes.
 */

export const KINDS = ['test', 'command', 'picture', 'gif', 'video', 'table', 'text', 'file', 'link'];
export const MAX_MANIFEST_BYTES = 200_000;
const MAX_CLAIMS = 100;
const MAX_ITEMS = 30;
const MAX_OUTPUT = 4000;
export const COMMAND_TIMEOUT_MS = 5 * 60_000;
export const SETUP_TIMEOUT_MS = 10 * 60_000;
const MAX_TEST_FILES = 40;
const MAX_COMMANDS = 30;
const KEEP_CHECKS = 40;
const LOCK_FILES = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock|Gemfile\.lock|composer\.lock|go\.sum|uv\.lock)$/;
const PICTURE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const VIDEO = /\.(mp4|webm|mov|ogv)$/i;

// A branch's name as a file name (the same as its job folder's): the shared rule in branchFolder.js.
export { branchSlug };

/** Where a branch's evidence file is in the project: `.branch-space/evidence/<branch>.yaml`. */
export const manifestPath = (branch) => `${EVIDENCE_DIR}/${branchSlug(branch)}.yaml`;

/** Branch Space's own storage for a branch's pictures, GIFs and other big outputs (outside the project). */
export const storeDir = (dataDir, branch) => path.join(dataDir, 'evidence', branchSlug(branch));

const str = (v, max = 2000) => {
  if (v == null) return null;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
};
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const strings = (v, max = 400) => list(v).map((x) => str(x, max)).filter(Boolean);

/**
 * `url` when it is a web address (http or https), else null: the evidence file comes from the branch (Claude, or the
 * author of a PR), and its link is shown in the review, where a `javascript:` address would run in Branch Space's page.
 */
export function webLink(url) {
  if (!url) return null;
  try {
    return /^https?:$/.test(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
}

/** One piece of evidence, cleaned up: { kind, what, command, expect, tests, file, table, text, url, result }. */
function cleanItem(raw) {
  if (typeof raw === 'string') raw = { kind: 'text', text: raw };
  if (!raw || typeof raw !== 'object') return null;
  let kind = str(raw.kind, 40)?.toLowerCase() ?? null;
  const file = str(raw.file ?? raw.picture ?? raw.image ?? raw.gif ?? raw.video, 400);
  const tests = strings(raw.test ?? raw.tests);
  const command = str(raw.command ?? raw.run, 2000);
  // (An address that isn't a web one stays readable, as text, but is never a link.)
  const rawUrl = str(raw.url, 1000);
  const url = webLink(rawUrl);
  if (!KINDS.includes(kind)) {
    kind = tests.length ? 'test' : file ? (VIDEO.test(file) ? 'video' : /\.gif$/i.test(file) ? 'gif' : PICTURE.test(file) ? 'picture' : 'file')
      : raw.table ? 'table' : raw.url ? 'link' : command ? 'command' : 'text';
  }
  const item = {
    kind,
    what: str(raw.what ?? raw.title ?? raw.caption, 300),
    command,
    expect: str(raw.expect, 400),
    tests,
    file,
    table: str(raw.table, 20_000),
    text: str(raw.text, 10_000) ?? (rawUrl && !url ? rawUrl : null),
    url,
    result: str(raw.result ?? raw.says, 2000),
  };
  return item.command || item.tests.length || item.file || item.table || item.text || item.url || item.result ? item : null;
}

/**
 * Read an evidence file's text: { done, tests: { run, setup } | null, claims: [{ text, done, files, workflows, evidence }],
 * error }. A claim's `workflow:` (one or a list) names the workflows in system.yaml it supports, by id or name.
 * Never throws: a file that can't be read gives { error } with nothing in it.
 */
export function parseManifest(text) {
  const empty = { done: [], tests: null, claims: [], error: null };
  if (String(text ?? '').length > MAX_MANIFEST_BYTES) return { ...empty, error: 'The evidence file is too big to read' };
  let data;
  try {
    data = YAML.parse(String(text ?? '')) ?? {};
  } catch (err) {
    return { ...empty, error: `The evidence file can't be read: ${String(err.message).split('\n')[0]}` };
  }
  if (typeof data !== 'object' || Array.isArray(data)) return { ...empty, error: 'The evidence file should have done: and claims: in it' };
  const done = strings(data.done, 600).slice(0, 50);
  const t = data.tests && typeof data.tests === 'object' ? data.tests : null;
  const tests = t && str(t.run, 1000) ? { run: str(t.run, 1000), setup: str(t.setup, 1000) } : null;
  const claims = list(data.claims).slice(0, MAX_CLAIMS).map((c) => {
    if (typeof c === 'string') c = { claim: c };
    if (!c || typeof c !== 'object') return null;
    const claimText = str(c.claim ?? c.text ?? c.what, 600);
    if (!claimText) return null;
    return {
      text: claimText,
      done: list(c.done).map((d) => (typeof d === 'number' ? d : str(d, 600))).filter((d) => d != null && d !== ''),
      files: strings(c.files ?? c.changes),
      workflows: strings(c.workflow ?? c.workflows),
      evidence: list(c.evidence).slice(0, MAX_ITEMS).map(cleanItem).filter(Boolean),
    };
  }).filter(Boolean);
  return { done, tests, claims, error: null };
}

/** The words of a sentence, for matching a claim's done-condition to the task's. */
const words = (s) => String(s).toLowerCase().replace(/[`*_"“”'’]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);

/** Which of `conditions` (texts) the text `text` names: its index, or -1. Exact, then contained, then most words shared. */
export function matchCondition(text, conditions) {
  const norm = (s) => words(s).join(' ');
  const t = norm(text);
  if (!t) return -1;
  let i = conditions.findIndex((c) => norm(c) === t);
  if (i >= 0) return i;
  i = conditions.findIndex((c) => norm(c).includes(t) || t.includes(norm(c)));
  if (i >= 0) return i;
  const tw = new Set(words(text));
  let best = -1;
  let bestScore = 0;
  conditions.forEach((c, j) => {
    const cw = new Set(words(c));
    const shared = [...cw].filter((w) => tw.has(w)).length;
    const score = shared / Math.max(1, Math.min(cw.size, tw.size));
    if (score > bestScore) {
      best = j;
      bestScore = score;
    }
  });
  return bestScore >= 0.6 ? best : -1;
}

/** A glob-ish pattern from a claim's `files:` (a path, a folder, `*` and `**`) as a test on a path. */
export function pathMatcher(pattern) {
  const p = String(pattern).trim().replace(/^\.\//, '');
  if (!p) return () => false;
  if (!/[*?]/.test(p)) {
    const dir = p.endsWith('/') ? p : `${p}/`;
    return (file) => file === p || file.startsWith(dir);
  }
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*' && p[i + 1] === '*') {
      re += '.*';
      i++;
      if (p[i + 1] === '/') i++;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const rx = new RegExp(`^${re}$`);
  return (file) => rx.test(file) || rx.test(path.posix.basename(file));
}

/** The evidence files a comparison added or changed (`from`..`to`), read at `to`: [{ path, ...parseManifest }]. */
export async function readManifests(repo, from, to) {
  if (!from || !to) return [];
  const { stdout } = await repo.run(['diff', '--name-only', '--no-renames', '--diff-filter=AM', from, to, '--', `${EVIDENCE_DIR}/`], { allowFail: true });
  const paths = stdout.split('\n').map((s) => s.trim()).filter((p) => /\.ya?ml$/i.test(p)).slice(0, 10);
  const out = [];
  for (const p of paths) {
    const r = await repo.run(['show', `${to}:${p}`], { allowFail: true });
    if (r.code === 0) out.push({ path: p, ...parseManifest(r.stdout) });
  }
  return out;
}

/** The files in a branch's evidence storage: [{ name, size }]. */
export function storedFiles(dataDir, branch) {
  if (!dataDir || !branch) return [];
  const dir = storeDir(dataDir, branch);
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => ({ name: d.name, size: fs.statSync(path.join(dir, d.name)).size }));
  } catch {
    return [];
  }
}

/** Where one stored evidence file is on disk, or null (only plain names inside the branch's storage). */
export function storedFile(dataDir, branch, name) {
  const clean = safeFileName(name);
  if (!name || clean !== String(name)) return null;
  const file = path.join(storeDir(dataDir, branch), clean);
  return fs.existsSync(file) ? file : null;
}

/** "picture" / "video" / "file" for how a stored or project file is shown. */
export const showAs = (name) => (PICTURE.test(name ?? '') ? 'picture' : VIDEO.test(name ?? '') ? 'video' : 'file');

/** The test files a comparison added or changed, from Code Space's changed files (`design`). */
export function changedTests(design) {
  const all = [...(design?.files ?? []), ...(design?.others ?? []).map((o) => ({ ...o, change: o.status === 'added' ? 'new' : o.status === 'removed' ? 'removed' : 'changed' }))];
  return all.filter((f) => f.change !== 'removed' && (f.role ?? fileRole(f.path)) === 'test').map((f) => f.path);
}

/** Every changed path of a comparison (`design` from reviewLayers), with whether it is new. */
function changedPaths(design) {
  const out = [];
  for (const f of design?.files ?? []) out.push({ path: f.path, change: f.change ?? 'changed' });
  for (const o of design?.others ?? []) out.push({ path: o.path, change: o.status === 'added' ? 'new' : o.status === 'removed' ? 'removed' : 'changed' });
  return out;
}

/**
 * What the review shows of a check (EvidenceChecks): how it is going or how it went, in plain words, with the
 * commands it reran and the end of what each said. Also what GET /api/evidence/check gives the page.
 */
export function checkInView(check) {
  if (!check) return null;
  return {
    status: check.status,
    auto: !!check.auto,
    startedAt: check.startedAt,
    endedAt: check.endedAt,
    error: check.error ?? null,
    note: check.note ?? null,
    step: check.step ?? null,
    summary: check.summary ?? null,
    testCommand: check.testCommand ?? null,
    ranWith: check.ranWith ?? null,
    commands: (check.commands ?? []).map((c) => ({ command: c.command, passed: c.passed, timedOut: c.timedOut, missing: c.missing, why: c.why ?? null, output: c.passed ? null : String(c.output ?? '').slice(-1500) })),
  };
}

/**
 * The Evidence step of the review view. `manifests` from readManifests; `asked` the review's step 1 (its `done` are
 * the task's done-conditions); `design` from reviewLayers; `check` the latest EvidenceChecks result for this
 * comparison (or null); `stored` the names in the branch's evidence storage; `fileUrl(name)` the page's address
 * of a stored file; `cleaned` whether that storage was cleaned up to free space (its files are then marked `cleaned`).
 *
 * Resolves to { hasManifest, files, errors, conditions: [{ n, text, from, claims, gap }], claims: [{ id, text,
 * done, files, workflows (ids of the workflows it supports, from design.workflows), evidence, trust }], tests, unexplained, stored, check, counts }. Each piece of evidence has `trust`:
 * 'checked' (Branch Space reran it and it held), 'failed' (it didn't), or 'claude' (only Claude says so).
 */
export function evidenceView({ manifests = [], asked = null, design = null, check = null, stored = [], fileUrl = null, cleaned = false } = {}) {
  const errors = manifests.filter((m) => m.error).map((m) => ({ path: m.path, error: m.error }));
  const good = manifests.filter((m) => !m.error);
  const fromTask = asked?.done?.length ? asked.done : [];
  const claudeDone = [...new Set(good.flatMap((m) => m.done))];
  const conditionTexts = fromTask.length ? fromTask : claudeDone;
  const conditions = conditionTexts.map((text, i) => ({ n: i + 1, text, from: fromTask.length ? 'task' : 'claude', claims: [], gap: true }));

  const testResults = new Map((check?.tests ?? []).map((t) => [t.path, t]));
  const commandResults = new Map((check?.commands ?? []).map((c) => [c.command, c]));
  const storedNames = new Set(stored.map((s) => s.name ?? s));
  const changed = changedPaths(design);
  const changedSet = new Set(changed.map((c) => c.path));
  const usedStored = new Set();

  // A claim's workflows, by id or name, as the ids of the workflows the review knows (on the branch or taken out).
  const known = design?.workflows ?? [];
  const workflowIds = (names) => [...new Set(names.map((n) => {
    const s = String(n).trim().toLowerCase();
    return known.find((w) => w.id.toLowerCase() === s || String(w.name).toLowerCase() === s)?.id ?? null;
  }).filter(Boolean))];

  const claims = [];
  for (const m of good) {
    for (const c of m.claims) {
      const id = claims.length + 1;
      // Which done-conditions the claim meets: numbers count in its own file's done: list when it has one (else
      // the task's), and texts are matched to the task's.
      const done = new Set();
      for (const d of c.done) {
        let text = null;
        if (typeof d === 'number' || /^\d+$/.test(d)) {
          const n = Number(d);
          text = m.done.length ? m.done[n - 1] : conditionTexts[n - 1];
          if (!m.done.length && conditionTexts[n - 1]) {
            done.add(n);
            continue;
          }
        } else text = d;
        const i = text ? matchCondition(text, conditionTexts) : -1;
        if (i >= 0) done.add(i + 1);
      }
      const evidence = c.evidence.map((item) => {
        const e = { ...item, trust: 'claude', checked: null, stored: null, projectFile: null };
        if (item.file) {
          if (storedNames.has(item.file)) {
            usedStored.add(item.file);
            e.stored = { name: item.file, url: fileUrl ? fileUrl(item.file) : null, show: showAs(item.file) };
          } else if (changedSet.has(item.file.replace(/^\.\//, ''))) e.projectFile = item.file.replace(/^\.\//, '');
          // The branch's kept pictures and files were removed by "Clean up" in Settings (see server/diskUse.js).
          else if (cleaned) e.cleaned = true;
        }
        const runs = [];
        if (item.command && commandResults.has(item.command)) runs.push(commandResults.get(item.command));
        for (const t of item.tests) {
          const r = testResults.get(t.replace(/^\.\//, ''));
          if (r) runs.push({ passed: r.after === 'passed', test: r });
        }
        if (runs.length) {
          e.checked = runs;
          e.trust = runs.every((r) => r.passed) ? 'checked' : 'failed';
        }
        return e;
      });
      const trust = evidence.some((e) => e.trust === 'failed') ? 'failed' : evidence.some((e) => e.trust === 'checked') ? 'checked' : 'claude';
      claims.push({ id, text: c.text, done: [...done].sort((a, b) => a - b), files: c.files, workflows: workflowIds(c.workflows ?? []), evidence, trust, source: m.path });
      for (const n of done) {
        conditions[n - 1].claims.push(id);
        if (evidence.length) conditions[n - 1].gap = false;
      }
    }
  }

  // Changes no claim accounts for: changed files that no claim names (directly, as a folder or a pattern) and no
  // evidence uses (a test it points to). Evidence files themselves and lock files don't need explaining.
  const matchers = claims.flatMap((c) => c.files.map(pathMatcher));
  const used = new Set(claims.flatMap((c) => c.evidence.flatMap((e) => [...e.tests, e.projectFile].filter(Boolean).map((p) => p.replace(/^\.\//, '')))));
  const unexplained = good.length
    ? changed.filter((f) => !f.path.startsWith('.branch-space/') && !LOCK_FILES.test(f.path) && !used.has(f.path) && !matchers.some((m) => m(f.path)))
    : [];

  // The tests Branch Space ran on the old code and the new, strongest proof first.
  const ORDER = { proves: 0, broke: 1, fails: 2, passes: 3, error: 4 };
  const tests = check?.tests ? [...check.tests].sort((a, b) => (ORDER[a.verdict] ?? 9) - (ORDER[b.verdict] ?? 9) || a.path.localeCompare(b.path)) : null;

  const allEvidence = claims.flatMap((c) => c.evidence);
  return {
    hasManifest: manifests.length > 0,
    files: manifests.map((m) => m.path),
    errors,
    conditions,
    claims,
    tests,
    testFiles: changedTests(design),
    unexplained,
    stored: stored.map((s) => s.name ?? s).filter((n) => !usedStored.has(n)).map((name) => ({ name, url: fileUrl ? fileUrl(name) : null, show: showAs(name) })),
    check: checkInView(check),
    counts: {
      claims: claims.length,
      checked: allEvidence.filter((e) => e.trust === 'checked').length,
      failed: allEvidence.filter((e) => e.trust === 'failed').length + (tests ?? []).filter((t) => t.verdict === 'broke' || t.verdict === 'fails').length,
      proves: (tests ?? []).filter((t) => t.verdict === 'proves').length,
      gaps: conditions.filter((c) => c.gap).length,
      unexplained: unexplained.length,
    },
  };
}

// ---- what Claude is told ------------------------------------------------------------------------------------

/**
 * Driving a browser for screenshots safely: a job's script once took a fixed DevTools port, found the person's own
 * Chrome answering there and clicked through their real tab.
 */
export const BROWSER_RULE =
  '- If you drive a browser (for screenshots or clicks), start your own headless one with a fresh temporary profile\n' +
  '  and `--remote-debugging-port=0`, and connect only to that; never connect to a fixed port or a browser you didn\'t\n' +
  '  start, because it may be the person\'s own.';

/**
 * The lines added to a task's system prompt about evidence: where its evidence file goes, what goes in it, and
 * where pictures and other big outputs are kept (`store`, outside the project). `done`: the task's done-conditions
 * (from doneCriteria), numbered for Claude to refer to.
 */
export function evidencePrompt({ branch, store, done = [] }) {
  const file = manifestPath(branch);
  const lines = [
    '',
    'Evidence: show that your work does what was asked. As you work, keep a small evidence file at',
    `\`${file}\` (YAML) and commit it with your work. If it is there already (earlier work on this branch), add to it.`,
  ];
  if (done.length) {
    lines.push('The task says what counts as done; refer to these by number:');
    done.forEach((d, i) => lines.push(`  ${i + 1}. ${d.replace(/\s+/g, ' ')}`));
    lines.push('- Copy them into `done:` in the same order.');
  } else {
    lines.push('- Under `done:`, list what counts as done for this task in a few short points (your reading of the task).');
  }
  lines.push(
    '- Under `claims:`, one entry per thing your work does: `claim:` in one plain sentence, `done:` the numbers of the',
    '  done-conditions it meets, `files:` the changed files it accounts for (folders and `*` patterns are fine), and',
    '  `evidence:` a list of what shows it. Every change you make should be accounted for by some claim, and every',
    '  done-condition should have evidence; say so honestly where it hasn\'t. If the project has workflows in',
    '  `.branch-space/system.yaml` and a claim supports one, add `workflow:` with its id (or a list of ids).',
    `- Each piece of evidence has \`kind:\` (one of ${KINDS.join(', ')}), \`what:\` a few words, and whichever fit:`,
    '  `test:` the test file(s); `command:` a command, run from the project folder, that shows it again (exit code 0',
    '  means it holds; add `expect:` for text its output must contain); `file:` a picture, GIF or other output;',
    '  `table:` or `text:` the content itself; `url:`; and `result:` what you saw.',
    `- Save pictures, GIFs, videos and other big outputs in \`${store}\` (outside the project) and give just their`,
    '  file name in `file:`. Never commit them into the branch.',
    BROWSER_RULE,
    '- If the project has tests, add `tests: { run: "<command that runs the given test files; {files} marks where they',
    '  go>", setup: "<command that installs what they need in a fresh copy, if anything>" }`. Branch Space runs the tests',
    '  you added or changed on the old code and on the new (failing before and passing now is the strongest proof),',
    '  and reruns your commands, in fresh copies of the project, with the project\'s own environment (as the person runs',
    '  it). So give commands that work there, finish within a few minutes, need no person to watch them, and never',
    '  install anything into an environment the person uses themselves.',
    'For example:',
    '```yaml',
    'done:',
    '  - The settings page shows the chosen theme',
    'tests: { run: "node --test {files}", setup: "npm install" }',
    'claims:',
    '  - claim: Picking a theme changes the page at once',
    '    done: [1]',
    '    files: [src/settings.js, src/themes/]',
    '    evidence:',
    '      - { kind: test, what: Theme tests, test: src/settings.test.js }',
    '      - { kind: picture, what: The page with the dark theme, file: dark-theme.png }',
    '```',
  );
  return lines;
}

// ---- Branch Space's own checks ------------------------------------------------------------------------------

/** Run `command` in a shell in `cwd` (`env`: more environment): { code, output (its last part), timedOut, ms }. */
export function runShell(command, { cwd, timeout = COMMAND_TIMEOUT_MS, env: extra = {} } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, ...extra, CI: '1' };
    // Don't let the commands talk to this Branch Space (or open projects in it).
    for (const k of Object.keys(env)) if (k.startsWith('BRANCH_SPACE_')) delete env[k];
    delete env.PORT;
    delete env.NODE_TEST_CONTEXT; // a test runner's own setting, which would stop the project's tests from running
    const started = Date.now();
    const child = spawn(process.platform === 'win32' ? 'cmd' : 'sh', process.platform === 'win32' ? ['/c', command] : ['-c', command], {
      cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    });
    let output = '';
    let timedOut = false;
    const add = (chunk) => {
      output = (output + chunk).slice(-MAX_OUTPUT * 4);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const kill = () => {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        /* gone already */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeout);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 127, output: String(err.message), timedOut: false, ms: Date.now() - started });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? 124 : code ?? 1, output: output.slice(-MAX_OUTPUT), timedOut, ms: Date.now() - started });
    });
  });
}

/**
 * A guess at how to run single test files when the evidence file doesn't say: { run, setup } or null. Node's test
 * runner, vitest or jest (from package.json's test script), pytest, `go test` on the files' packages (with go.mod or
 * go.work at the top) and `cargo test` on their test targets (with Cargo.toml at the top). Node packages are not
 * installed here: each fresh copy installs them from its own lock file (see EvidenceChecks.setupFor).
 */
export async function guessTestCommand(repo, sha, tests) {
  const show = async (p) => {
    const r = await repo.run(['show', `${sha}:${p}`], { allowFail: true });
    return r.code === 0 ? r.stdout : null;
  };
  const has = async (p) => (await repo.run(['cat-file', '-e', `${sha}:${p}`], { allowFail: true })).code === 0;
  if (tests.every((t) => /\.(c|m)?[jt]sx?$/.test(t))) {
    const pkg = await show('package.json');
    if (pkg) {
      let data = {};
      try {
        data = JSON.parse(pkg);
      } catch {
        /* not JSON */
      }
      const script = String(data.scripts?.test ?? '');
      if (/\bnode\s+--test\b/.test(script)) return { run: 'node --test {files}', setup: null };
      if (/\bvitest\b/.test(script)) return { run: 'npx vitest run {files}', setup: null };
      if (/\bjest\b/.test(script)) return { run: 'npx jest {files}', setup: null };
    }
  }
  if (tests.every((t) => t.endsWith('.py'))) return { run: 'python -m pytest -q {files}', setup: null };
  // (Go tests run by package, never as single files: a test file needs the rest of its package.)
  if (tests.every((t) => t.endsWith('_test.go')) && ((await has('go.mod')) || (await has('go.work')))) return { run: 'go test {packages}', setup: null };
  if (tests.every((t) => t.endsWith('.rs')) && (await has('Cargo.toml'))) return { run: 'cargo test {targets}', setup: null };
  return null;
}

const quote = (p) => (/^[\w./@+-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`);
const uniq = (list) => [...new Set(list)];

/** The Go packages of test files, as `go test` takes them: `./server/api`, or `.` for the top folder. */
const goPackages = (files) => uniq(files.map((f) => {
  const dir = path.posix.dirname(f.replace(/\\/g, '/'));
  return dir === '.' ? '.' : `./${dir}`;
})).map(quote).join(' ');

/**
 * The Cargo test targets of test files: an integration test `tests/x.rs` is `--test x` (with `--manifest-path` for a
 * crate in a subfolder); anything else (unit tests inside src/) runs with the whole workspace's tests.
 */
const cargoTargets = (files) => {
  const found = files.map((f) => /^(?:(.+)\/)?tests\/([^/]+)\.rs$/.exec(f.replace(/\\/g, '/')));
  // (Cargo takes one --manifest-path: test files of several crates, or unit tests, run as the whole workspace.)
  const crates = uniq(found.map((m) => (m ? m[1] ?? '' : null)));
  if (crates.length !== 1 || crates[0] === null) return '--workspace';
  const tests = uniq(found.map((m) => `--test ${quote(m[2])}`)).join(' ');
  return crates[0] ? `--manifest-path ${quote(`${crates[0]}/Cargo.toml`)} ${tests}` : tests;
};

/**
 * The command that runs `files` from a `run` template: `{files}` (or `{file}`) is replaced by the files, `{packages}`
 * by their Go packages and `{targets}` by their Cargo test targets; with none of these, the files go at the end.
 */
export function testCommandFor(run, files) {
  const joined = files.map(quote).join(' ');
  if (!/\{(files?|packages|targets)\}/.test(run)) return `${run} ${joined}`;
  return run.replace(/\{files?\}/g, joined).replace(/\{packages\}/g, goPackages(files)).replace(/\{targets\}/g, cargoTargets(files));
}

/** What a test file's two runs say: proves (failed before, passes now), passes, fails, broke (passed before, fails now). */
export function testVerdict(before, after) {
  if (after === 'passed') return before === 'passed' ? 'passes' : 'proves';
  if (after === 'failed') return before === 'passed' ? 'broke' : 'fails';
  return 'error';
}

// What in a failed run's output says something it needs isn't there (a module, a package, a program): the clearer
// wordings first, then the bare error names.
const MISSING_CLEAR = /No module named .+|Cannot find (module|package) .+|\S+: command not found|\S+: not found|'?\S+'? is not recognized as .+/;
const MISSING_NAMES = /(ModuleNotFoundError|ImportError|ERR_MODULE_NOT_FOUND).*/;

/** The words in a failed run's output saying something it needs is missing in the fresh copy, or null. */
export function missingThing(output) {
  const lines = String(output ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (const pattern of [MISSING_CLEAR, MISSING_NAMES]) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(pattern);
      if (m) return m[0].replace(/ (imported )?from \S+$/, '').replace(/ \(\S+\)$/, '').slice(0, 200);
    }
  }
  return null;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One plain sentence on what a finished check ran and how it went, or null when it ran nothing. */
export function checkSummary(check) {
  const tests = check?.tests ?? [];
  const commands = check?.commands ?? [];
  if (!tests.length && !commands.length) return null;
  const parts = [];
  if (tests.length) {
    const n = (v) => tests.filter((t) => t.verdict === v).length;
    const bits = [
      n('proves') && `${n('proves')} failed before and pass${n('proves') === 1 ? 'es' : ''} now`,
      n('passes') && `${n('passes')} passed before and now`,
      n('fails') && `${n('fails')} fail${n('fails') === 1 ? 's' : ''} now`,
      n('broke') && `${n('broke')} passed before but fail${n('broke') === 1 ? 's' : ''} now`,
      n('error') && `${n('error')} couldn't be run`,
    ].filter(Boolean);
    parts.push(`ran ${plural(tests.length, 'test file')} on the old code and the new (${bits.join(', ')})`);
  }
  if (commands.length) {
    const held = commands.filter((c) => c.passed).length;
    parts.push(commands.length === 1
      ? `reran Claude’s command (it ${held ? 'held' : 'didn’t hold'})`
      : `reran ${commands.length} of Claude’s commands (${held} held${commands.length - held ? `, ${commands.length - held} didn’t` : ''})`);
  }
  const text = parts.join(', and ');
  return `Branch Space ${text}.`;
}

/**
 * Where a check's tests and commands ran, in a few plain words for the review (`env` from effectiveEnv()), or null
 * when the project has no Python environment set or found.
 */
export function ranWithWords(env) {
  if (!env) return null;
  switch (env.kind) {
    case 'conda':
      return env.found ? `in the project's conda environment ${env.name}` : null;
    case 'venv':
      return env.found ? "in the project's Python environment" : null;
    case 'uv':
    case 'pixi':
    case 'poetry':
      return `with ${env.kind}, as the project is run`;
    default:
      return null;
  }
}

/**
 * Branch Space's own checks of a comparison's evidence. They run commands written in the branch on this computer,
 * so they start by themselves only for the person's own branches (when Claude finishes); for PRs from other people
 * only when the person asks. One runs at a time per project, the others wait their turn; results are kept by
 * comparison (`from..to`) in evidence-checks.json. Emits 'change' with the check whenever it moves on.
 */
export class EvidenceChecks extends EventEmitter {
  constructor(repo, dataDir, { run = runShell, tmpRoot = null, projectEnv = () => null, projectVars = () => [], imports = ownImports, branchEnvs = null, runDeps = null, which = onPath, installRun = undefined } = {}) {
    super();
    this.repo = repo;
    this.dataDir = dataDir;
    this.run = run;
    // The other projects a command uses and the relative path dependencies of a copy, got ready as for a branch's
    // commands (see RunDeps.prepare); `inUse()` lists the copies and setups a check runs with, so none is tidied away.
    this.runDeps = runDeps;
    this.busy = new Set();
    // Where a program is on PATH (for the package manager a lock file names).
    this.which = which;
    // What runs a package manager in the other projects' copies (see depPackages; for tests, else the real one).
    this.installRun = installRun;
    // How the project's code runs (see effectiveEnv in projectEnv.js), and how a copy's own code is found (ownImports.js).
    this.projectEnv = projectEnv;
    // The person's own environment variables for the project (see projectVars.js): the checks run with them too.
    this.projectVars = projectVars;
    this.imports = imports;
    // Each branch's own overlay environment for its extra packages (see branchEnvs.js): the new code runs with it.
    this.branchEnvs = branchEnvs;
    this.tmpRoot = tmpRoot ?? path.join(dataDir, 'evidence-checks');
    this.file = path.join(dataDir, 'evidence-checks.json');
    this.checks = {};
    try {
      this.checks = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const c of Object.values(this.checks)) {
        if (c.status === 'running' || c.status === 'waiting') Object.assign(c, { status: 'failed', step: null, error: 'Branch Space was closed while checking. Check again to run it.' });
      }
    } catch {
      /* first run */
    }
    this.current = null;
    this.queue = [];
    // Copies a check left behind when Branch Space was closed or crashed mid-check (nothing runs yet, so all are leftovers).
    this.sweep().catch(() => {});
  }

  /** Whether a check runs or waits (its copies are then in use). */
  isBusy() {
    return !!(this.current || this.queue.length);
  }

  /** The folders in the copies folder no check uses (none while one runs or waits): [{ path, name }]. */
  leftoverCopies() {
    if (this.isBusy()) return [];
    try {
      return fs.readdirSync(this.tmpRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ path: path.join(this.tmpRoot, e.name), name: e.name }));
    } catch {
      return [];
    }
  }

  /** Removes the leftover copies (and git's notes about them). Returns how many went. Never while a check runs or waits. */
  async sweep() {
    let removed = 0;
    for (const c of this.leftoverCopies()) {
      if (this.isBusy()) break;
      try {
        fs.rmSync(c.path, { recursive: true, force: true });
        removed += 1;
      } catch {
        /* still there: Clean up lists it */
      }
    }
    if (removed) {
      await this.repo.run(['worktree', 'prune'], { allowFail: true }).catch(() => {});
      try {
        fs.rmdirSync(this.tmpRoot);
      } catch {
        /* not empty, or gone */
      }
    }
    return removed;
  }

  save() {
    const keys = Object.keys(this.checks).sort((a, b) => (this.checks[b].startedAt ?? 0) - (this.checks[a].startedAt ?? 0));
    for (const k of keys.slice(KEEP_CHECKS)) delete this.checks[k];
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.checks, null, 2));
    } catch {
      /* the results still show until a restart */
    }
  }

  get(from, to) {
    return this.checks[`${from}..${to}`] ?? null;
  }

  /**
   * Start checking the comparison `from` (the merge base) .. `to` (the newest commit): `tests` the test files it
   * added or changed, `manifests` its evidence files (readManifests), `deps` the other projects the work used (a
   * job's deps: each gets a fresh copy too, put on PYTHONPATH as for Claude), `auto` whether Branch Space started it
   * by itself, `branch` the local branch it is about (its new code runs with that branch's own packages, see
   * branchEnvs.js). Returns the check at once ('running', or 'waiting' while another one runs); it goes on in the
   * background. Asking again while the same comparison is being checked gives that check.
   */
  start({ from, to, tests = [], manifests = [], deps = [], auto = false, branch = null }) {
    if (!/^[0-9a-f]{40,64}$/i.test(String(from)) || !/^[0-9a-f]{40,64}$/i.test(String(to))) throw new Error('Those are not commits');
    const key = `${from}..${to}`;
    const busy = this.checks[key];
    if (busy && (busy.status === 'running' || busy.status === 'waiting')) return busy;
    const check = {
      key, from, to, auto: !!auto, status: 'waiting', startedAt: Date.now(), endedAt: null, step: 'Waiting for another check to finish…',
      tests: [], commands: [], error: null, note: null, summary: null,
    };
    this.checks[key] = check;
    this.queue.push({ check, tests: tests.slice(0, MAX_TEST_FILES), manifests, deps: Array.isArray(deps) ? deps : [], branch: branch || null });
    this.next();
    if (check.status === 'waiting') {
      this.save();
      this.emit('change', check);
    }
    return check;
  }

  /** Start the next waiting check, if none is running. */
  next() {
    if (this.current || !this.queue.length) return;
    const { check, ...what } = this.queue.shift();
    this.current = check;
    Object.assign(check, { status: 'running', startedAt: Date.now(), step: 'Getting ready…' });
    this.save();
    this.emit('change', check);
    this.work(check, what)
      .catch((err) => Object.assign(check, { status: 'failed', error: err.message }))
      .finally(() => {
        if (check.status === 'running') check.status = 'done';
        check.summary = checkSummary(check);
        if (check.status === 'done' && !check.summary && !check.note) check.note = 'Branch Space ran nothing this time.';
        check.endedAt = Date.now();
        check.step = null;
        this.current = null;
        this.save();
        this.emit('change', check);
        this.next();
        // Whatever the check left in the copies folder goes now (nothing else runs).
        this.sweep().catch(() => {});
      });
  }

  /** Resolves once nothing is running or waiting (for tests and for closing). */
  async idle() {
    while (this.current || this.queue.length) await new Promise((r) => this.once('change', r));
  }

  step(check, text) {
    check.step = text;
    this.emit('change', check);
  }

  /** Add a plain-words note to a check (several can come up in one check). */
  addNote(check, text) {
    check.note = check.note ? `${check.note}\n${text}` : text;
  }

  /** A fresh copy of the project (or of the project in `cwd`) at `sha`, in Branch Space's own folder; returns its folder. */
  async copyAt(sha, name, cwd = null) {
    fs.mkdirSync(this.tmpRoot, { recursive: true });
    const dir = fs.mkdtempSync(path.join(this.tmpRoot, `${name}-`));
    fs.rmSync(dir, { recursive: true, force: true });
    const args = ['worktree', 'add', '--detach', '--force', dir, sha];
    const r = cwd ? await git(args, { cwd, allowFail: true }) : await this.repo.run(args, { allowFail: true });
    if (r.code !== 0) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new Error(`Branch Space couldn't make a fresh copy of ${cwd ? path.basename(cwd) : 'the project'} to run things in (${String(r.stderr || r.stdout).trim().slice(0, 300)}).`);
    }
    return dir;
  }

  async removeCopy(dir, cwd = null) {
    if (!dir) return;
    const run = (args) => (cwd ? git(args, { cwd, allowFail: true }) : this.repo.run(args, { allowFail: true }));
    await run(['worktree', 'remove', '--force', dir]);
    fs.rmSync(dir, { recursive: true, force: true });
    await run(['worktree', 'prune']);
  }

  /** Fresh copies of the other projects the work used, at the versions it used: [{ path, name, copy }]. */
  async linkedCopies(check, deps) {
    const out = [];
    for (const d of deps) {
      if (!d?.path || d.skip || !fs.existsSync(d.path)) continue;
      const name = d.name ?? path.basename(d.path);
      const at = d.seenSha ?? d.startSha ?? d.branch;
      if (!at) continue;
      this.step(check, `Making a fresh copy of ${name}, which this work uses…`);
      try {
        out.push({ path: d.path, name, branch: d.branch ?? null, copy: await this.copyAt(at, `linked-${safeFileName(name) || 'project'}`, d.path) });
      } catch (err) {
        this.addNote(check, `${err.message} Things that need ${name} may fail.`);
      }
    }
    return out;
  }

  /** The copies of other projects and the setups the running check uses (never removed while it runs). */
  inUse() {
    return [...this.busy];
  }

  async work(check, { tests, manifests, deps, branch = null }) {
    const good = manifests.filter((m) => !m.error);
    let testCmd = good.find((m) => m.tests)?.tests ?? null;
    if (!testCmd && tests.length) testCmd = await guessTestCommand(this.repo, check.to, tests);
    check.testCommand = testCmd;
    const commands = [...new Set(good.flatMap((m) => m.claims.flatMap((c) => c.evidence.map((e) => e.command).filter(Boolean))))].slice(0, MAX_COMMANDS);
    const runTests = !!(testCmd && tests.length);
    if (tests.length && !testCmd) {
      this.addNote(check, `Branch Space couldn't work out how to run this project's tests (${plural(tests.length, 'test file')} added or changed). Claude can say how in its evidence file (tests: run:).`);
    }
    if (!tests.length && !commands.length) {
      this.addNote(check, manifests.length && !good.length
        ? 'There was nothing Branch Space could run: the evidence file couldn’t be read, and no tests were added or changed.'
        : 'There was nothing Branch Space could run: no tests were added or changed, and Claude wrote down no commands to rerun.');
      return;
    }
    if (!runTests && !commands.length) return;
    // (Without a setup command in the evidence file, each copy installs its Node packages from its lock file, see setUp.)
    const setup = testCmd?.setup ?? null;
    let after = null;
    let before = null;
    const linked = [];
    try {
      // The other projects this work used, so its tests and commands can load them as Claude's did.
      linked.push(...(await this.linkedCopies(check, deps ?? [])));
      const shared = copiesEnv(linked);
      // As the person runs the project: in its own Python environment, loading each copy's own code (see envIn).
      const projectEnv = this.env();
      const seen = {};
      // The new code: its tests, then the evidence commands.
      this.step(check, 'Making a fresh copy of the new code…');
      after = await this.copyAt(check.to, 'new');
      // (The branch's own extra packages, in its overlay environment: for the new code only.)
      const overlay = await this.overlayFor(check, branch, seen);
      // (The other projects it uses, and its relative path dependencies, as for a command in the branch's copy.)
      const depsAfter = await this.depsIn(check, after, { branch, linked, seen });
      let env = this.envIn(check, after, projectEnv, shared, seen, overlay, depsAfter);
      await this.depPackages(check, depsAfter, env);
      const afterReady = await this.setUp(check, after, setup, 'new', env, seen);
      check.ranWith = [
        ranWithWords(projectEnv),
        seen.overlay ? `with the branch's own packages (${seen.overlay})` : null,
        seen.ownCode ? "loading the work's own Python code" : null,
        seen.branches?.length ? `with ${seen.branches.join(' and ')}` : null,
        seen.pointed?.length ? `with ${seen.pointed.join(', ')} pointed where ${seen.pointed.length === 1 ? 'it leads' : 'they lead'} from the project folder` : null,
        seen.installed ? `with packages installed by ${seen.installed}` : null,
      ].filter(Boolean).join(', ') || null;
      const results = new Map(tests.map((t) => [t, { path: t, before: null, after: null, beforeOutput: null, afterOutput: null }]));
      if (runTests) {
        for (const t of tests) {
          this.step(check, `Running ${t} on the new code…`);
          const r = afterReady ? await this.run(testCommandFor(testCmd.run, [t]), { cwd: after, timeout: COMMAND_TIMEOUT_MS, env }) : null;
          Object.assign(results.get(t), { after: r ? (r.code === 0 ? 'passed' : 'failed') : 'not run', afterOutput: r?.output ?? null, timedOut: r?.timedOut || undefined });
        }
      }
      for (const command of commands) {
        this.step(check, `Rerunning: ${command.slice(0, 80)}`);
        const r = afterReady ? await this.run(command, { cwd: after, timeout: COMMAND_TIMEOUT_MS, env }) : { code: 1, output: 'The fresh copy could not be set up.' };
        const expects = good.flatMap((m) => m.claims.flatMap((c) => c.evidence.filter((e) => e.command === command && e.expect).map((e) => e.expect)));
        const missing = expects.filter((x) => !r.output.includes(x));
        const passed = r.code === 0 && !missing.length;
        check.commands.push({
          command, passed, code: r.code, output: r.output, timedOut: r.timedOut || undefined, missing: missing.length ? missing : undefined,
          why: passed ? undefined : r.timedOut ? 'It took too long and was stopped.' : missingThing(r.output) ?? undefined, ranAt: Date.now(),
        });
        this.emit('change', check);
      }
      await this.removeCopy(after);
      after = null;

      // The old code, with the branch's versions of the tests put in.
      if (runTests) {
        this.step(check, 'Making a fresh copy of the old code…');
        before = await this.copyAt(check.from, 'old');
        for (const t of tests) {
          const r = await this.repo.run(['show', `${check.to}:${t}`], { allowFail: true });
          if (r.code !== 0) continue;
          const target = path.join(before, t);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, r.stdout);
        }
        const depsBefore = await this.depsIn(check, before, { branch, linked, seen: { ...seen, branches: null, pointed: null } });
        env = this.envIn(check, before, projectEnv, shared, seen, null, depsBefore);
        await this.depPackages(check, depsBefore, env);
        const beforeReady = await this.setUp(check, before, setup, 'old', env, {});
        for (const t of tests) {
          this.step(check, `Running ${t} on the old code…`);
          const r = beforeReady ? await this.run(testCommandFor(testCmd.run, [t]), { cwd: before, timeout: COMMAND_TIMEOUT_MS, env }) : null;
          Object.assign(results.get(t), { before: r ? (r.code === 0 ? 'passed' : 'failed') : 'not run', beforeOutput: r?.output ?? null });
        }
        check.tests = [...results.values()].map((t) => {
          const verdict = testVerdict(t.before, t.after);
          const why = t.after === 'failed' ? (t.timedOut ? 'It took too long and was stopped.' : missingThing(t.afterOutput)) : null;
          return { ...t, verdict, why: why ?? undefined };
        });
      }
      // Tests or commands that couldn't even start because something they need isn't in the fresh copy.
      const missing = [...check.tests, ...check.commands].map((x) => (x.why && x.why !== 'It took too long and was stopped.' ? x.why : null)).filter(Boolean);
      if (missing.length) {
        this.addNote(check, `Some of it couldn't start in the fresh copy, because something it needs isn't there: ${missing[0]}. That says more about this computer than about the work.`);
      }
    } finally {
      await this.removeCopy(after);
      await this.removeCopy(before);
      for (const l of linked) await this.removeCopy(l.copy, l.path);
      this.busy.clear();
    }
  }

  /**
   * Get what a command in the fresh copy `dir` uses from other projects ready, as for a command in a branch's copy (see
   * RunDeps.prepare): the branches chosen for `branch` (the other projects' own folders as they are for a PR or when
   * none was chosen) and the copy's relative path dependencies pointed where they lead from the project folder, or into
   * the fresh copies of the projects the work used (`linked`, which come first). A chosen branch that can't be used
   * doesn't stop the check: its note says so. Null without RunDeps.
   */
  async depsIn(check, dir, { branch = null, linked = [], seen = {} } = {}) {
    if (!this.runDeps) return null;
    this.step(check, 'Getting the other projects it uses ready…');
    const copies = linked.map((l) => ({ path: l.path, copy: l.copy, name: l.name, use: l.branch ?? null }));
    const got = await this.runDeps.prepareOrOwn(branch, { folder: dir, skip: linked.map((l) => l.path), copies });
    for (const f of [...(got.used ?? []).flatMap((u) => [u.copy, ...(u.setups ?? [])]), ...(got.paths?.setups ?? [])]) if (f) this.busy.add(f);
    seen.depNotes ??= new Set();
    if (got.warning && !seen.depNotes.has(got.warning)) {
      seen.depNotes.add(got.warning);
      this.addNote(check, got.warning);
    }
    if (seen.branches !== null) seen.branches = (got.used ?? []).filter((u) => u.use).map((u) => `${u.name}'s branch ${u.use}`);
    if (seen.pointed !== null) seen.pointed = [...new Set((got.paths?.fixes ?? []).map((f) => f.spec))];
    return got;
  }

  /**
   * Install the packages of the other projects' copies the check runs against (`deps` from depsIn) from their lock
   * files, with `env`, as before a command in a branch's copy (see installInCopies): each step shown on the check, and
   * a note when one couldn't be installed. A copy that has them already is left alone.
   */
  async depPackages(check, deps, env) {
    if (!deps?.used?.length) return;
    const done = await installInCopies(deps.used, {
      env,
      run: this.installRun,
      write: (text) => {
        const said = /^Branch Space: (.*)$/m.exec(String(text))?.[1];
        if (said) this.step(check, said);
      },
    });
    for (const d of done) {
      if (d.installed) continue;
      this.addNote(check, `The packages of ${d.name}'s branch ${d.use} couldn't be installed in its copy (${d.skipped === 'no-tool' ? "its package manager isn't on PATH" : 'the install failed'}), so loading it may fail.`);
    }
  }

  /** How the project's code runs (the `projectEnv` option), or null when unknown or it can't be read. */
  env() {
    try {
      return this.projectEnv() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Get `branch`'s own overlay environment ready for its new code (see BranchEnvs.ensure), as a step of the check:
   * its folder, or null (none needed, or it couldn't be made: the check's note says so). `seen.overlay`: its packages.
   */
  async overlayFor(check, branch, seen = {}) {
    if (!this.branchEnvs || !branch) return null;
    const got = await this.branchEnvs.ensure(branch, { say: (text) => this.step(check, text.replace(/^Branch Space: /, '')) });
    if (got?.error) this.addNote(check, `${got.error} The new code ran with the project's environment alone.`);
    if (!got?.overlay) return null;
    seen.overlay = packageWords(got.packages);
    return got.overlay;
  }

  /**
   * The environment for what runs in the fresh copy `dir`, as the person runs the project: the project's own Python
   * environment (a conda environment or venv first on PATH, see envProcess; `overlay`: the branch's own overlay
   * environment before it, see branchEnvs.js), the copy's own code first on PYTHONPATH
   * when the project is installed editable from the person's folder (see ownImports.js), then the other projects'
   * copies (`shared`, from copiesEnv). A warning that the copy's code couldn't be put first goes in the check's note.
   */
  envIn(check, dir, env, shared, seen = {}, overlay = null, deps = null) {
    let vars = [];
    try {
      vars = this.projectVars() ?? [];
    } catch {
      vars = [];
    }
    const out = withVars({ ...envProcess(env, process.env, { overlay }), ...shared }, vars);
    // (pip then refuses to install into the person's own conda environment, as for files Claude makes.)
    if (env?.kind === 'conda' && env.found) out.PIP_REQUIRE_VIRTUALENV = '1';
    let info = null;
    try {
      info = this.imports({ env, projectPath: this.repo?.path ?? null, folder: dir });
    } catch {
      info = null;
    }
    // (The copy's own code first, then the copies of the other projects' chosen branches, see depsIn.)
    const roots = [...(info?.roots ?? []), ...(deps?.roots ?? [])];
    if (roots.length) Object.assign(out, importEnv(roots, { PYTHONPATH: out.PYTHONPATH ?? process.env.PYTHONPATH }));
    if (info?.roots?.length) seen.ownCode = true;
    if (info?.warning && !seen.warned) {
      seen.warned = true;
      this.addNote(check, `${info.warning} So Branch Space's checks may have tested the project folder's code instead of this work's.`);
    }
    // (What else points commands at the other projects and path dependencies: NODE_OPTIONS, GOFLAGS, CARGO_HOME, UV_PROJECT…)
    return deps?.env ? withDepEnv(out, deps.env, process.env) : out;
  }

  /**
   * How a fresh copy `dir` gets its Node packages when the evidence file names no setup command: installed exactly as
   * its lock file says, with the package manager the lock file is for (npm, pnpm, yarn, bun; see nodeLock), or `npm
   * install` for a package.json with dependencies and no lock file. { command }, { missing: lock } when that package
   * manager isn't on PATH, or null (not a Node project, or nothing to install).
   */
  setupFor(dir, env = {}) {
    const lock = nodeLock(dir);
    if (lock) return this.which(lock.tool, { ...process.env, ...env }) ? { command: lock.command } : { missing: lock };
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      return Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies }).length ? { command: 'npm install --no-audit --no-fund' } : null;
    } catch {
      return null;
    }
  }

  /**
   * Run the setup command in a copy (the evidence file's, else the Node install its lock file asks for, see setupFor);
   * false (with a note) when it fails. `seen.installed`: the install command, when one ran by itself.
   */
  async setUp(check, dir, given, which, env = {}, seen = {}) {
    let setup = given;
    if (!setup) {
      const auto = this.setupFor(dir, env);
      if (auto?.missing) {
        if (!check.note?.includes(auto.missing.lock)) this.addNote(check, `${auto.missing.lock} says this project installs its packages with ${auto.missing.tool}, which isn't on PATH, so they weren't installed in the fresh copies.`);
        return true;
      }
      setup = auto?.command ?? null;
      if (setup) seen.installed = setup;
    }
    if (!setup) return true;
    this.step(check, `Setting up the ${which} code (${setup.slice(0, 60)})…`);
    const r = await this.run(setup, { cwd: dir, timeout: SETUP_TIMEOUT_MS, env });
    if (r.code === 0) return true;
    this.addNote(check, `Setting up the ${which} code failed (${setup}), so its tests and commands couldn't run: ${r.output.slice(-600)}`);
    return false;
  }
}

// ---- the PR ---------------------------------------------------------------------------------------------------

const TRUST_WORD = { checked: 'Branch Space checked', failed: 'Branch Space checked: it did not hold', claude: 'Claude says' };
const VERDICT_WORD = {
  proves: 'failed before, passes now',
  passes: 'passed before and now',
  fails: 'fails now',
  broke: 'passed before, fails now',
  error: "couldn't be run",
};

/**
 * The evidence as a PR comment (Markdown). `view` from evidenceView; `pictures` maps a stored file's name to the
 * address it was uploaded to (missing: it couldn't be, it is named instead). Null when there is no evidence.
 */
export function evidenceMarkdown(view, { pictures = {}, picturesNote = null } = {}) {
  if (!view?.hasManifest && !view?.tests?.length) return null;
  const out = ['## Evidence', '', '_Each claim says whether only Claude says so, or Branch Space reran it and saw it hold._', ''];
  if (view.tests?.length) {
    out.push('### Tests run by Branch Space on the old code and the new', '');
    for (const t of view.tests) out.push(`- ${t.verdict === 'proves' ? '✅' : t.verdict === 'passes' ? '☑️' : '⚠️'} \`${t.path}\`: ${VERDICT_WORD[t.verdict] ?? t.verdict}`);
    out.push('');
  }
  if (view.conditions.length) {
    out.push('### What counts as done', '');
    for (const c of view.conditions) out.push(`${c.n}. ${c.text}${c.gap ? ' — **no evidence**' : ''}`);
    out.push('');
  }
  if (view.claims.length) {
    out.push('### Claims', '');
    for (const c of view.claims) {
      out.push(`**${c.text}** — _${TRUST_WORD[c.trust]}_${c.done.length ? ` (done-condition ${c.done.join(', ')})` : ''}`, '');
      for (const e of c.evidence) {
        const head = `- ${e.what ?? e.kind}${e.trust !== 'claude' ? ` (${TRUST_WORD[e.trust]})` : ''}`;
        const bits = [];
        if (e.tests.length) bits.push(`test: ${e.tests.map((t) => `\`${t}\``).join(', ')}`);
        if (e.command) bits.push(`rerun with \`${e.command.replace(/`/g, "'")}\``);
        if (e.result) bits.push(e.result);
        if (e.url) bits.push(e.url);
        out.push(bits.length ? `${head}: ${bits.join(' · ')}` : head);
        if (e.stored) {
          const url = pictures[e.stored.name];
          if (url && e.stored.show === 'picture') out.push('', `  ![${(e.what ?? e.stored.name).replace(/[[\]]/g, '')}](${url})`, '');
          else if (url) out.push(`  [${e.stored.name}](${url})`);
          else out.push(`  (${e.stored.name}: kept in Branch Space)`);
        } else if (e.file) out.push(`  file: \`${e.file}\``);
        if (e.table) out.push('', ...e.table.split('\n').map((l) => `  ${l}`), '');
        if (e.text) out.push('', ...e.text.split('\n').map((l) => `  > ${l}`), '');
      }
      out.push('');
    }
  }
  if (view.unexplained.length) {
    out.push('### Changes no claim accounts for', '');
    for (const f of view.unexplained.slice(0, 50)) out.push(`- \`${f.path}\``);
    out.push('');
  }
  if (picturesNote) out.push(`_${picturesNote}_`, '');
  return out.join('\n').trim();
}

/**
 * Put pictures and other stored files where a PR's readers can see them, without adding them to the project's
 * history: a secret gist (its own small store on GitHub), only for public projects, so a private project's
 * pictures don't become readable by anyone with the link. Resolves to { pictures: { name: url }, note }.
 * `gh(args)` runs the GitHub command-line tool; `gitRun(args, { cwd })` runs git.
 */
export async function uploadPictures({ files, upstream, gh, gitRun = (args, opts) => git(args, opts), tmp = os.tmpdir() }) {
  if (!files.length) return { pictures: {}, note: null };
  let visibility = null;
  try {
    visibility = (await gh(['repo', 'view', upstream, '--json', 'visibility', '--jq', '.visibility'])).trim().toLowerCase();
  } catch {
    /* unknown */
  }
  if (visibility !== 'public') {
    return { pictures: {}, note: 'The pictures are kept in Branch Space on the computer that made this; they were not uploaded because this project is not public.' };
  }
  const dir = fs.mkdtempSync(path.join(tmp, 'bs-evidence-'));
  try {
    fs.writeFileSync(path.join(dir, 'README.md'), `Evidence pictures for a pull request on ${upstream}, from Branch Space.\n`);
    const out = await gh(['gist', 'create', '--desc', `Evidence pictures for a pull request on ${upstream}`, path.join(dir, 'README.md')]);
    const url = /https:\/\/gist\.github\.com\/\S+/.exec(out)?.[0];
    if (!url) throw new Error('GitHub did not say where the gist is');
    const id = url.split('/').pop();
    const owner = (await gh(['api', 'user', '--jq', '.login'])).trim();
    const clone = path.join(dir, 'gist');
    const creds = ['-c', 'credential.https://gist.github.com.helper=', '-c', `credential.https://gist.github.com.helper=!${process.env.GH_BIN || 'gh'} auth git-credential`];
    await gitRun([...creds, 'clone', '--quiet', `https://gist.github.com/${id}.git`, clone], { cwd: dir });
    const names = [];
    for (const f of files) {
      const name = safeFileName(f.name).replace(/\s+/g, '_');
      fs.copyFileSync(f.path, path.join(clone, name));
      names.push([f.name, name]);
    }
    await gitRun(['add', '-A'], { cwd: clone });
    await gitRun(['-c', 'user.name=Branch Space', '-c', 'user.email=branch-space@users.noreply.github.com', 'commit', '--quiet', '-m', 'Evidence pictures'], { cwd: clone });
    await gitRun([...creds, 'push', '--quiet', 'origin', 'HEAD'], { cwd: clone });
    const pictures = {};
    for (const [orig, name] of names) pictures[orig] = `https://gist.githubusercontent.com/${owner}/${id}/raw/${encodeURIComponent(name)}`;
    return { pictures, note: null };
  } catch (err) {
    return { pictures: {}, note: `The pictures couldn't be uploaded (${String(err.message).split('\n')[0].slice(0, 200)}); they are kept in Branch Space.` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
