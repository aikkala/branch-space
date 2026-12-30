# Branch Space

Git branches drawn as flowing lines; Claude Code jobs build each branch. See README.md for the overview, and
`docs/` for running, customising and developing it. Keep the README short: details go in `docs/`.

## Layout

- `bin/branch-space.js` — the installed command: runs `server/index.js`, or, if Branch Space already runs on the
  port, asks it to open the project (`POST /api/projects/open`). `--background` and `--stop` are in
  `server/background.js` (with `running.js`, `stopApp.js`), starting at login in `server/loginStart.js`.
- `server/` — Node (ESM, no build step). `index.js` is the server: it keeps several projects open at once
  (`project.js` builds one: its routes under `/api/p/<id>/…`, live updates on `/ws/<id>`), the start screen's
  routes (`launcher.js`, `projects.js`) and self-host updates (keep the `BRANCH_SPACE_*` markers in `index.js`:
  `update.js` looks for them there). `repo.js` git reads/merges,
  `jobs.js` runs headless `claude -p` jobs in per-branch worktrees, `tasks.js` keeps the task list (Claude's planning, autopilot), `remote.js` clones/fetches when `REPO` is a URL.
  `deliverables.js` has Claude make one-off files for the person (a deck, a report) without a branch: in a scratch folder with
  its own clone of the project, each request a run with its own finished files (`makeFiles.js`: the chat's block and the prompts).
  `chatTopic.js` has a small, fast Claude (Haiku) write each chat's short topic title for "Earlier chats", in the background.
  `codemap.js` finds classes/functions, imports and changed lines from git alone (no Claude); `codespace.js` is Code Space's
  semantic model (whole-tree extraction, `.branch-space/` descriptions, fingerprints, `branch-space map`, see
  `docs/code-space.md`); `reviewView.js` lays a branch's or PR's change out step by step (from Code Space's
  comparison) for the review view; `review.js` downloads a PR and has Claude review it read-only.
- `web/src/` — React 18 + Vite, plain JSX (no TypeScript). The graph is hand-written SVG; `layout.js` positions it.
  A project's page is `/p/<id>/`; `api.js` sends its `/api/…` requests to that project (see `apiUrl`).
- Tests: `npm test` (Node's built-in runner, `server/*.test.js`).

## Code Space descriptions

This project describes its code in the `.branch-space/` folder. Branch Space jobs are told this in their setup
(`codeSpacePrompt` in `server/codespace.js`); keep the two in line. Full rules: `docs/code-space.md`.

- Before exploring the code, read `.branch-space/system.yaml` and the descriptions of the files you'll touch
  (`.branch-space/code/<path>.yaml` for the file `<path>`, its extension kept: `.branch-space/code/server/jobs.js.yaml`
  for `server/jobs.js`); use them to decide where to work.
- When you add, change or remove a public or important class, function or exported constant, add, update or remove its entry there
  (keys are the names in the code; methods are `Class.method`). Remove entries whose code is gone.
  If a description is still right after your change, confirm it with `branch-space map confirm <path>#<name>`.
  `branch-space map status` lists descriptions that may be out of date.
- New area of the app, or a file that belongs elsewhere? Update `.branch-space/system.yaml`.
- Keep descriptions to one to three plain sentences about purpose (optionally `responsibilities` and `notes`).
  Never write signatures, types, imports or fingerprints: Branch Space reads those from the code itself.

Where `branch-space map` runs: inside Branch Space jobs, a `branch-space` command is first on the `PATH`. Outside a
job, run it through this copy from the project folder (after `npm install`; the web page need not be built):

```bash
node bin/branch-space.js map status
node bin/branch-space.js map confirm web/src/App.jsx#App
```

(If Branch Space is installed, a plain `branch-space map …` works too, but runs the installed copy, not this one.)

## Checking your work

Run these before committing:

```bash
npm install          # job worktrees start without node_modules
node --check server/index.js server/repo.js server/jobs.js server/git.js server/remote.js
npm test
npm run lint     # React's rules of hooks (a hook after an early return blanks the page)
npx vite build
```

Do not start the server on port 3001: the user's own instance runs there (from a separate pinned copy, see
`scripts/self-host.sh`). Nor turn on "Start Branch Space when I log in" for real: tests give `LoginStart` a stand-in
for `systemctl` (on a Mac `launchctl`) and temporary folders.

Screenshots of a test server: take them only with the shared helper, never with a DevTools script of your own or a
fixed `--remote-debugging-port` (something else may answer there, such as the person's own Chrome, and get driven):

```bash
node scripts/screenshot.mjs "http://127.0.0.1:<test port>/?token=<token>" out.png [--width 1400 --height 1000] [--click "Console"] [--wait 1000] [--eval "<js>"]
```

A test server started by hand always gets `--no-open`, so nothing opens in the person's own browser (without it
`bin/branch-space.js` opens the project in the default browser; the job hook turns such a command down, see
`server/jobHook.js`). Take pictures only with `scripts/screenshot.mjs`, which uses its own headless browser:

```bash
node bin/branch-space.js --home <tmp> --port <spare port> --no-open <repo>
```

The test server needs its login token (`<its home>/token`, see `server/loginToken.js`): the address it prints has it,
and requests from scripts send `Authorization: Bearer <token>`.

It starts its own headless Chrome/Chromium with a fresh profile and a port the system picks, opens its own tab, and
always closes it again. Never open or control the person's own browser.

"Run the phone tour" means `npm run phone-tour -- --out <folder>` (`scripts/phone-tour.mjs`, see
`docs/development.md` → The phone tour): it starts a sealed-off test copy (temporary home, demo project, sample data,
stand-ins for `claude` and `gh`, a spare port), stops unless that copy has only its own folder and the demo open, screenshots every screen at phone
sizes with `screenshot.mjs`, and shuts it all down. Look at `index.html` and `report.md` in the folder afterwards.
A full tour takes about 18 minutes, so it is not run after every task.

**Waiting for it:** the full tour is a long command, so inside a Branch Space job hand it over instead of starting it
in the background: commit your work and end your final message with the line
`RUN-AFTER: npm run phone-tour -- --out <folder>`. Branch Space runs it after your turn and resumes your conversation
with its exit code, the end of its output and its log's path (see `server/handOver.js`; at most 2 per job). Short
`--only … --phone-only` runs can still be run directly, in the foreground. Never detach a command (`nohup`, `setsid`,
`disown`, a trailing `&`) or wait for one in a `while`/`until` loop with `sleep` or `pgrep`: jobs' hook turns those
down (`server/jobHook.js`), and timers and watchers (ScheduleWakeup, Cron*, Monitor) are blocked. A job left waiting
after its final message is ended after 3 minutes and marked unfinished.

When choosing what to run:

- **During a task:** run only the screens the change touches, usually at phone sizes:
  `npm run phone-tour -- --out <folder> --only <screens> --phone-only` (`--list` shows the screens' names). Start from
  the findings you were given (an issue, an earlier report) rather than running the whole tour just to see them.
- **A full run at the end of a task, only when needed:** when the change touches the shared styles
  (`web/src/styles.css`), the frame around every page (top bar, windows, panels shared by many screens) or the tour
  itself (`scripts/phone-tour.mjs` and its helpers). Otherwise skip it.
- **A full run on main about once a day** (for example after the day's autopilot work is merged) catches the rest,
  such as two changes that clash only once both are in. Its comparison with the previous run shows what changed since then.
`--sense` (Claude judging whether each screen makes sense for its `situation`, using the person's Claude usage, so only
when asked) judges one phone and one desktop screenshot per screen and reports the two apart; `--sense --desktop-only`
judges the desktop screens alone, next to the earlier run's phone verdicts.
When adding a screen, add it to `SCREENS` there, with a `situation` line (what the person most wants there, for `--sense`). Never point sample data at a project folder: a chat's folder is its
own scratch copy, which the app clears before Claude replies there.

## Conventions

- Keep dependencies minimal; ask before adding a UI framework or state library.
- The branch panel's cards are the UI reference for cards, panels, windows and views: sections as cards with a faint
  background (`--c-card-bg`) and a small heading, buttons grouped in rows, explanations in hover text (`title`) rather
  than notes under buttons, and text in a card only when it says something about the current state.
- Colours go in the CSS variables in `web/src/styles.css`, not inline.
- Projects can use any language and toolchain: Python (conda, venv, uv, Poetry, pixi), Node (npm/pnpm/yarn), Rust/Cargo,
  Go, C/C++ (CMake, make), and more. Don't assume Python or conda. Anything touching environments, dependencies, builds
  or running commands should handle the common ecosystems, built so another is one more case. Where one isn't
  supported, say so plainly in the UI (hover text) and `docs/running.md` instead of silently doing nothing.
- Tests that need a real toolchain (`node`, `go`, `cargo`, `uv`, `conda`) skip themselves when it isn't installed.
- The audience is developers. Use normal developer terms freely (branch, commit, merge, PR, push, class, function, diff,
  venv/uv, environment variable names, …); don't invent plain-language replacements for them and don't explain them.
  Still be clear and concise: a label must say what its button really does, and confusing layout or wording is still a
  problem. The person may choose not to read the code and trust Claude, so the app and Claude make that unnecessary:
  summarise what changed, why, and how it was checked (tests, evidence), and point out risks.
