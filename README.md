# Branch Space

Branch Space is a local web app that draws your project's git branches as flowing lines and has
[Claude Code](https://claude.com/claude-code) build them. Describe what you want, and Claude works on it in the
background, on its own branch. When it's done, you review the result and drag the branch onto `main` to merge it.

![Branches drawn as lines, with a finished branch's panel open on the right](docs/images/branch-space.png)

## Why use it

Running several Claude Code sessions at once soon means juggling terminals, worktrees and half-finished branches.
Branch Space puts all of it in one picture: what Claude is working on, what is done, and what merges cleanly.

- **Parallel work, kept apart.** Every task gets its own branch and worktree, so tasks don't get in each other's way
  or touch your project folder.
- **Merging by drag and drop.** Colours show which branches merge cleanly and which conflict. Claude can resolve the
  conflicts.
- **Task list and autopilot.** Queue up tasks and let Claude plan the order, pick a model for each and build them one
  after another. It can wait for your usage limit to reset and then carry on.
- **Review without reading every line.** See what was asked, what changed, the evidence that it works and the few
  spots worth a closer look.
- **Chat and Console.** Ask Claude about any branch, and run scripts, long jobs and terminals on that branch's code.
- **GitHub.** Create, review and accept PRs, turn issues into tasks and publish releases.
- **Code Space.** Explore the code itself as a zoomable map, and see what a branch changed on it.

It works with any git project, whatever the language. GitHub is optional.

## Install

You need:

- Linux or macOS (Windows support is partial: no built-in terminals or start at login)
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

## Run

```bash
branch-space                 # choose a project in the browser
branch-space ~/my-project    # open a project straight away
branch-space --background    # keep running after the terminal closes
branch-space --stop          # stop it
```

Your browser opens on the start screen, where you can open a folder, download a repository or start a new project.
Several projects can be open at once.

To build something, press **+ New task**, or select a branch and press **New branch from here**. The branch pulses
while Claude works on it. Click it to follow along, chat about it, review it or merge it.

`branch-space --help` lists every option. [Running Branch Space](docs/running.md) covers starting at login, separate
test copies and environment variables.

## Customise

Branch Space can change itself. Press **Customise Branch Space…** on the start screen, and it opens its own code as a
project. Describe the change, let Claude build it, then switch the app to your version. You can go back to the
official one at any time, and suggest your change for everyone with a PR.
See [Customising Branch Space](docs/customising.md).

## Good to know

- **Claude runs commands on your computer.** It edits files and uses Bash without asking for each step. Worktrees keep
  tasks apart, but they are not a sandbox. For code you don't trust, run Branch Space in a container.
- **It is only reachable from your own computer.** The server listens on `127.0.0.1` and has no login, so don't expose
  it to a network you don't trust.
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
