# Code Space

A second view next to the branch graph that shows a branch's *code* the way the main view shows branches:
pieces of code floating in space, with lines between the ones that use each other. You can zoom from the
whole system down to a single function, see what a branch or PR changed, and start a task from any piece of
code.

It is backed by a **semantic model**: short descriptions of what each part of the code is *for*, kept in a
`.branch-space/` folder in the project and updated by Claude as part of every task. Everything that can be read
straight from the code (files, classes, functions, signatures, imports) is **not** written down; Branch Space
extracts it fresh every time.

This document is the design. Build it in the stages at the end; each stage should be useful on its own.

## Goals

- Understand an unfamiliar codebase, or a branch, without reading its source.
- Review a branch or PR as "which capabilities changed" rather than "which lines changed", with the source one
  click away.
- Give Claude a compact, accurate picture of the project when it starts a task, so it reads fewer files.
- Start work from the code itself: click a component, describe the change, a task starts with that context.

Non-goals for now: sequence diagrams, state machines, data-flow views, LLM "confidence scores", and describing
every function in the project.

## Principles

1. **Never write down what the code already says.** Signatures, inputs/outputs, imports and the list of
   classes and functions are extracted. Hand-maintained copies go stale and cost tokens to maintain.
2. **Facts and descriptions are kept apart, and the view says which is which.** Every piece of text shown is
   labelled *from the code*, *from a docstring/comment*, or *written by Claude*.
3. **Staleness is detected, not guessed.** Each description stores a fingerprint of the code it describes.
   When that code changes and the description isn't updated, the description shows as "may be out of date".
4. **Small files, so parallel branches don't clash.** Descriptions are spread over one file per source file.
   Two tasks only conflict on descriptions when they change the same source file anyway.
5. **Describe what matters.** Public and important code gets a description; trivial helpers don't. Good
   docstrings are reused rather than repeated.
6. **Updated in small steps,** as part of each task, never regenerated wholesale.

## The `.branch-space/` folder

Committed with the project's code, so descriptions travel with branches and a PR's description changes are
themselves part of the review.

```
.branch-space/
  README.md                      # one paragraph: what this folder is, written by Branch Space
  system.yaml                    # the big picture: what the project is, its subsystems, its workflows
  code/
    src/sim/manager.py.yaml      # descriptions for src/sim/manager.py (path mirrors the source file)
    server/repo.js.yaml
    ...
```

### `system.yaml`

```yaml
summary: >
  Simulates a cyclist on a bike to find a good bike fit.
subsystems:
  - id: simulation
    name: Simulation
    description: Builds the rider-and-bike model and runs it.
    files: [src/sim/**, src/model/**]        # globs; a file belongs to the first subsystem that matches
  - id: optimisation
    name: Fit search
    description: Searches for the saddle and bar positions that suit the rider best.
    files: [src/opt/**]
workflows:                                  # optional; a named route through the code, drawn as a lit-up path
  - id: fit-search
    name: Search for a fit
    description: From a rider's measurements to a recommended setup.
    steps:                                  # in order; each a node id (`<path>#<Class.method>`, a file path or `subsystem:<id>`), optionally with words of its own
      - src/cli.py#main
      - step: src/opt/search.py#run
        text: Tries saddle heights one after another.     # optional: what this step does in this workflow
      - src/sim/manager.py#SimulationManager.step: Runs the rider on each setup.   # the same, written shorter
```

Files that match no subsystem are grouped by their top-level folder.

### `code/<path>.yaml`

One file per source file, named after its full path with the extension kept: `src/sim/manager.py` is described in
`code/src/sim/manager.py.yaml`. A file written without the extension (`code/src/sim/manager.yaml`) still counts for
the one code file it matches, and the step after a Claude job gives it its proper name.

```yaml
description: Coordinates setting up and running simulations.      # the file as a whole
symbols:
  SimulationManager:
    description: Owns one simulation from setup to teardown.
    responsibilities:                       # optional, for classes/modules that do several things
      - Set up the environment from a configuration
      - Step the simulation and keep its state
    notes: Not thread-safe; one manager per process.                # optional: assumptions, invariants, gotchas
    fingerprint: 9f2c41d0                   # written by Branch Space, never by hand
  SimulationManager.step:
    description: Advances the simulation by one action and returns what the rider observes.
    fingerprint: 03be77a1
