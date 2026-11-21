# Branch Space

Git branches drawn as lines flowing through space. Claude writes the code.

- **Click a commit dot** or **"New branch from here"** on a branch. Describe what the branch should do, and Claude
  starts working on it in the background. While it works, the branch pulses grey.
- **Colours**: when idle, every branch is coloured by whether it merges cleanly into the default branch
  (green), conflicts with it (red), or is already merged (dim). While you **drag a branch's end-dot**, every other
  branch is recoloured relative to the branch you are dragging.
- **Drop** it on another branch to merge it into that branch. If they conflict, you can let Claude resolve the
  conflict on a new `resolve/…` branch, then drag that branch in.
- The side panel shows Claude's task, its live activity, its final summary and cost, and the commits and diffstat.

## Run

```bash
npm install
npm run demo-repo              # optional: creates ~/branch-space-demo with a few branches
REPO=~/branch-space-demo npm run dev
```

Open http://localhost:5173. For a production build, run `npm run build && REPO=… npm start`, then open
http://127.0.0.1:3001.

To develop Branch Space with Branch Space, run `npm run self-host`. It serves this repo from a pinned copy of
`main` (so merges don't change the code under the running server). Run it again to pick up what you have merged.

`REPO` must be a local clone. The app works on its local branches; it does not push or fetch yet.

Requirements: Node 18+, git ≥ 2.38 (for `git merge-tree --write-tree`), and the `claude` CLI logged in with
`claude auth login` (a claude.ai subscription).

Billing: jobs use the CLI's subscription login. `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are removed from
Claude's environment unless you set `BRANCH_SPACE_USE_API_KEY=1`. The dollar figure in the side panel is the CLI's
estimate at API prices, not a charge.

### Settings (environment variables)

| Variable | Default | |
|---|---|---|
| `REPO` | — | Repository to show (or pass it as the first argument to `server/index.js`) |
| `PORT` | `3001` | API port |
| `DEFAULT_BRANCH` | `main`/`master`/… | Branch used for the idle colouring |
| `DATA_DIR` | `~/.branch-space/<repo>` | Job records, Claude logs and temporary worktrees |
| `CLAUDE_MODEL` | CLI default | Passed to `claude --model` |
| `CLAUDE_ALLOWED_TOOLS` | `Bash,Read,Edit,Write,Glob,Grep,TodoWrite` | Tools Claude may use without asking |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code CLI |

## How it works

```
web/ (React, SVG)  ⇄  /api + /ws  ⇄  server/ (Express)  ⇄  local git repo
                                          └─ one `claude -p` process per job, each in its own git worktree
```

- `server/repo.js`: reads branches and commits, checks merges with `git merge-tree` (no checkout needed;
  results are cached per commit pair), and performs merges. If the target branch is checked out, it merges in
  that working copy so the files stay in sync; otherwise it uses `commit-tree` + `update-ref`.
- `server/jobs.js`: creates the branch and a worktree, then runs Claude Code headless
  (`--output-format stream-json`) in it, streams its activity to the UI, commits anything left uncommitted, and
  removes the worktree.
- `web/src/layout.js`: assigns each branch the commits on its first-parent chain, packs branches into lanes,
  and draws S-curves where branches fork and merge.

## Safety

Claude runs **on this machine** with `acceptEdits` and the tools in `CLAUDE_ALLOWED_TOOLS` (including Bash), inside
a worktree under `DATA_DIR`. That is fine for your own repos. For anything less trusted, run the server in a
container. The server listens on 127.0.0.1 only and has no authentication.

## Not done yet

- GitHub sync: fetch, push branches, open or merge PRs
- Answering Claude's questions mid-task (for now it is told to decide and note its assumptions)
- Follow-up tasks on an existing branch, deleting branches, cancelling a running job
- Stable lanes: lanes can reshuffle when branches are added or removed
- 3D view
