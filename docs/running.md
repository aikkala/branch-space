# Running Branch Space

`branch-space --help` lists every option. This page covers what needs more explanation.

## First start

The start screen's **This computer** card checks what Branch Space needs and says what to do about anything missing:

- **git**, 2.38 or newer, and **git name**: your name and email for commits (`git config --global user.name` and
  `user.email`). Without them, Claude's runs and the safety-net commit use the stand-in author "Branch Space <branch-space@localhost>" so tasks still work; set your own to have your name on the commits.
- **Claude Code**, installed and signed in. **Claude accounts…** signs it in, or adds another account.
  See [Claude's sign-in](#claudes-sign-in).

The `branch-space` command itself stops with a message when Node.js is older than 18.17. If npm's global folder isn't
yours (Node.js installed for the whole system), the installer puts the command in `~/.local/bin`.

GitHub is optional. PRs, issues and **Put it on GitHub…** need the GitHub CLI (`gh`). Where they are offered, Branch
Space says when `gh` is missing, and signs it in for you when it isn't.

Pushes to an `https://github.com/…` remote (creating a PR, **Send … to GitHub**, releases, removing merged branches
there) work even when git has no credential helper, as after `gh auth login` in a terminal without letting it set up
git: when git can't sign in, the push is tried once more with `gh auth git-credential` as the helper, for that command
only (your git config isn't changed). If that can't sign in either, it says so: sign in with **Sign in to GitHub**, run
`gh auth setup-git`, or switch the remote to SSH. SSH remotes and other hosts are pushed to as they are.

### Setting up a project

The first time a project is opened, its page shows a **Set up this project** card in the picture's top-right corner
(across the top on a phone). It isn't a window and doesn't block the picture. It shows the few choices that matter
most, each already on a sensible default, and changing one there changes the same setting as in Settings:

- **Building branches**: the Claude model and reasoning level that builds branches (Settings → Claude → Claude
  models, for every project).
- **Claude picks each task's model**: whether planning suggests a model for each task (same place). While it is on,
  Claude in the chat may suggest one for the tasks it adds, and Claude building a task may name one for each task it
  suggests on the side (`SUGGESTED-TASK: <title> | <model>, <reasoning> | <description>`, the middle part optional);
  a suggestion keeps that model when you accept it, and planning picks again if it was unticked or used up meanwhile.
- **Autopilot carries on after a usage limit** (Settings → Project → Autopilot, for this project).

**Looks good** (or ×) keeps them and **Open Settings** opens Settings at the Claude models. Either way the card
doesn't come back for that project, on any device or after a restart: it is remembered in the project's data folder
(`setup.json` in `~/.branch-space/<project>/`). Projects already in use before the card existed (with tasks, jobs,
or Branch Space work in their main line) never show it.

### How model picks hold up

Each task records the model and reasoning level it was built with, and who picked it (Claude when planning, you,
Claude in the chat, or Settings' own choice). Branch Space also keeps, per project, how that work held up, and adds it
up per pick (model + reasoning level) in **Settings → Claude → Claude models → How model picks hold up**: one row per
pick used, opening to who picked it and, where at least 5 tasks share one, the task shapes (where the change was, how
many files, how many lines). The task model chip's hover text says how its pick did here (and in the part of the
project its planned files are in, when there is enough data), and a finished branch's panel has a line with its own
signals, such as "1 follow-up fix · 82% of lines kept after 14 days". The records are kept in
`model-outcomes.json` in the project's data folder (`~/.branch-space/<project>/`).

The signals:

- **Rework**: the branch was removed without being merged, the model was switched partway (with "Continue with
  another model…" or by changing the task's model and continuing; not when a usage limit or a sign-out forced the
  switch, which says nothing about the work), or the task was started over ("Start over from scratch…") or put back in
  the list to be built again. Counted once the branch is merged or removed.
- **Follow-up fixes**: later work on the same branch (a task built right on it, or "Keep working on this branch"), or a
  task started within 7 days after the merge that changed some of the same functions, found from git with Code
  Space's function finder (no Claude). Non-code files count as a whole only when they aren't styles, docs, settings
  or assets, which nearly every task touches; lock files and `.branch-space/` never count. Counted once the merge is a
  week old.
- **Lines kept**: of the lines the branch added or changed, how many `git blame` still gives to its own commits on the
  main line 14 and 30 days after the merge (the main line as it was on that day); the rest were rewritten by later
  work. Measured in the background, a couple of branches per round, after merges and every half hour, cached per
  branch, never when a page loads. Limits: lines moved to another file, and work that went in through a GitHub
  rebase merge (which gives it new commits), aren't followed; at most 40 files per branch are looked at.
- **Rounds**: continue rounds and answers to Claude's questions, with failed test runs while building, failures in
  Branch Space's own check of the work and rounds fixing review findings in the hover text.

Read the numbers as calibration, not as model quality: faster models usually get the easier tasks, so a row says
"when this pick was made here, how often did its work need more". A share is only shown as a percentage from 5 tasks
on; below that it shows counts ("3 of 4"). Branches are found merged when their work is on the main line (also as a
combined step Branch Space made); work only gathered on another branch, such as autopilot's, counts as neither merged
nor removed until it lands.

Two switches next to the table, saved for each project, explain themselves in their hover text:

- **Track how model picks hold up** (on by default). Off: nothing is collected and no background measuring runs, and
  the table, the chip's hint and the branch line are hidden; Claude's model suggestions get none of it. What was
  collected is kept until **Clear collected data**.
- **Use in model suggestions** (on by default, only while tracking is on). Claude's model suggestions (planning, and
  "Plan and build" for one task) get a few lines on how earlier picks held up, only for picks with at least 5 settled
  tasks, for example "Sonnet/low tasks touching web/src/layout.js needed follow-ups in 4 of 6 cases". Off: the
  numbers are still collected and shown, but the prompts are as without them.

### Stopping autopilot

**Stop autopilot** in the task list stops it at once when it is building nothing. Otherwise it asks:

- **Only autopilot**: the tasks being built finish, and nothing new starts.
- **Stop both**: autopilot goes off, then the jobs of the tasks it is building are stopped. Those tasks aren't marked
  as failed: they go back on the list with their commits, first among the waiting tasks, and **Start autopilot** (all
  waiting tasks or picked ones) carries them on from their branches, as after a usage limit. Each can also be
  continued by hand from its branch.

**Stop Claude** in the branch panel asks the same while autopilot builds that branch's task: **Only this branch**
(autopilot stays on and moves on to the next task) or **Stop both** (autopilot goes off, then that branch's work is
stopped; its task goes back on the list to carry on from its branch, as above, while any other tasks being built finish).

Stopping one branch's work with its own **Stop** (or **Only this branch**) marks its task as didn't-finish ("You stopped this task"). Its window
offers **Continue this task** (now, outside autopilot), **Put back to continue** (back on the list to carry on from its
branch when autopilot gets to it), **Put back in the list** (start over on a new branch) and **Remove task**. A task
that continued an existing branch has no **Put back to continue**: putting it back in the list already runs it there.

### Tasks Claude suggests while building

Claude building a task may suggest up to three other tasks in its final message (`SUGGESTED-TASK: <title> |
<description>`). They wait on the task list as suggestions, not built or planned, not even by autopilot, until you add
them to the list. Accepting one while autopilot runs keeps it out of that run until you switch it on on its card.

A suggestion starts from the main line. One that needs the work Claude just did is marked as a follow-up
(`SUGGESTED-TASK: [follow-up] <title> | …`): it is linked to that task (like a task planned to come after another),
and its card says "New branch from `feature/x` (builds on task #N)". Where it really starts is decided when it is
built:

- without gathering, from the earlier task's branch, or from the main line once that branch has been merged;
- while autopilot gathers work, from the gathering branch once the earlier task's work is in it, and it goes into the
  same batch. In a later run, it starts from the main line if the first batch was merged, or from the still-open
  gathering branch if not.

When the suggestion came from work with no task behind it (for example a job started from a branch's chat), it
starts as a new branch from that work's branch instead. The **Branch** row on the card can always change where a
suggestion starts (back to the main line, another branch, or **Continue**); that replaces the follow-up link. Taking
the earlier task off the list (**Clear finished**, or removing it) keeps its branch as the follow-up's start. There
is no need to merge a branch into the main line first just so a suggestion can build on it.

## Going to a release, branch or commit

**Go to…** in the top bar's **More ▾** menu (or Ctrl+K / ⌘K, or `/` when you're not typing in a field) finds a
release, a branch, a commit by its hash (short or full) or a commit by words from its message, and moves the picture
there: the commit is centred, rings for a moment and its panel opens. With nothing typed it lists the newest releases,
so fixing an earlier release is two steps: pick it, then **🔧 Fix v1.4…** in its panel.

The picture loads the newest 400 commits. Every release is drawn however old: one further back sits on its line before
the loaded part, with a dotted gap for the commits in between. A hash older than that is looked up in the project and
added to the picture the same way when you pick it (**No such commit** when none matches). Words are matched only
against the loaded commits' messages, not the whole history.

## Claude's sign-in

A Claude sign-in has a fixed end (about a month) that using it doesn't move, and only you can renew it, in a browser.
Each account in **Claude accounts…** has its own, so `claude auth login` in a terminal renews only the default one.

- **Sign in** (in **Claude accounts…**, or on a project's page when its account needs it) runs `claude auth login` for
  that account. The browser on Branch Space's computer opens and finishes it; from another device, open the sign-in
  page and paste the code it gives you. It says so when the account or organisation isn't the one used before.
- From three days before the end, the project's page says so, and so does a notification (**Settings → Notifications →
  Claude needs signing in**).
- When a sign-in has ended, Claude's work stops as "signed out" instead of failing, with its commits and conversation
  kept. Autopilot waits and carries on by itself once you have signed in; for other tasks the page offers **Continue**.
- Older versions of Claude Code don't say when a sign-in ends: there is no early notice then, the rest works.

## The login token

Branch Space only answers requests that carry the random token in `~/.branch-space/token` (only you can read it), so
other accounts on the computer can't use it. The address `branch-space` prints ends in `?token=…`, and the browser keeps
the token in a cookie once that address is opened. `--background` prints the same kind of address. A browser that
doesn't have the token yet shows a login page with a short code: type it into Settings → App → Log in another device
on a browser that has it and approve it, or approve it in the terminal with `branch-space --approve <code>` (or scan a QR
code from a logged-in browser, or paste the token; see [On a phone](#on-a-phone)). For `curl` and scripts, send
`Authorization: Bearer $(cat ~/.branch-space/token)`. See [Security](security.md#the-login-token).

## In the background and at login

- `branch-space --background` starts it without keeping the terminal open.
- `branch-space --stop` stops it, however it was started. If Claude or a command is running, it asks first. In a
  script, where nobody can answer, it refuses unless you add `--force`.
- **Settings → App → Start Branch Space when I log in** starts it at login.

If it doesn't start at login:

- The reason is in the app log, `~/.branch-space/logs/app.log`.
- It remembers where Node.js, git, `claude` and `gh` were when you switched it on. If you have moved them, switch it
  off and on again.
- Tokens from your terminal, such as `GH_TOKEN`, aren't saved for it. Sign in with `gh auth login` and
  `claude auth login` instead.

To remove Branch Space from your computer, see [Uninstalling](#uninstalling).

## Updates

**Settings → App updates** chooses between **Releases only** (the default) and **Every change**. An update waits until
Claude has finished, then restarts the app with the same projects open. If the new version can't be installed, the app
goes back to the one it had.

The same choice from a terminal (saved in `~/.branch-space/updates.json`, so Settings shows it too, also while the app
runs):

- `scripts/install.sh --every-change` when installing: installs the commit you cloned (the tip of `main`) instead of
  moving to the latest release, and saves **Every change**.
- `branch-space --update --every-change` or `branch-space --update --releases-only`: saves the choice, then updates.
  Plain `branch-space --update` follows the saved choice.

Switching to **Releases only** never moves the app back: on a commit newer than the latest release, it stays there
and installs the next release when it comes out. A test copy (`--home`) can't change either. While you try a branch
of your customised version, the choice is saved but nothing is updated until you go back.

### The web page after an update

The server has no build step, so a restart runs new server code at once, but the web page in `dist/` changes only
when it is built again. Every build notes what it was built from in `dist/build-info.json` (the commit, and a
fingerprint of the page's sources: `web/`, `vite.config.js`, `package.json`, `package-lock.json`).

- Every way the app restarts builds the page when its sources changed: **Update app** (`scripts/install.sh`),
  `npm run self-host` (builds on every restart), and **Restart to use the new version**, when the newer version is
  already on disk (after `branch-space --update`, or when you run `branch-space` from a checkout whose branch moved on,
  as Branch Space's own repository does after a merge). Each builds the page exactly once: `npm install
  --ignore-scripts` (so package.json's `prepare` doesn't build it too), then one `npx vite build`. The restart runs
  `npm install` only when `package-lock.json` changed.
- When the app starts (with `branch-space` or `npm run self-host`), it compares `dist/build-info.json` with the commit
  it runs. A page that is missing or built from other page sources is built again before it is served. If that fails,
  the page is served with a banner saying it is older than the app and the command that fixes it
  (`npm install --ignore-scripts && npx vite build` in the app's folder). The app log (Settings → App → App log) says what happened
  either way. A commit that changes only the server doesn't rebuild anything.
- Pages already open, say on a phone or the home-screen app, keep the JavaScript they loaded. Each answer from the
  server names the page build it serves. When that isn't the open page's own, the page reloads by itself, or, while
  something is typed into it, shows **A new version is ready – Reload** so nothing typed is lost.

`npm run dev` and a plain `node server/index.js` leave `dist/` as it is. `BRANCH_SPACE_PAGE_CHECK=1` turns the check
on for them, and `0` turns it off.

## A separate test copy

```bash
branch-space --home ~/branch-space-test ~/some-project
```

This runs a second Branch Space that keeps its settings, records and worktrees in that folder, on the next free port.
Your usual one isn't touched. Stop it with `branch-space --stop --home ~/branch-space-test`.

The projects are still the real ones: branches made and merged in a test copy are real. To experiment freely, open a
copy of the project.

## A project by its address

`branch-space https://github.com/owner/project.git` keeps its own clone of the project in `~/.branch-space/clones/`
and fetches from the remote every two minutes. The first time it waits for the clone; after that the project opens at
once from the clone it has, and the first fetch runs in the background (so an unreachable host doesn't hold it up). Local branches that are only behind move forward; ones with commits of
their own are left alone. Nothing is pushed until you create a PR or press a **Send … to GitHub** button.

## On a phone

The server only listens on `127.0.0.1`, so a phone needs a tunnel or proxy to your computer: `tailscale serve`,
`ssh -L`, or a reverse proxy such as nginx or Caddy. Tell Branch Space the address the phone uses (the **public
address**, for example `https://bs.example.org` or `https://machine.tailnet.ts.net`): in Settings → App →
**Log in another device** → **Change** (it is saved in `~/.branch-space/public-url`, one line, for every browser). That
address is then answered to, used for the login link, and printed next to the `127.0.0.1` link when Branch Space starts
(also with `--background`). It is optional: without it the page's own address is used, unless that is `localhost`
(then the page asks for the address before it shows a QR code; logging in by a code doesn't need it).

The phone's page asks you to log in once. The easiest way: it shows a short code (such as `K7QF-2MX`); on a browser
that is logged in already, open Settings → App → **Log in another device**, type that code, check which browser asked
("Chrome on Android, from …") and press **Approve**. The phone's page then opens by itself. This works on any address the
phone reaches, with no public address set. Approve only a code you see on your own phone. The code is good for 5
minutes; the phone's page gets a new one by itself.

**No browser is logged in yet** (a fresh install on a headless machine reached over SSH, where the phone is the first
device): run `branch-space --approve K7QF-2MX` on that machine, with the code the phone's page shows (the login page
prints the command with its code filled in). It says which browser asked ("Chrome on Android, from …") and asks
`Approve? [y/N]`; the default is no, and answering no denies the request. Where nobody can answer (no terminal, for
example in a script) it approves nothing unless you add `--yes`. The code may be typed any way (`k7qf2mx`, `K7QF 2MX`).
It needs the Branch Space that is running (`--port <n>` if it is not on 3001 or the next ports, `--home <folder>` for a
test copy) and exits with 0 only when the device was approved. Unknown or expired code: the phone's page makes a new one
by itself, so use the code it shows now.

Or, from a logged-in browser, press **Or show a QR code** in Settings and scan it with the phone (or copy or share the
link): it logs in one browser, once, within 5 minutes, and needs the public address when the page is at `localhost`. Or paste the token from `~/.branch-space/token`, or the whole address
`branch-space` printed. The phone then stays logged in as long as you use it at least once every 400 days. Once the page
opens on your phone, **Add to Home Screen** gives it an icon. On Android it opens full-screen only over `https://`.

`tailscale serve`, `ssh -L` and a proxy reached by IP address work as they are. If the phone's page says Branch Space
doesn't answer requests sent to a name, set that name as the public address (or add it to `~/.branch-space/allowed-hosts`,
one per line) and reload.

**A proxy that anyone on the internet can reach** leaves the login token as the only thing stopping strangers from running
commands on your computer. Add basic auth or SSO at the proxy, an IP allowlist, or use a VPN such as Tailscale or WireGuard
instead; always use HTTPS, and have the proxy set `X-Forwarded-Proto` so the login cookie is `Secure`. Examples for nginx and
Caddy with basic auth are in [Security](security.md#a-proxy-reachable-from-the-internet).

## Project environments

Each task works in its own copy of the project, so installed packages have to come from somewhere. What Branch Space
does depends on the toolchain:

| Toolchain | In a branch's copy |
|---|---|
| uv, pixi, Poetry | Claude runs everything through the tool, which builds the copy's own environment |
| conda, venv | Your environment is used as it is; packages a branch adds go into a small environment of its own on top |
| Node | Chat commands, Console jobs and terminals install from the lock file first (npm, pnpm, Yarn or Bun); in a task, Claude runs the install |
| Rust, Go, C/C++ | No setup by Branch Space, but Claude is told the commands to use and how a new package goes into the branch's own dependency list |
| Others (a plain Makefile, Maven, Gradle, …) | Not recognised yet: Claude works out from the project's files how to run them |

Toolchains are found from the project's files, in its top folder and one folder down (such as a `web/` frontend beside
Python code): `package.json` (npm, pnpm, Yarn or Bun from the lock file or `packageManager`), `Cargo.toml`, `go.mod`
and `CMakeLists.txt` (with vcpkg or Conan when their files are there). Claude is told never to install anything
globally and to name new packages in its summary, so the branch panel's package list and the merge warning work for
every toolchain.

Copies of *other* projects' branches that a command uses (a library beside this project, say) get the same Node
install from their own lock file. When a new commit's lock file matches an earlier copy's, that copy's `node_modules`
is hard-linked in instead, which takes a moment and almost no disk space.

The project's **own folder** (your checkout, where the main line's chat commands and Console jobs run) is never
installed into. When its dependencies clearly aren't installed, a command there starts with one `Branch Space:` line
saying what is missing and the exact command to install it from the lock file (the chat's Claude is told too), then
runs as usual. This looks only at which files exist (no package manager is run), in the top folder and one folder down:

| Ecosystem | Said when | Install command given |
|---|---|---|
| npm, pnpm, Yarn (classic and Berry), Bun | a lock file and no `node_modules` (nor Yarn's `.pnp.cjs`) | `npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile` / `--immutable`, `bun install --frozen-lockfile` |
| uv | `uv.lock` and no `.venv` (unless `UV_PROJECT_ENVIRONMENT` is set) | `uv sync` |
| Poetry | `poetry.lock` and no `.venv` nor environment in Poetry's cache (unless Poetry is set not to make one) | `poetry install` |
| pixi | `pixi.toml` / `pixi.lock` and no `.pixi/envs` (unless environments are detached) | `pixi install` |
| conda | `environment.yml` names an environment that isn't on this computer | `conda env create -f environment.yml` |
| venv | a venv folder set in Settings, inside the project, is missing and there is a `requirements.txt` | `python -m venv … && … -m pip install -r requirements.txt` |

At the top folder the Python side goes by **How the code runs**: a conda environment or venv that is found means nothing
is said. Cargo and Go fetch their dependencies when building, so they get no line; other ecosystems (a plain
`requirements.txt` without a venv set, Maven, Gradle, …) aren't covered and say nothing rather than guess.

**Settings → Project → How the code runs** picks the Python environment (guessed from the project's files at first) and
sets environment variables for the project's commands. Files git doesn't track, such as `.env` or data, can be brought
along into each copy, also from Settings.

## The computer's load

The Console's status line (under its tabs) and the strip beside a job's slot picker show the computer's memory, CPU and
graphics card memory right now, such as `RAM 3.6/15.2 GB   CPU 2%   VRAM 0.7/8.0 GB` (used out of the total; several
cards are `VRAM 1`, `VRAM 2`). The graphics card shows only when `nvidia-smi` can read it. Each part keeps its width as
the numbers change, and turns to the warning colour when it runs low. Claude in the chat is told the same numbers with
each message, so it can suggest queueing a heavy command or waiting.

**Memory pressure (swapping)** is watched on **Linux only**: from `/proc/pressure/memory` (the `some avg10` value, 10% or
more), or on kernels without it from the swap-in/out rate in `/proc/vmstat` (about 1 MB/s or more), and swap that is
in use and nearly full. It must last about three readings (about 9 seconds) to show and about five quiet ones to go, so
it doesn't flicker. Then the RAM part is tagged `swapping`, the strip shows a warning, and Claude is told. The amount
of swap used is never shown: on Linux it is mostly idle pages and stays high long after the pressure is over. On macOS
and Windows, or when those files can't be read, there is no pressure warning (the strip's hover text says so).

## Environment variables

These configure Branch Space itself.

| Variable | Default | |
|---|---|---|
| `BRANCH_SPACE_HOME` | `~/.branch-space` | Where Branch Space keeps its data; the same as `--home` |
| `BRANCH_SPACE_USE_API_KEY` | off | `1` lets Claude use `ANTHROPIC_API_KEY` instead of your subscription |
| `BRANCH_SPACE_NO_OPEN` | off | `1` doesn't open the browser; the same as `--no-open` |
| `PORT` | `3001` | Port to use; the same as `--port` |
| `DEFAULT_BRANCH` | GitHub's default, then `main`, `master`, … | The main line, when none is chosen in Settings |
| `CLAUDE_MODEL` | Claude Code's default | Model to use when none is chosen in Settings |
| `CLAUDE_ALLOWED_TOOLS` | `Bash,Read,Edit,Write,Glob,Grep,TodoWrite` | Tools Claude may use without asking |
| `CLAUDE_BIN`, `GH_BIN` | `claude`, `gh` | Paths to the Claude Code and GitHub CLIs |
| `REMOTE_SYNC_SECONDS` | `120` | How often to fetch a project opened by its address; `0` turns it off |
| `PR_CHECK_SECONDS` | `120` | How often to check open PRs; `0` turns it off |
| `BRANCH_SPACE_PAGE_CHECK` | on with `branch-space` and `npm run self-host` | `1` builds the web page again at start when it is older than the app, `0` never (see [The web page after an update](#the-web-page-after-an-update)) |
| `BRANCH_SPACE_GIT_AT_ONCE` | the number of CPU cores, 4 to 16 | How many local git processes run at the same time (fetch and push don't count) |
| `DATA_DIR` | `~/.branch-space/<project>` | Job records, Claude's logs and worktrees of the project given when it starts (other projects keep the default) |
| `CLONE_DIR` | `~/.branch-space/clones/<name>-<hash>` | Where the clone goes when the project given when it starts is an address |

## Uninstalling

```bash
branch-space --uninstall
```

It first lists what it will remove and what it leaves alone, and warns about work that would be lost: worktrees
with uncommitted changes, and downloaded projects (`~/.branch-space/clones`) with commits that were never pushed.
Chats, task records, Console output and logs go too. Then it asks. In a script, where nobody can answer, it refuses
unless you add `--force`.

Once you say yes, it:

1. turns off starting at login (the systemd user service `branch-space.service`, the
   `~/.config/autostart/branch-space.desktop` entry, or the Mac launch agent),
2. stops the running Branch Space, as `branch-space --stop` does (asking first if Claude or a command is busy, unless
   `--force`),
3. runs `git worktree remove` for Claude's worktrees in each project it knows, then `git worktree prune`,
4. removes the `branch-space` command link, but only if it leads to a Branch Space copy,
5. deletes `~/.branch-space`.

It keeps your project folders and all their branches (Branch Space's are `feature/*`, `autopilot/*` and `resolve/*`),
each project's committed `.branch-space/` folder, your `claude` and `gh` sign-ins, and a Branch Space checkout outside
`~/.branch-space` (such as one you run with `npm run self-host`). The summary at the end shows how to delete those
branches or the `.branch-space/` folder if you want to.

With `--home <folder>` it removes only that test copy. It leaves the login starter and the command link of your main
Branch Space alone.

Windows isn't supported yet: the command lists the steps below instead.

### By hand

If the command is gone or broken:

```bash
systemctl --user disable branch-space.service              # Linux with systemd
rm ~/.config/systemd/user/branch-space.service && systemctl --user daemon-reload
rm ~/.config/autostart/branch-space.desktop                # Linux without systemd
rm ~/Library/LaunchAgents/branch-space.login.plist         # Mac
branch-space --stop                                        # or Ctrl-C where it runs
rm "$(command -v branch-space)"                            # the link install.sh made (npm's global bin, or ~/.local/bin)
rm -rf ~/.branch-space
git worktree prune                                         # in each project you opened, after deleting the folder
```

On Windows: stop it, turn off **Start Branch Space when I log in** in Settings → App, run `npm uninstall -g
branch-space`, delete the `.branch-space` folder in your user folder, then run `git worktree prune` in each project.