```

- Keys are the names the extractor finds; methods are `Class.method`.
- Exported top-level constants can be described too, by their name (a prompt text, a default setting):
  JavaScript/TypeScript `export const` (not ones holding a function, which count as functions), Python's
  module-level `UPPER_CASE` names, Go's capitalised `const`/`var` and Rust's `pub const`/`pub static`. Their
  fingerprint is taken of the whole statement, so changing the value makes the description out of date. They
  aren't drawn in the picture; the file's panel lists its described constants under "Constants". Other names
  (an unexported constant, a variable) can't be described: `branch-space map status` calls them "no longer in the
  code" and says what can be described.
- Only `description`, `responsibilities` and `notes` are written by Claude. No signatures, types, imports or
  dependency lists.
- Descriptions are one to three plain sentences about *purpose*, not a retelling of the implementation.

### Fingerprints and staleness

A fingerprint is a short hash of the symbol's code (its definition line and body, with whitespace collapsed),
computed by Branch Space with the same extractor the view uses. For a class, its methods' bodies are left out (their
first lines are kept): changing inside a method makes that method's description out of date, not the whole class's,
while adding, removing or renaming a method does change the class. A file's own `description` has no fingerprint;
it counts as up to date while the file exists.

- **After every Claude job** that committed something, Branch Space stamps a fresh fingerprint on every entry whose
  text (`description`, `responsibilities`, `notes`) the job changed or added, and commits that as a small follow-up
  commit ("Update Code Space fingerprints"). The same commit adds `README.md` to the folder if it is missing.
- **The job-end check.** Jobs often skip the setup prompt's bullet about keeping descriptions in step, especially
  for small edits where a description is still right. So when a job's turn has ended well (not with a question, a
  `RUN-AFTER` line, a stop or a usage limit), Branch Space looks at the files the job changed since it started
  (committed or not) and lists the entries there that its changes left out of date, or whose code it removed
  (`staleAfterJob` in `server/codespace.js`, the same comparison as `branch-space map status`). Entries that were
  already out of date before the job, in code it didn't touch, are not counted, nor files it didn't change; entries
  whose text it rewrote are left to the stamping above. If any are found, Claude's own conversation is resumed
  **once** with the list (`path#name: may be out of date` or `no longer in the code`), asked to reword, confirm
  (`branch-space map confirm`) or remove them and commit (the way a `RUN-AFTER` command's result resumes it, see
  `server/handOver.js`). Its earlier final message stays the job's summary; the extra turn's cost is added. The
  job's log and the branch panel's console show a "Code Space check after Claude's turn" step with the list, so the
  extra turn is explained. There is never a second round: what is still out of date afterwards is left for Code
  Space's "Update out-of-date descriptions…". A failed or interrupted check turn doesn't change how the job ended.
  The stamping runs after the check turn, so updated entries get fresh fingerprints. Projects without the
  `.branch-space/` folder (`hasMapFolder`) get no check and spend no tokens on it.
- To confirm that an existing description still holds without rewording it, Claude runs
  `branch-space map confirm <path>#<symbol>` (also stamps it; a `<path>` alone confirms every entry of that file
  whose code is still there). `branch-space map status [<path>…]` lists the entries that are out of date or gone.
  Jobs get this copy of Branch Space's `branch-space` command first on their `PATH`.
- When the view loads, each entry is:
  - **fresh**: the fingerprint matches the code;
  - **may be out of date**: the code changed since the description was written, or it was never stamped
    (shown faded);
  - **no longer in the code**: the symbol is gone, or was never something Code Space reads (shown in a "leftovers" list, and the next job touching that
    file should remove it);
  - **not described**: code with no entry (fine for small helpers; a hint for important ones).
- Renamed or moved files: git's rename detection moves the descriptions with them.

### Projects you don't own

Committing `.branch-space/` isn't always welcome (a contribution to someone else's repo). A later option keeps
the folder in Branch Space's own data folder for that project instead. In-repo is the default and the only
mode in the first stages.

## The model Branch Space builds

For a given commit, merge:

1. **Extracted structure** (from `server/codemap.js`, applied to the whole tree, not just a diff): files,
   classes, functions, methods, their definition lines, and file-to-file imports. Cached per file by its git
   blob id, so a commit only re-reads files that changed. Also calls between classes and functions, where they can
   be worked out reliably (`server/calls.js`, see “Calls between classes and functions” below).
2. **Docstrings and leading comments** of each symbol, where the language has them.
3. **Descriptions** from `.branch-space/`, with their status (fresh, out of date, …).

Each node in the model: `{ id, kind: subsystem|file|class|function|method, name, path, line, parent,
description, descriptionSource: code|docstring|claude, status, uses: [ids], usedBy: [ids] }`.

Comparing two commits (a branch against its base, or a PR) marks nodes **new**, **changed** (body or
signature differs), **removed**, or **description changed**, using the same per-symbol hashes as the
fingerprints.

