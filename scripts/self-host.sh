#!/usr/bin/env bash
# Run Branch Space on its own repository, from a pinned copy of a branch (`main` unless you choose another).
#
# The server must not run from the checkout it is editing, or every merge would change code under it. This keeps
# a detached worktree at $RUNNER, updates it to the latest version of the chosen branch, builds it, and serves this
# repo from it.
#
# When the branch has moved on, the app shows an "Update app" button. Pressing it makes the server exit with code
# 75 once no Claude jobs are running; this script then moves the pinned copy to the latest version, rebuilds it and
# starts the server again. The app can also be switched to run from ("try") another branch ("Try this branch" in the
# side panel): the server writes that branch's name to $BRANCH_FILE before exiting with code 75. It can also write a
# full ref there: refs/remotes/origin/<branch> for a branch downloaded from GitHub, or refs/branch-space/pr/<n> for an
# open PR's downloaded code. If the new version fails to install or build, it goes back to the previous one (and the
# previous branch).
#
# Running the script by hand starts from `main` again (or from $BRANCH if set) and picks up what you have merged
# (running Claude jobs are marked interrupted).
set -euo pipefail

# Everything is inside a function so bash has read the whole script before running it: merges can change this
# file while the server is running.
main() {
  local REPO RESTART=75 previous previous_branch branch code note=""
  REPO="$(cd "$(dirname "$0")/.." && pwd)"
  RUNNER="${RUNNER:-$HOME/.branch-space/runner-$(basename "$REPO")}"
  BRANCH_FILE="$RUNNER.branch"
  branch="${BRANCH:-main}"

  if [ ! -e "$RUNNER/.git" ]; then
    mkdir -p "$(dirname "$RUNNER")"
    git -C "$REPO" worktree add --detach "$RUNNER" "$branch"
  fi
  echo "$branch" > "$BRANCH_FILE"
  previous_branch="$branch"

  while true; do
    branch="$(head -n1 "$BRANCH_FILE" 2>/dev/null || true)"
    if [ -z "$branch" ] || ! git -C "$REPO" rev-parse --verify -q "$(ref_of "$branch")^{commit}" >/dev/null; then
      [ -n "$branch" ] && note="$(label "$branch") no longer exists, so the app runs from $(label "$previous_branch")."
      branch="$previous_branch"
      echo "$branch" > "$BRANCH_FILE"
    fi

    previous="$(git -C "$RUNNER" rev-parse HEAD)"
    git -C "$RUNNER" checkout --quiet --detach "$(ref_of "$branch")"
    echo "Runner on $(label "$branch") at $(git -C "$RUNNER" log -1 --format='%h %s')"
    if ! build "$RUNNER"; then
      if [ "$(git -C "$RUNNER" rev-parse HEAD)" = "$previous" ]; then
        echo "Could not build Branch Space." >&2
        exit 1
      fi
      if [ "$branch" = "$previous_branch" ]; then
        note="The latest version of $(label "$branch") could not be built, so the app is still running the version it had before."
      else
        note="The app could not be built from $(label "$branch"), so it is still running from $(label "$previous_branch")."
      fi
      echo "$note" >&2
      branch="$previous_branch"
      echo "$branch" > "$BRANCH_FILE"
      git -C "$RUNNER" checkout --quiet --detach "$previous"
      build "$RUNNER"
    fi
    previous_branch="$branch"

    code=0
    # BRANCH_SPACE_TRIES_REFS: this script can run from a downloaded branch or PR (a full ref in $BRANCH_FILE).
    (cd "$RUNNER" && BRANCH_SPACE_UPDATE_BRANCH="$branch" BRANCH_SPACE_BRANCH_FILE="$BRANCH_FILE" \
      BRANCH_SPACE_TRIES_REFS=1 BRANCH_SPACE_UPDATE_NOTE="$note" node server/index.js "$REPO") || code=$?
    note=""
    [ "$code" -eq "$RESTART" ] || exit "$code"
    echo "Restarting Branch Space from the latest $(label "$(head -n1 "$BRANCH_FILE" 2>/dev/null || echo "$branch")")…"
  done
}

# A branch name, or a full ref (refs/…) as it is.
ref_of() {
  case "$1" in
    refs/*) echo "$1" ;;
    *) echo "refs/heads/$1" ;;
  esac
}

# What to call it in messages: the branch, origin/<branch> or "PR #<n>".
label() {
  case "$1" in
    refs/branch-space/pr/*) echo "PR #${1##*/}" ;;
    refs/remotes/*) echo "${1#refs/remotes/}" ;;
    refs/heads/*) echo "${1#refs/heads/}" ;;
    *) echo "$1" ;;
  esac
}

build() {
  (cd "$1" && npm install --silent --no-audit --no-fund && npx vite build --logLevel warn)
}

main "$@"
exit
