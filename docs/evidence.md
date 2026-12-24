# Evidence

What shows that a branch's work does what was asked. While working on a task, Claude writes down its **claims**,
each linked to a **done-condition** of the task and pointing to its **evidence**: a test, a command to rerun, a
table, a picture of a web page, a GIF from a simulation, and so on. The review view's **Evidence** step (step 2)
shows them, marked either **Claude says** or **Branch Space checked**, and Branch Space can check some of it itself.

Code: `server/evidence.js` (format, checks, PR comment), the Evidence step in `web/src/ReviewView.jsx`, its plain
words in `web/src/reviewSteps.js`, and the routes in `server/project.js`.

## The evidence file

Each branch keeps one file, `.branch-space/evidence/<branch>.yaml` (the branch name with `/` and other odd
characters as `_`, plus a short hash of the name when anything other than `/` was replaced or the name has a `_`, so
neither `fix/ä` and `fix/ö` nor `fix/a` and `fix_a` share one: see `server/branchFolder.js`), committed with the work. One file per branch, so branches don't clash over it when they are
merged; on the main line the files add up to a record of what was shown for each piece of work. A follow-up task on
the same branch adds to the same file. The review view reads every evidence file the comparison added or changed.
A `.branch-space/` folder holding only `evidence/` doesn't count as a Code Space map (`hasMapFolder` in
`server/codespace.js`), so projects without descriptions don't suddenly get Code Space instructions.

The format is deliberately generic, since projects vary a lot (websites, simulations, libraries):

```yaml
done:                            # what counts as done: the task's own points, in order, or Claude's reading of it
  - The settings page shows the chosen theme
  - Old settings still load
tests:                           # optional: how to run single test files, so Branch Space can rerun them
  run: node --test {files}       # {files} marks where the test files go (else they are added at the end)
  setup: npm install             # optional: run first in a fresh copy of the project
claims:
  - claim: Picking a theme changes the page at once     # one plain sentence
    done: [1]                    # numbers in done: above (or the condition's text)
    files: [src/settings.js, src/themes/]   # the changes it accounts for: paths, folders, * and ** patterns
    workflow: change-theme       # optional: the workflow(s) in system.yaml it supports, by id or name (one or a list)
    evidence:
      - kind: test               # test, command, picture, gif, video, table, text, file or link
        what: Theme tests        # a few words
        test: src/settings.test.js
      - kind: command
        what: Page size stays small
        command: node scripts/size.js     # run from the project folder; exit code 0 means it holds
        expect: "under 200 kB"           # optional: text its output must contain
        result: 183 kB                   # what Claude saw
      - kind: picture
        what: The page with the dark theme
        file: dark-theme.png     # a file in Branch Space's storage (below), or a path in the project
      - kind: table
        what: Frame rate before and after
        table: |
          | scene | before | after |
          |-------|--------|-------|
          | city  | 41     | 60    |
```

Unknown kinds are guessed from what the item has (a `test:` is a test, a `.gif` file a GIF, …). A file that can't be
read shows as a plain-words error in the review view, never as a crash.

A claim's `workflow:` ties it to the workflows it supports (the named step-by-step routes in
`.branch-space/system.yaml`). Names that match no workflow on the branch or where it started are left out. When any
claim names one, the Evidence step groups the claims under their workflows (in the order the design step lists
them, then “Not tied to a workflow”; **Show them in order** undoes it), and each workflow in the design step lists
the claims that support it.

## Pictures and other big outputs

Pictures, GIFs, videos and other big outputs are **not** committed into the branch. They go in Branch Space's own
storage, the project's data folder: `DATA_DIR/evidence/<branch>/`. A job is told this folder and may write to it
(`--add-dir`); the evidence file names them by file name only. The review view shows them (`GET
/api/evidence/file?branch=&name=`); stored files that no claim names are shown at the end as “Other pictures and
files Claude kept”.

## What jobs are told

`evidencePrompt` (in `server/evidence.js`) is added to every task's system prompt in `server/jobs.js`, next to
`codeSpacePrompt`: where the file goes, the task's done-conditions numbered (from `doneCriteria`, the same reading
the review view uses), the format with an example, and where pictures go. Clash-fixing and catch-up jobs aren't
asked for evidence.

## Branch Space's own checks