How comparing works (stage 3, `CodeSpace.comparison` and `buildModel`'s `compare`):

- The comparison is from where the two part ways (their merge base) to `ref`, so it shows only what the branch or PR
  itself changes, not what the main line did meanwhile. Files come from `git diff --name-status --find-renames`.
- A file is new, changed (its content differs, or it was moved: `oldPath`) or removed. A class or function is new
  (not in the old version of its file), changed (its fingerprint differs; for a class that means its own lines or
  its list of methods, not a method's body) or removed. Every class or function of a new file is new.
- Removed files and symbols come back as nodes with `change: 'removed'` and their old line numbers and descriptions
  ("ghosts").
- A description counts as changed when its text (`description`, `responsibilities`, `notes`) was written or
  reworded since the base; the node then has `descriptionChanged` and `previousDescription` (null when it is new).
  This happens even when the code didn't change.
- File nodes have `changedInside` when any of their classes or functions changed (so the view knows even when those
  weren't sent).
- How much changed: from one `git diff -U0` (parsed with `parseDiff` in `server/codemap.js`), changed and removed
  files get `added`/`removed` (lines), and changed, new and removed classes and functions `linesChanged` (each
  changed line counts for the innermost class or function it is in, `linesPerSymbol`; a ghost counts all its
  lines). Changed files that aren't code (docs, styles, settings; not `.branch-space/`) are listed in
  `compare.others` (`{ path, oldPath, status, role, binary, added, removed }`, at most 300).
- **May be affected** (the reach of the change; this replaced the separate code map's "used by unchanged files"):
  an unchanged class or function that calls or creates a new or changed one, and an unchanged file that imports a
  new or changed file or holds such a class or function, get `affected: true` and `affectedBy` (the ids of the
  changed parts it uses, at most 8). Only one step out, so the list stays about what the change touches directly.
  Uses the same links as the lines in the space (imports between files, calls between classes and functions, see
  below), so callers in languages whose calls aren't worked out are found only through their files' imports.
  `compare.affected` counts them (`{ files, symbols }`, also ones that weren't sent); `markAffected` in
  `server/codespace.js`.

API (per project, like the others, so under `/api/p/<id>/`): `GET /api/codespace?ref=<branch|sha>&only=<paths>`
returns the model (`ref` defaults to the main line). `base=<branch|sha>` adds the comparison marks, and the
response a `compare` object: `{ base, baseSha, mergeBase, files: { new, changed, removed }, symbols: { … },
descriptions, lines: { added, removed }, affected: { files, symbols }, others }`. `compare=1` (without `base`)
compares a branch with where it started, the same base as its review view (the commit Claude started from, else the
main line); `baseLabel` names the base in the response.
`GET /api/codespace/source?ref=&path=&symbol=` returns one symbol's source (the whole file without `symbol`).
`GET /api/prs/<n>/codespace?base=&branch=` downloads a PR's code (like the PR's review view) and answers
`{ head, base, comparedTo }`, the two commits to compare.

The model's response: `{ ref, sha, hasFolder, system, nodes, leftovers, counts, omitted, errors }`. File nodes
also carry `symbolCount` (how many classes and functions the file has, even when they weren't sent). Node ids are
the file path for files, `<path>#<Class.method>` for symbols (the same form as workflow steps), `subsystem:<id>`
for subsystems from `system.yaml` and `folder:<top folder>` for the folder groups. `errors` lists description
files that aren't valid YAML (they are skipped, never fatal).

Large projects: cap what is sent at each level (subsystems and files always; classes and functions of the
files in view), and say when something was left out. Stage 1: at most 6000 code files are read per commit (the rest
are listed with `read: false`), and at most 5000 classes and functions are sent; `only=<files or folders>`
(comma-separated) picks whose classes and functions to send, and `omitted` says how many were left out.

The implementation is `server/codespace.js` (YAML is read and rewritten with the `yaml` package, which keeps the
files' layout and comments when fingerprints are stamped).

### Calls between classes and functions

A file node's `uses`/`usedBy` are its imports (file ids); a class's, function's or method's are what it calls or
creates and what calls or creates it (symbol ids, possibly of classes and functions not sent with this response).
Subsystems are linked through their files' imports. Done for JavaScript/TypeScript (also JSX) and Python; file nodes of
those languages have `callLinks: true`, other code files that were read `callLinks: false`, and there a class or
function borrows its file's connections in the view.

How (`server/calls.js`, no new dependency): web-tree-sitter was the first idea, but it needs a WebAssembly grammar per
language shipped with the app; a light scanner turned out to be enough for links we are sure of.

- `blankOut` blanks out comments, strings and regular expressions (code inside a template string's `${…}` stays), so
  nothing inside them counts; offsets and line numbers stay those of the original.
- `extractCalls` (per file, cached with the rest of `extractFile` by git blob id; `.ts` files separately, since there
  `<Type>` isn't a component) finds `name(…)`, `new Name(…)`, `a.b.name(…)`, `this.name(…)`/`self.name(…)`/
  `cls.name(…)` and, in JSX, `<Component …>`, each under the innermost class or function it is in. It also reads the
  file's imports (`import … from`, `require`, `from … import`, `import … as`), its default export, and the names each
  function declares itself (parameters, variables, loop variables, …).
- `resolveCalls` (once per commit, kept by `CodeSpace`) joins them up: a function nested in the caller, then the
  file's own top-level class or function, then an imported one (named, default or through a module: `util.helper`,
  `pkg.mod.Klass.make`); `this`/`self` methods of the enclosing class; `Class.method` of a class in the file or an
  imported one. A call to the caller itself is not a link.
- Left out rather than guessed: names hidden by a parameter or variable of the same name, methods of anything that
  isn't `this`/`self` or a known class or module (`x.run()`), inherited methods, re-exports (`export { a } from`),
  calls outside any class or function, functions passed around as values, and definitions that look like calls (a
  method in an object literal, `name(a) {`).
- Speed: reading 3000 generated files and linking them takes well under a second (a test checks it stays quick);
  this project's whole model is built in about 0.3 s, and models of other `only` parts of the same commit reuse the
  links.

## Claude's part

When a project has a `.branch-space/` folder, every job's system prompt gets a short section:

- Before exploring the code, read `.branch-space/system.yaml` and the descriptions of the files the task is
  likely to touch; use them to decide where to work.
- When you add, change or remove a public or important class, function or exported constant, add, update or remove its entry in
  `.branch-space/code/<path>.yaml`. If a description is still right after your change, confirm it with
  `branch-space map confirm`.
- New subsystem, or a file that belongs elsewhere? Update `system.yaml`.
- Keep descriptions short and about purpose. Never write signatures, types, imports or fingerprints.

### Pausing upkeep, and removing Code Space

Both are in **Settings → Project → Code Space**. They only do something when the main line has a `.branch-space/`
folder; until then they are disabled, and their hover text says the descriptions start once the project is described
from the Code Space view.

**Keep code descriptions up to date in jobs** (on by default) is kept with the project's other local settings, in
`code-space.json` in Branch Space's own storage for the project (never in the repo). When it is off:

- jobs don't get the section above (`codeSpacePrompt` is given the setting and returns nothing);
- the check at the end of a job that resumes Claude to fix out-of-date descriptions (`Jobs.codeSpaceCheck`) is skipped;
- fingerprints are still stamped after jobs (no Claude involved), so entries Claude happens to edit stay stamped;
- everything else keeps working: the view, its out-of-date markers, and **Describe…** / **Update out-of-date
  descriptions…**, which the person runs on purpose.

The switch never deletes, moves or commits anything: `.branch-space/` stays on every branch as it is, and switching it
back on resumes upkeep from the next job.

**Remove Code Space from this project…** asks first, then makes a branch `code-space/remove` (`-2`, `-3`, … when taken)
from the main line with one commit that removes the folder (like `git rm -r .branch-space`), using plain git
(`Repo.removeFolderOnNewBranch`, no Claude, no tokens; `GET`/`POST /api/p/<id>/codespace/remove`). The main line itself
is never changed: the branch is selected in the picture, the person reviews and merges it like any other, and not
merging it is the undo. The confirmation says how many other open branches have changes under `.branch-space/`
compared with the main line (evidence files don't count: they are new files and merge cleanly). Jobs on those
branches keep updating descriptions, and merging them after the removal conflicts (their edits to files the removal
deleted), so pause upkeep first, or merge or remove those branches, before merging the removal.

### Starting from the map (saving tokens)

Instead of letting Claude discover the project from scratch, a task's prompt can include a compact digest:
the system summary, the list of subsystems, and the descriptions of the component the task was started from
and its direct neighbours. Claude still opens whatever files it needs.

As built (stage 4):

- **Which tasks get it:** every new task (from the task list, the New branch form, or New task here) whose starting
  branch has a `.branch-space/` folder. Conflict fixes and chats don't. A continued or answered task keeps the digest
  it started with. It goes at the end of the job's system prompt (between `---- The map ----` lines), next to the
  folder's instructions, rather than into the task text, so the task as shown stays what the person wrote.
- **What it holds** (`mapDigest` in `server/codespace.js`, at most 8000 characters): the `system.yaml` summary; the
  parts of the project with their globs (or folder), file counts and descriptions (a folder group's made-up
  description is left out); and, for a task started from a component, that component: for a class or function its
  description (marked when it may be out of date), responsibilities, notes and methods, what it calls or creates and
  what calls or creates it, its file's description, and the files its file uses and is used by with their descriptions; for a file its classes and functions instead; for
  a part of the project its files. Up to 12 neighbours and 25 classes, functions or files per list.
- **New task here** opens the New task form with an “About the function run() in src/a.py” line (it can be taken
  off). The task keeps it as `focus` (`{ id, kind, name, path }`) and starts from the branch on show (the main line
  for a PR or a branch only on the remote). Even without the digest, the system prompt names where the task started.
- **With and without:** the New task form has **Give Claude the Code Space summary** (ticked; shown when the branch
  it starts from has a map). Unticking it starts the task without the digest; nothing is withheld automatically.

### Describing an existing project

A project without the folder gets a **Describe this project** button. It starts an ordinary task on a branch
(`code-space/describe`) that first writes `system.yaml`, then describes the important code subsystem by
subsystem. It is reviewed and merged like any other branch. For big projects this costs a noticeable share of
the usage limit, so the button says so, and it can be limited to chosen subsystems.

As built (stage 4): **Describe this project…** is in Code Space's info box when the branch on show has no folder. It
opens a form that explains what happens, warns about the usage limit (with how many files Claude will look through),
and lists the parts of the project (the folder groups, before there is a `system.yaml`) to tick. It starts Claude
straight away (`POST /api/codespace/describe`), from the main line, on `code-space/describe` (`-2`, `-3`, … when
taken), rather than putting it on the task list; only one runs at a time. The prompt (`describePrompt`) asks for
`system.yaml` first (every code file in some subsystem), then one commit per subsystem with the descriptions of the
important files, classes and functions, leaving out small helpers and anything a good docstring already says, and no
code changes. Fingerprints are stamped after the job as usual.

Once there is a folder, **Describe the rest…** shows whenever some part of the project still has code files without
a description from Claude (only code files Code Space can read count, not styles, settings or docs; a docstring alone
doesn't count). Its tooltip lists those parts with how far along each is. The form (`web/src/describeProgress.js`
works out the counts) shows each part's progress in plain words, such as "12 of 14 files described"; parts with
missing files start ticked, fully described ones don't. For a chosen part that is partly described, the request
sends the paths of its code files without a description (`missing`: part name → paths), and the prompt lists them,
asks Claude to describe only those (small helpers may still be left out) and to leave the description files already
there as they are. `system.yaml` is kept and only added to, and there are no code changes, as before. Some files may
reasonably stay undescribed, so the button can keep showing; the counts let the person decide when it is good enough.

The same form also brings out-of-date descriptions up to date (issue #12). Each file node carries `staleCount` (how
many of its descriptions may be out of date, counted even when its classes and functions aren't loaded), so a part
with out-of-date descriptions counts as needing work even when every file is described ("all 14 files described,
3 may be out of date"). The button then reads **Describe the rest and update…**, or **Update out-of-date
descriptions…** when nothing is missing. The request sends `stale` (part name → paths of files with out-of-date
descriptions) next to `missing`; the prompt lists them and asks Claude to run `branch-space map status <path>`, then
for each such description either confirm it (`branch-space map confirm`) or rewrite it (stamped after the job as
usual). A part with only out-of-date descriptions gets no new ones.

## The view

- **Getting there:** a branch's side panel (any branch: the main line, Claude's branches, branches on the
  remote) gets **View in Code Space**. The camera glides sideways into a second space showing that branch's code;
  **← Branch Space** returns. (The design also named an end-dot menu, but clicking an end-dot just selects the branch and there
  is no menu, so the side panel is the way in.) A picker in Code Space switches to another branch without going
  back; because the layout is stable, the view stays where it is (the selected file stays exactly in place). The
  PR review view links to it too (**See it in Code Space**, next to the PR's details and under “What it touches”):
  that opens the PR's code compared with the branch it is meant for, the picker shows “PR #n”, and **← Review**
  goes back to the review.
- **Layout:** subsystems are clusters, files are bodies within them, and classes and functions appear
  around their file as you zoom in (semantic zoom: what is drawn depends on the zoom level). Lines are imports
  between files and, zoomed in close, calls between classes and functions. The layout must be **stable**: the same file sits in the same place on every branch, so
  switching branches or comparing doesn't reshuffle everything.

  How it is done (`web/src/codespaceLayout.js`): positions are seeded from the path, then settled.
  - Inside a cluster, each folder level moves a seed a hashed direction away from its parent folder's seed, and
    each file gets its own hashed spot in a disk around its folder's seed. Files are placed in path order; one that
    lands on another moves to the nearest free spot (a spiral search). So a new file only nudges the few files
    whose spots are right next to it. A cluster's middle is the average of its files' folder seeds, rounded to a
    coarse grid, so it doesn't drift as files come and go.
  - Clusters are seeded a hashed direction from the middle of the space and pushed straight outwards, in name
    order, until clear of the ones placed before.
  - Sizes come in steps (×√2): a file's room depends on how many classes and functions it has (the model's
    `symbolCount`, sent even when the symbols themselves aren't), a cluster's on its files. A file gaining a
    function doesn't push anything.
  - A file's classes and functions sit one after another on a spiral around it, each class followed by its
    methods (with faint lines from the class to them), in name order.
  - Measured on this project: between two commits 24 changed files apart, 3 of ~90 files moved; adding a file
    moved none.
  - Comparing never moves anything: removed files (ghosts) are placed after the files that are there, into the room
    left (and don't count towards their cluster's size); a cluster with only ghosts is placed after all the others;
    a file's removed classes and functions go at the end of its spiral. A cluster does move if a cluster placed before it changes size step, or if `system.yaml` regroups
    the files (different clusters are a different picture).
- **Semantic zoom:** far out, clusters with their names and file counts, and lines between clusters; closer, files
  (named once there is room) with lines between files; closer still, classes ◆ and functions ● around each file,
  named once there is room (classes first), with lines between the ones that call or create each other (the files'
  lines fade as these come in).
- **Lighting up:** pointing at or picking something lights up its own lines and fades what isn't connected to it: a
  part of the project its lines to other parts, a file its imports, a class or function its calls (all its lines, even
  when it is zoomed out of view; the files they lead to stay bright). Where calls aren't worked out, a class or
  function lights up its file's lines. Lit lines take one colour for what it uses (`--c-cs-edge-uses`) and another
  for what uses it (`--c-cs-edge-usedby`); the legend shows both, and the focus view and the node panel's lists use the
  same colours. Text stays the same size at every zoom; everything is drawn in screen
  coordinates and only what is on screen is drawn. Clicking a cluster flies into it; double-clicking anything
  flies to it.
- **Same look as the main view:** dark starfield, glowing nodes, soft curved lines.
- **Search:** type a name, part of a path or words from a description (every word must match; names count most);
  the camera flies to the match and opens its panel. `/` jumps to the search box. In big projects (when the model
  left classes and functions out) only the ones loaded so far are found; they load for the files in view as you
  zoom in.
- **Comparing (branch vs its base, or a PR):** new things glow green, changed amber, removed show as red
  ghosts, descriptions that changed get a marker, unchanged code dims. Out-of-date descriptions are faded
  everywhere.

  As built: a **Show what changed** switch in the top bar, on when a branch other than the main line is opened (and
  for a PR); the main line has nothing to compare with, so it has no switch. While comparing, the clusters all take
  one neutral colour (the palette has greens and ambers too), so only changes are coloured. Ghosts are dashed red
  outlines with red italic names; a changed description gets a ✎ next to the node. Files and clusters with no change
  in them dim, the ones with changes inside stay bright. A box on the left sums it up (“Files: 3 new, 5 changed, 1
  taken out”, the same for classes and functions, and how many descriptions were written or reworded, and how much
  may be affected) and lists the changed files to fly to; its **Review step by step** opens the review view (below)
  of the same comparison. Code that may be affected keeps more of its brightness and gets a dashed ring
  (`--c-cs-affected`, no colour of its own); its panel has a “May be affected” chip and lists the changed parts it
  uses.

  Clearer comparing (later): only four marks mean what happened — green new, amber changed, a red outline taken
  out, a dashed ring may be affected — explained by a small key in the bottom-left corner (`ChangeKey`) instead of
  the top bar. Unchanged clusters, files, classes and functions turn grey (`--c-cs-same`) and fade, and so do the
  lines between unchanged parts; the ✎ and a workflow's route lose their own colours while comparing, and the
  amber “may be out of date” ring is left out (the **!** below covers it). Comparing starts zoomed out to the
  clusters (`AREA_K`, also when the comparison is switched on and for **Show all**). The spots in the review's
  “Where to look closely” (description mismatches and what may be affected, `attentionMarks` in
  `web/src/guidedWalk.js`) get a white **!**, clusters a “! n” count, and their panel says why. A **guided walk**
  (`walkStops`, the bar at the bottom) goes through the change: the touched workflows (their route shown, the camera
  framing their changed steps), the parts of the project biggest change first, then `lookCloselyTop`'s spots (the
  biggest changed files fill in when there are few), each with one caption (“Step 2 of 6: …”). It is built in the
  page from the same `reviewLayers` the review view uses, so the two always agree; arriving from one of the review's
  spots puts the walk at that stop.
- **Review view** (`web/src/ReviewView.jsx`, from `server/reviewView.js`): a branch's or PR's change read from the
  big picture down to the code, in five steps with a row of step buttons at the top: (1) *What was asked*: the
  task's text (`originalPrompt`, so a continued task shows the first request) or the PR's description, and what
  counts as done: the points under a heading such as “Done when”, “Acceptance criteria” or “Definition of done”,
  else a checklist (`doneCriteria`); plus whether Claude said it isn't finished. A branch with no task shows its
  commit messages. (2) *Evidence*: Claude's claims with their evidence, gaps and unexplained changes, and Branch
  Space's own checks (see `docs/evidence.md`). (3) *What changed in the design*: first the workflows it
  touches (see “Workflows when comparing” below), then the parts of
  the project touched (subsystems from `system.yaml`, or the folder groups), biggest change first, then per part the
  changed files with their new, changed and taken-out classes and functions, and the changed files that aren't code.
  Steps 3 and 4 are short on the page, with Code Space's map doing the heavy lifting: step 3 is a summary
  (`designSummary` in `web/src/reviewSteps.js`), the touched workflows and parts as buttons (a workflow opens its
  step-by-step tour on the map, a part flies there) and **Show on the map**; step 4 is at most five spots
  (`lookCloselyTop`: up to two out-of-date descriptions and two affected files first), each with one sentence on why,
  opening Code Space aimed at it (CodeSpace's `target` prop). The full lists described here are behind **Show
  everything**. Opened from the review, Code Space keeps the review hidden but as it was (`Modal`'s `parked`), so
  **← Back to the review** returns to the same place.
  (4) *Where to look closely*: description mismatches, and what may be affected. A mismatch is a described part
  whose code changed a lot (10 lines for a class or function, 60 for a file) or is now out of date while its
  description wasn't touched; a description reworded although its code didn't change (newly writing one isn't
  counted); or new code (files, and classes and top-level functions of at least 5 lines; not tests) with no description, in projects that have
  `.branch-space/`. (5) *The changes*: every changed file with its size. Any file, class or function shown opens the
  diff window (`web/src/DiffDialog.jsx`) with one click: its changed lines (a class or function only its own, with
  **Whole file**), or, for unchanged code that may be affected, its code. It is opened from the side panel (**Review
  this work**, `GET /api/review-view?branch=`, compared with where the branch started), from the comparing box in
  Code Space, and is the first tab (**Step by step**) of a PR's review window (`GET /api/prs/<n>/review-view`, where
  **Comment on this** in the diff window starts a comment). Claude's PR review gets the same steps 3 and 4 as text
  (`reviewLayersText`). This replaced the separate code map window, whose diagram of changed files it folds into
  Code Space.
- **Clicking a node** opens a panel: description and where it came from (*written by Claude*, *taken from a
  comment in the code*, *worked out from the code*) and whether it is up to date, responsibilities and notes, the
  way up (cluster › file › class), what it contains, what it uses and what uses it, its source (and, when
  comparing, its diff), and **New task here**, which opens the New task form with this component's context
  attached. For a class or function the panel lists what it calls or creates and what calls or creates it (with a
  short note on what can't be seen); in languages whose calls aren't worked out, what its file uses and is used by.
  A link to a class or function not loaded yet (big projects) still shows; clicking it loads that file's classes and
  functions and then goes to it. **Show connections** opens the focus view, below. A file's whole source is one click away (“Show the file's code”); a class's or function's shows at once.
  When comparing, the panel says what happened (“New: not in main”, “Changed since main”, “Taken out: it is only in
  main”, “Moved from …”), shows a reworded description's old text, and for changed code a **What changed** section:
  a class's or function's own changed lines at once, a file's one click away (the same diff as the review view's). A
  ghost's code is its code before it was taken out. **New task here** sits next to **Fly to it** (not for ghosts);
  see “Starting from the map” for what it does.
- **Focus view (“Show connections”):** the space places files by folder, so things that work together are often far
  apart. A node panel's **Show connections** (files, classes and functions; not ghosts) swaps the starfield for a
  small diagram (`web/src/CodeFocus.jsx`, worked out in `web/src/codespaceFocus.js`): the chosen thing in the middle,
  what it uses on the right, what uses it on the left, with arrows pointing at what is used. A box on the left
  switches between **One step** (the default) and **Two steps** (also what those use and what uses those), and
  **← Back to the space** (or Escape) returns, flying to the middle thing. Each box shows the name, where it is and a
  short description, in the space's colours (and, when comparing, new/changed/removed, unchanged dimmed). Clicking a
  box makes it the middle (the panel follows); double-clicking flies back to it in the space. Search results and the
  panel's links also re-centre the diagram while it is open. Each thing shows once, nearest the middle (on the right
  if it both uses and is used); a column longer than 12 ends in an “and N more” box; the diagram shrinks to fit and
  scrolls when it would get too small to read.

  Connections are the model's `uses`/`usedBy`: imports for files, calls for classes and functions. In a language
  whose calls aren't worked out (the file's `callLinks` is false), a class or function shows its file's connections
  and the box says so plainly. The lines to and from the middle box (or the box under the pointer) take the “uses” and
  “used by” colours.
- **Overview (“how is this app put together?”):** a **Space | Overview** switch in the top bar swaps the space for
  a picture of the project's parts (`web/src/CodeOverview.jsx`, worked out in `web/src/codespaceOverview.js`): the
  subsystems from `system.yaml`, or the folder groups when there is none, as boxes in rows. Parts that use others
  sit higher up and the parts they rely on lower down (for this project: Tests on top, then the app, the branch
  picture, …, with Git and branches at the bottom). Each box shows the part's name, description and file count;
  clicking one flies into that cluster in the space (search results, **Show all**, **← Back to the space** and Escape
  also return to the space).

  It starts fitted to the screen (shrunk no further than 72%, so on a phone it starts at its middle) and zooms and
  moves like the space: the mouse wheel zooms around the pointer and dragging moves it; on a touch screen two
  fingers pinch to zoom (`pinchView` in `touch.js`) and one finger drags. A press that moves is a drag, never a click
  on a box. **⤢ Fit** (shown once it has been moved) or a double click / double tap on an empty spot fits it again;
  the zoom stops at 3× in and, out, where the whole picture fits, and it can't be dragged out of sight
  (`overviewFit`, `overviewZoomLimits`, `zoomAt`, `keepInSight`, `isDoubleTap` in `codespaceOverview.js`).

  The rows are worked out from the links between parts: how often a file in one part uses a file in the other,
  plus, where the model works out calls and sent all classes and functions, how often a class or function in one
  calls or creates one in the other. A part sits one row above the highest part it uses; parts linked to nothing go
  at the bottom. Parts that use each other in a loop can't all sit above one another, so the loop is broken with a
  weighted greedy ordering (Eades–Lin–Smyth): parts that mostly use others come first, parts mostly used come
  last, so the heavier direction decides which part is higher. The lighter links that end up pointing upwards (or
  sideways, arcing over their row) are drawn dashed in their own colour. Within a row, parts are ordered so linked
  parts sit near each other (a few sweeps of averaging their neighbours' places).

  Arrows get thicker the more links there are (by the square root, so one heavy pair doesn't drown the rest).
  Pointing at an arrow says what is behind it (“12 links from Web page to Server”, how many are files using files
  and how many are calls, and whether the two parts use each other); pointing at a box lists what it uses and what
  uses it, heaviest first, and colours its arrows in the “uses” and “used by” colours. When comparing, parts with
  changes get an amber outline and “N files changed”; the others dim a little. The picture shrinks to fit and
  scrolls when it would get too small to read; on a wide screen it sits beside the box that explains it.
- **Workflows** (from `system.yaml`): a box on the left lists them (with how many steps each has). Picking one
  opens the **step-by-step view** (`web/src/WorkflowTour.jsx`, worked out in `web/src/workflowTour.js`) in place of
  the summary box: the workflow's name and description, then its steps numbered top to bottom with arrows between
  them. Each step shows its name, its file and the part of the project it is in, its description, and the
  workflow's own words for that step (`text`) beneath, set off with a gold line. In the space the route is drawn in
  gold from step to step, with arrows and a numbered badge on each step (clicking a badge goes to that step).

  Clicking a step flies to it and opens its panel (leaving the focus view if it is open). **Start → / Next step →**
  and **← Previous step** walk the route like a guided tour; the step the tour is at is outlined in the list and
  its badge is bigger. A step whose code isn't there gets a dashed outline and a hollow number with “This step’s
  code wasn’t found here. It may have been renamed, moved or taken out.”; the route jumps over it with a dashed
  line, and going to it flies to its file if that is still there. In big projects a step's file's classes and
  functions are asked for when the workflow is opened (the step says it is looking meanwhile). When comparing,
  steps whose code is new or changed get a green or amber outline and a “New”/“Changed” tag (a file counts as
  changed when its classes and functions did), ✎ marks a reworded description, and a step whose code was taken out
  on the branch says so in red. The × closes the workflow; it also closes when the branch shown has no such
  workflow.
- **Workflows when comparing** (`server/workflowChanges.js`, the model's `compare.workflows`): a change is also
  shown in terms of workflows. The comparison reads `system.yaml` where the branch started as well, and for each
  workflow, on the branch or only there, works out `workflowChanges`:
  - whether the workflow is **new**, **taken out**, **touched** or untouched (renaming it or rewording what it is
    for also touches it);
  - for each step, what happened to the code it points at: new, changed or taken out (a file counts as changed
    when its classes and functions did, a part of the project when any of its files did; a class or function that
    wasn't looked at in a big project shows as “File changed” when its file did);
  - which steps were **added to** or **taken out of** the workflow in `system.yaml`, which **moved** (the fewest
    steps that explain the new order; ties keep the earlier steps in place), and whose own words were reworded.
    Steps taken out come back in the list right after the step they followed, with a dashed red outline, no number
    and “No longer a step of this workflow (it was step N).”
  - a few plain phrases for it (`words`), such as “changes step 2; adds step 4; puts steps in a new order”.

  Where it shows: the review view lists the touched workflows at the top of *What changed in the design*, ahead
  of the parts and files (most touched first, then new and taken-out ones; untouched ones named in a line at the
  end), each with its phrases and its marked steps. Clicking one opens the step-by-step view (`WorkflowTour.jsx`,
  with `inReview`) right there, built by `reviewTourSteps`; clicking a step opens its changed lines (or its code,
  if it didn't change) in the diff window. In Code Space the comparing box names the workflows it touches (clicking
  one starts following it), the workflow list tags each one *New workflow*, *Changed* or *Workflow taken out*
  (taken-out workflows can still be followed, with their old steps), and the tour marks steps with the same tags
  (`markWorkflowChanges`), in the comparing colours (`--c-cs-new`, `--c-cs-changed`, `--c-cs-removed`). Claude's PR
  review gets the touched workflows as text (`reviewLayersText`). Evidence claims can name the workflow they
  support (`workflow:`, see `docs/evidence.md`); the Evidence step then groups them under it, and the workflow's
  entry in the design step lists those claims.

Rendering: SVG is fine for a few hundred visible nodes; switch to canvas if larger projects need it. The view is
`web/src/CodeSpace.jsx`; out-of-date descriptions show as a dashed amber ring in the space and faded text in the
panel.

## Stages

1. **Semantic model** (built). The `.branch-space/` format, whole-tree extraction (reusing `codemap.js`), the merged
   model and its API, fingerprints and staleness, stamping after jobs, `branch-space map confirm`, and the
   system-prompt section for jobs. No new view yet; tests for extraction, fingerprints and staleness.
2. **Code Space view** (built). The space, semantic zoom, stable layout, search, the node panel with source, and
   View in Code Space from a branch.
3. **Comparing** (built). Branch vs base and PR colours, description changes, linking from the PR review view, a
   symbol's diff in the panel. Along the way the extractor stopped counting the comment above the *next*
   definition as the end of the one before it (`findDefinitions`), so editing a comment doesn't mark its neighbour as
   changed (this changes the fingerprints of such definitions once).
4. **Working from the map** (built). New task here, the digest in task prompts, and Describe this project (see
   “Starting from the map” and “Describing an existing project” for how each was done).
5. **Calls** (built). Calls between classes and functions for JavaScript/TypeScript and Python, drawn in the space,
   lit up and listed per class or function, in two colours for the two directions (see “Calls between classes and
   functions”).
6. **Workflows** (built). Workflows from `system.yaml` picked from a list, their route drawn through the space, and
   a step-by-step view with next/previous steps (see “Workflows” in the view's description).
7. **Overview** (built). The project's parts in rows by how they depend on each other, with weighted arrows,
   plain-words hover text and changed parts marked when comparing (see “Overview” in the view's description).
8. **Review view** (built). The code map folded into Code Space: its reach became the “may be affected” marks, and
   a review view of a branch or PR leads from what was asked down to the diffs (see “Review view” above), with an
   *Evidence* step (`docs/evidence.md`).
9. **Later.** Calls for more languages, architecture rules ("ui must not use physics") shown as
   red lines when broken, and the local-only storage option.
