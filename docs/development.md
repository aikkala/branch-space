# Developing Branch Space

To change Branch Space for yourself or suggest a change, [customising](customising.md) is the easiest way. This page
is for working on the repository directly.

```bash
npm install
npm run demo-repo                          # optional: makes ~/branch-space-demo with a few branches
REPO=~/branch-space-demo npm run dev       # http://localhost:5173
```

If Branch Space is installed and running, it has port 3001: start with `PORT=3002 REPO=~/branch-space-demo npm run dev`
(the page on port 5173 follows `PORT`).

The page on port 5173 asks for the login token the first time (see [Security](security.md#the-login-token)). Paste the
address the server printed (`branch-space: http://127.0.0.1:…/?token=…`), or the token from `~/.branch-space/token`
(or from `$BRANCH_SPACE_HOME/token` for a test copy). Scripts and `curl` send it as `Authorization: Bearer <token>`.

Before committing:

```bash
npm test
npm run lint
npx vite build
```

`CLAUDE.md` has the code's layout and conventions. `.branch-space/system.yaml` describes each part of the app, and the
[Code Space design](code-space.md) explains those descriptions.

## Running a test copy by hand

To try the app or take screenshots without touching your own Branch Space, start a test copy with its own home folder and
a spare port. Always give it `--no-open` (or set `BRANCH_SPACE_NO_OPEN=1`): without it `bin/branch-space.js` opens the
project in your default browser. Jobs' Claude is told the same, and its hook (`server/jobHook.js`) turns down a command
that starts the server without it. `map`, `--stop`, `--approve`, `--uninstall`, `--help` and `--version` never open a page.

```bash
node bin/branch-space.js --home <tmp> --port <spare port> --no-open <repo>
node scripts/screenshot.mjs "http://127.0.0.1:<spare port>/?token=<token>" out.png   # its own headless browser
```

The phone tour and the README picture start their test copy from `server/index.js` directly, which never opens a browser.

## How it works

```
web/ (React, SVG)  ⇄  /api + /ws  ⇄  server/ (Express)  ⇄  local git repo
                                          └─ one `claude -p` process per job, each in its own git worktree
```

- `server/repo.js` reads branches and merges them. It checks for conflicts with `git merge-tree`, without a checkout.
  The picture asks several things of every branch, so it reuses the commit ids it read, remembers answers that can't
  change, and `server/git.js` runs only a few git processes at a time. Those answers are also kept in the project's
  data folder (`git-answers.json`, see `server/gitAnswers.js`), so the first picture after a restart is quick too.
  After a merge into the main line, only the branches the merge could affect are checked with `git merge-tree` again;
  the others keep their answer (`server/mergeCarry.js`, `Repo.carryMergeChecks`).
  `node scripts/bench-picture.mjs` times the picture for a project with 2,000 branches (`--branches <n>`) in a
  sealed-off test copy; `--restart` also times the first picture after stopping and starting the server again, and
  `--max-merge <s>` fails when the picture after a merge into the main line takes longer.
- `server/jobs.js` makes a branch and a worktree, runs Claude Code in it, streams what it does to the page, commits
  what is left and removes the worktree.
- `web/src/layout.js` works out where each branch is drawn.
- `server/chat.js` runs a fresh `claude -p --resume` for every chat reply. Its system prompt is the same in every turn
  (`chatSystemPrompt`), so Claude Code's prompt cache holds; what changes between turns goes with the message, and the
  parts that repeat (task list, open issues and PRs, other branches, where commands run) are sent again only when they
  changed (`server/chatTold.js`). The side chat used while a branch is still building does the same
  (`duringBuildSystemPrompt`, `duringBuildStandingSections`). Each reply keeps its timings and token use (`server/chatStats.js`), shown under its
  "Details" toggle. `node scripts/chat-latency.mjs --out <folder>` measures a short and a long chat with the real
  `claude` CLI in a throwaway clone (it uses your Claude usage).

## Self-hosting

`npm run self-host` runs Branch Space on its own repository, from a pinned copy of `main`, so merges don't change the
code under the running server. **Update app** then restarts it on the latest `main`, and **Try this branch** in a
branch's side panel runs that branch instead (the **Trying <branch> ▾** chip next to the logo then has **Back to main**). `BRANCH=<name> npm run self-host` starts from another branch, and
`-- --background` and `-- --stop` work as they do for `branch-space`.

Trying a PR runs its code on your computer with access to your files and sign-ins, so review it first.

## The phone tour

`npm run phone-tour` screenshots every screen at phone and desktop sizes and checks each for layout problems. It uses a
sealed-off test copy with a demo project and stand-ins for `claude` and `gh`, so your own projects aren't touched. The
pictures, `report.md` and `index.html` go to the folder given by `--out`.

```bash
npm run phone-tour -- --list                                              # the screens' names
npm run phone-tour -- --out <folder> --only chat,console --phone-only     # only some screens
npm run phone-tour -- --out <folder>                                      # everything, about 18 minutes
```

It exits with code 1 when a row of buttons breaks onto two rows, a button label takes two lines or a button doesn't fit
its grid cell. Its other findings are for you to look at. A full run is also compared with the previous full run.

`--look` and `--sense` have Claude judge the screenshots and use your Claude allowance. `--theme <id>` takes them in
another theme. The comment at the top of `scripts/phone-tour.mjs` explains every option.

When you add a screen to the app, add it to `SCREENS` in that script, with a `situation` line that says what the person
most wants there.

## The README's picture

`npm run readme-shot` takes `docs/images/branch-space.png` again, for when the look changes. It starts the phone tour's
sealed-off test copy (the same demo, with its PRs and the clashing PR from a fork), opens it in the dark `space` theme at
1280x800 with a device scale factor of 2, opens `feature/farewell`'s panel on the right, and zooms the picture so the
branches and their labels fill the room left of the panel and above the legend. It starts the copy with `noFailures`,
so `feature/excited` (out of usage in the tour) and `feature/shout` (stopped in the tour) are plain finished branches
in the picture; the tour itself keeps those states, as its screens check them. The screenshot is taken with
`scripts/screenshot.mjs`, then the test copy is stopped.

```bash
npm run readme-shot                                   # overwrites docs/images/branch-space.png
npm run readme-shot -- --out /tmp/readme.png          # somewhere else, to compare first
```

`--theme`, `--width`, `--height` and `--scale` change the rest; see the comment at the top of `scripts/readme-shot.mjs`.
Look at the result before committing it: the branch names should be readable with the picture about 880px wide, as
GitHub shows it.
