#!/usr/bin/env bash
# Run Branch Space on its own repository, from a pinned copy of `main`.
#
# The server must not run from the checkout it is editing, or every merge would change code under it. This keeps
# a detached worktree at $RUNNER, updates it to the latest `main`, builds it, and serves this repo from it.
# Run it again after merging changes into main to "deploy" them (running Claude jobs are marked interrupted).
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
RUNNER="${RUNNER:-$HOME/.branch-space/runner-$(basename "$REPO")}"
BRANCH="${BRANCH:-main}"

if [ ! -e "$RUNNER/.git" ]; then
  mkdir -p "$(dirname "$RUNNER")"
  git -C "$REPO" worktree add --detach "$RUNNER" "$BRANCH"
else
  git -C "$RUNNER" checkout --quiet --detach "$BRANCH"
fi
echo "Runner at $(git -C "$RUNNER" log -1 --format='%h %s')"

cd "$RUNNER"
npm install --silent --no-audit --no-fund
npx vite build --logLevel warn
exec node server/index.js "$REPO"