For the person's own branches, Branch Space starts the check by itself in the background when a Claude job finishes
(done, or stopped and marked unfinished), comparing from where the job started as the review does, so the result is
there when the review opens; **Check again** in the Evidence step runs it again (`POST /api/evidence/check` with the
comparison's `from` and `to`, and `branch` for a branch's review; `GET` the same address for how it is going). PRs
from other people are never checked by themselves: it runs commands written in the PR on this computer, so the
button (**Let Branch Space check**) says to do it only for work from someone you trust. In fresh, detached copies of
the project (git worktrees under `DATA_DIR/evidence-checks/`, removed afterwards), one check at a time per project;
others wait their turn. When the work used other projects (a job's linked projects, see `deps.js`), each gets a
fresh copy at the version the job used, put first on `PYTHONPATH` as it was for Claude.

Each fresh copy is got ready as a command in the branch's own copy is (`RunDeps.prepare`, see `runDeps.js`): the other
projects it uses straight from their folders run on the branches chosen for the branch (their own folders as they are
for a PR or with no choice; a chosen branch that is gone is noted and the own folder used instead), and relative path
dependencies (`../lib` in `Cargo.toml`, `go.mod`, `go.work`, or `pyproject.toml` for uv, Poetry and pixi), which lead
nowhere from `DATA_DIR/evidence-checks/`, are pointed where they lead from the project folder (or into the fresh copy of
a linked project), through each tool's own environment variables (see `pathDeps.js`). The review's "Last checked" line
names the chosen branches and redirected paths.

Everything runs as the person runs the project: in its own Python environment from Settings or guessed from its files
(a conda environment or venv first on `PATH`, uv, pixi or poetry left to build the copy's own; see `projectEnv.js`,
`envProcess`), and pip may not install into a conda environment there. For a local branch whose dependency files add
packages, the new code runs with that branch's own overlay environment first on `PATH` (got ready first, see
`branchEnvs.js`); the old code runs without it. When the project is installed editable from the
person's own folder (`pip install -e .`), each copy's own code goes first on `PYTHONPATH` (see `ownImports.js`), so the
old code and the new are each really tested; when that can't be arranged, the check's note says its results may be
the project folder's code. The review's "Last checked" line says where they ran (`ranWith`, from `ranWithWords`).

1. **Tests on the old code and the new.** The test files the branch added or changed (by name, see `fileRole`) run
   one by one on the new code, then on the old code (the merge base) with the branch's versions of those test files
   put in. Each gets a verdict: **failed before, passes now** (the strongest proof: listed first), passed before and
   now, fails now, or passed before and fails now. How to run them comes from `tests:` in the evidence file, else a
   guess (`node --test`, vitest or jest from `package.json`, pytest for Python, `go test` on the files' packages with
   `go.mod` or `go.work` at the top, `cargo test` on their test targets with `Cargo.toml` at the top: `--test x` for
   `tests/x.rs`, the whole workspace for unit tests). `tests.setup` runs first in each copy; without one, a Node project
   installs its packages from its lock file with the package manager it is for (`npm ci`, `pnpm install
   --frozen-lockfile`, `yarn install --frozen-lockfile` / `--immutable`, `bun install`; `npm install` with no lock file,
   see `nodeLock` in `nodeInstall.js`), also when only commands are rerun. One that isn't on `PATH` is said in the note.
   Results are per file, so it works for any test tool that exits non-zero on failure. In a `run` template, `{files}`
   is the test files, `{packages}` their Go packages and `{targets}` their Cargo test targets.
2. **Evidence commands rerun.** Every `command:` runs again in the new code's copy; it holds when it exits with 0
   and its output has every `expect:` text.

Each command has 5 minutes (setup 10). Results are kept by comparison in `DATA_DIR/evidence-checks.json`, so the
same commits show the same results after a restart, and newer commits start afresh.

A check never quietly does nothing: it shows each step as it goes, then one sentence on what it ran (`checkSummary`),
or a plain note on why it couldn't (nothing to run, no way found to run the tests, setup failed, a fresh copy couldn't
be made). A test or command that failed because something it needs is missing in the fresh copy (a module, a
package, a program; `missingThing`) says so, with what it printed folded away under it.

A piece of evidence is **Branch Space checked** when one of these runs covered it and held, **Checked: didn't hold**
when it didn't, and **Claude says** otherwise (also for what can't be rerun, like a picture). A claim is checked
when some of its evidence was and none failed.

## Gaps and unexplained changes

- **Gaps**: done-conditions no claim with evidence meets. The done-conditions are the task's (or PR description's)
  own, when it lists them; else the ones Claude wrote in `done:` (“as Claude read the task”). Claude's numbers are
  read through its own `done:` list and matched to the task's by their words.
- **Unexplained changes**: changed files that no claim's `files:` covers and no evidence points to (a test file, a
  project file). Lock files and `.branch-space/` itself don't need explaining. Only shown when there is an evidence
  file at all (otherwise everything would be unexplained).

## On the PR

When a PR is made from a branch with evidence, Branch Space adds a comment to it with the done-conditions (gaps
marked), the claims with their evidence and how to rerun it, Branch Space's test results if it checked, and the
unexplained changes (`evidenceMarkdown`). Pictures are put where the PR's readers can see them without adding them to
the project's history: a secret gist (`uploadPictures`), and only for public projects, so a private project's
pictures don't become readable by anyone with the link; otherwise the comment names them as kept in Branch Space.
Sending newer work to an open PR doesn't repeat the comment.
