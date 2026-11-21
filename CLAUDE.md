# Branch Space

Git branches drawn as flowing lines; Claude Code jobs build each branch. See README.md for the feature overview.

## Layout

- `bin/branch-space.js` — the installed command: start screen (`server/launcher.js`, `server/projects.js`), then
  runs `server/index.js` for the chosen project; exit code 76 from it means "back to the start screen".
- `server/` — Node (ESM, no build step). `index.js` HTTP + WebSocket API, `repo.js` git reads/merges,
  `jobs.js` runs headless `claude -p` jobs in per-branch worktrees, `remote.js` clones/fetches when `REPO` is a URL.
- `web/src/` — React 18 + Vite, plain JSX (no TypeScript). The graph is hand-written SVG; `layout.js` positions it.
- Tests: `npm test` (Node's built-in runner, `server/*.test.js`).

## Checking your work

Run these before committing:

```bash
npm install          # job worktrees start without node_modules
node --check server/index.js server/repo.js server/jobs.js server/git.js server/remote.js
npm test
npx vite build
```

Do not start the server on port 3001: the user's own instance runs there (from a separate pinned copy, see
`scripts/self-host.sh`).

## Conventions

- Keep dependencies minimal; ask before adding a UI framework or state library.
- Colours go in the CSS variables in `web/src/styles.css`, not inline.
- The UI is for people who don't read code: user-facing text should be plain language, with no git jargon where avoidable.
