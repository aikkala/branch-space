#!/usr/bin/env bash
# Run Branch Space on its own repository, from a pinned copy of `main`.
#
# The server must not run from the checkout it is editing, or every merge would change code under it. This keeps
# a detached worktree at $RUNNER, updates it to the latest `main`, builds it, and serves this repo from it.
#
# When `main` has moved on, the app shows an "Update app" button. Pressing it makes the server exit with code 75
# once no Claude jobs are running; this script then moves the pinned copy to the latest `main`, rebuilds it and
# starts the server again. If the new version fails to install or build, it goes back to the previous one.
# Running the script again by hand also picks up what you have merged (running Claude jobs are marked interrupted).
set -euo pipefail

# Everything is inside a function so bash has read the whole script before running it: merges can change this
# file while the server is running.
main() {
  local REPO RESTART=75 previous code
  REPO="$(cd "$(dirname "$0")/.." && pwd)"
  RUNNER="${RUNNER:-$HOME/.branch-space/runner-$(basename "$REPO")}"
  BRANCH="${BRANCH:-main}"

  if [ ! -e "$RUNNER/.git" ]; then
    mkdir -p "$(dirname "$RUNNER")"
    git -C "$REPO" worktree add --detach "$RUNNER" "$BRANCH"
  fi

  while true; do
    previous="$(git -C "$RUNNER" rev-parse HEAD)"
    git -C "$RUNNER" checkout --quiet --detach "$BRANCH"
    echo "Runner at $(git -C "$RUNNER" log -1 --format='%h %s')"
    if ! build "$RUNNER"; then
      if [ "$(git -C "$RUNNER" rev-parse HEAD)" = "$previous" ]; then
        echo "Could not build Branch Space." >&2
        exit 1
      fi
      echo "The latest $BRANCH could not be built; going back to the version that was running." >&2
      git -C "$RUNNER" checkout --quiet --detach "$previous"
      build "$RUNNER"
    fi

    code=0
    (cd "$RUNNER" && BRANCH_SPACE_UPDATE_BRANCH="$BRANCH" node server/index.js "$REPO") || code=$?
    [ "$code" -eq "$RESTART" ] || exit "$code"
    echo "Updating Branch Space to the latest $BRANCH…"
  done
}

build() {
  (cd "$1" && npm install --silent --no-audit --no-fund && npx vite build --logLevel warn)
}

main "$@"
exit
