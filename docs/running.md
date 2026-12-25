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

### Setting up a project

The first time a project is opened, its page shows a **Set up this project** card in the picture's top-right corner
(across the top on a phone). It isn't a window and doesn't block the picture. It shows the few choices that matter
most, each already on a sensible default, and changing one there changes the same setting as in Settings:

- **Building branches**: the Claude model and reasoning level that builds branches (Settings → Claude → Claude
  models, for every project).
- **Claude picks each task's model**: whether planning suggests a model for each task (same place).
- **Autopilot carries on after a usage limit** (Settings → Project → Autopilot, for this project).

**Looks good** (or ×) keeps them and **Open Settings** opens Settings at the Claude models. Either way the card
doesn't come back for that project, on any device or after a restart: it is remembered in the project's data folder
(`setup.json` in `~/.branch-space/<project>/`). Projects already in use before the card existed (with tasks, jobs,
or Branch Space work in their main line) never show it.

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
on a browser that has it and approve it (or scan a QR code from there, or paste the token; see [On a phone](#on-a-phone)). For `curl` and scripts, send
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

Switch it off before you remove Branch Space from your computer.

## Updates

**Settings → App updates** chooses between **Releases only** (the default) and **Every change**. An update waits until
Claude has finished, then restarts the app with the same projects open. If the new version can't be installed, the app
goes back to the one it had.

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
minutes; the phone's page gets a new one by itself. Or press **Or show a QR code** there and scan it with the phone (or
copy or share the link): it logs in one browser, once, within 5 minutes, and needs the public address when the page is at
`localhost`. Or paste the token from `~/.branch-space/token`, or the whole address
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
| `BRANCH_SPACE_GIT_AT_ONCE` | the number of CPU cores, 4 to 16 | How many local git processes run at the same time (fetch and push don't count) |
| `DATA_DIR` | `~/.branch-space/<project>` | Job records, Claude's logs and worktrees of the project given when it starts (other projects keep the default) |
| `CLONE_DIR` | `~/.branch-space/clones/<name>-<hash>` | Where the clone goes when the project given when it starts is an address |
