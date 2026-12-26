# Branch Space

Branch Space is a local web app that draws your project's git branches as flowing lines and has
[Claude Code](https://claude.com/claude-code) build them. Describe what you want, and Claude works on it in the
background, on its own branch. When it's done, you review the result and drag the branch onto `main` to merge it.

![Branches drawn as lines, with a finished branch's panel open on the right](docs/images/branch-space.png)

## Why use it

Claude Code makes it easy to work on five branches across three repos at once, and just as easy to lose track of what
Claude is doing and which version of the code your jobs are running. Branch Space shows both.

- **Every task is a branch in a live graph.** See where it forked, what Claude is doing right now, which steps of its
  plan are done, and what is merged, conflicts or still needs review.
- **Know what each job ran on.** Every job records the commit it ran on and the branches of other repos it used. Rerun
  it on another branch, ask Claude why a run failed, and have it compare the runs.
- **Parallel work, kept apart.** Each task has its own git worktree, so tasks don't get in each other's way or touch
  your project folder.
- **Merging by drag and drop.** Drop one branch on another to merge it. Claude can resolve the conflicts.
- **Task list and autopilot.** Give it a list of tasks. Claude plans the order, picks a model for each, suggests
  combining tasks that belong together, and builds them.
- **Review without reading every line.** See what was asked, what changed, the evidence that it works and the few
  spots worth a closer look.
- **GitHub.** Create, review and accept PRs, turn issues into tasks and publish releases.
- **Code Space.** See the architecture as a zoomable map: which classes and functions exist, how they connect, and what
  a branch or PR changed.

It works with any git project, whatever the language. GitHub is optional.

## Install

You need:

- Linux (the only supported system for now)
- [Node.js](https://nodejs.org) 18.17 or newer
- git 2.38 or newer
- [Claude Code](https://claude.com/claude-code), signed in with `claude auth login`
- optional: the [GitHub CLI](https://cli.github.com), signed in with `gh auth login`, for PRs and issues

Then:

```bash
git clone https://github.com/aikkala/branch-space.git ~/.branch-space/app && ~/.branch-space/app/scripts/install.sh
```

This installs the latest release and adds the `branch-space` command. Later, an **Update app** button appears in the
app when there is a new release; `branch-space --update` does the same from a terminal.
Add `--every-change` after `install.sh` to install and follow every change on `main` instead (see
[Updates](docs/running.md#updates)).

## Run

```bash
branch-space                 # choose a project in the browser
branch-space ~/my-project    # open a project straight away
branch-space --background    # keep running after the terminal closes
branch-space --stop          # stop it
```

Your browser opens on the start screen, where you can open a folder, download a repository or start a new project.
Several projects can be open at once.
The address `branch-space` prints (and opens) carries a login token. If the browser ever asks for it (an old tab, a
bookmark, the home-screen app, another browser), open that address again or paste the contents of `~/.branch-space/token`.

To build something, press **+ New task**, or select a branch and press **New branch from here**. The branch pulses
while Claude works on it. Click it to follow along, chat about it, review it or merge it.

`branch-space --help` lists every option. [Running Branch Space](docs/running.md) covers starting at login, separate
test copies and environment variables.
To remove it again, run `branch-space --uninstall` (see [Uninstalling](docs/running.md#uninstalling)).

## Customise

Branch Space can change itself. Press **Customise Branch Space…** on the start screen, and it opens its own code as a
project. Describe the change, let Claude build it, then switch the app to your version. You can go back to the
official one at any time, and suggest your change for everyone with a PR.
See [Customising Branch Space](docs/customising.md).

## Good to know

- **Claude runs commands on your computer.** It edits files and uses Bash without asking for each step. Worktrees keep
  tasks apart, but they are not a sandbox. For code you don't trust, run Branch Space in a container.
- **It is only reachable from your own computer.** The server listens on `127.0.0.1` and needs the login token in
  `~/.branch-space/token`. The address `branch-space` prints carries it. Don't expose it to a network you don't trust.
  Other web sites open in your browser, and other accounts on the computer, can't use it.
  [Security](docs/security.md) explains what protects it and what doesn't.
- **It uses your Claude subscription.** API keys in your environment are ignored unless you set
  `BRANCH_SPACE_USE_API_KEY=1`. Costs shown in the app are estimates at API prices, not charges.
- **Its own data is in `~/.branch-space`**: settings, task records, logs and Claude's worktrees.

## More

- [Running Branch Space](docs/running.md)
- [Customising Branch Space](docs/customising.md)
- [Code Space](docs/code-space.md) and [Evidence](docs/evidence.md): how these two features work
- [Developing Branch Space](docs/development.md)

Found a bug or have an idea? Use **Settings → App → Report an issue…**, or open an
[issue on GitHub](https://github.com/aikkala/branch-space/issues).

## License

MIT, see [LICENSE](LICENSE).
