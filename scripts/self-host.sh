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
#
# `npm run self-host -- --background` starts it without keeping the terminal open, and `npm run self-host -- --stop`
# (or `branch-space --stop`) ends it. BRANCH_SPACE_STARTED ('background' or 'login') says nobody watches this run: it then
# doesn't start next to a Branch Space that runs already, and what it prints only goes to the app log.
#
# Everything it prints (its messages, the build's output and the server's) is also kept in the app log,
# ~/.branch-space/logs/app.log, which the page shows in Settings → App → App log (see server/appLog.js). So when the
# page can't be reached during an update, what happened can still be read there afterwards.
set -euo pipefail

# Everything is inside a function so bash has read the whole script before running it: merges can change this
# file while the server is running.
main() {
  local REPO RESTART=75 previous previous_branch branch code=0 note=""
  REPO="$(cd "$(dirname "$0")/.." && pwd)"
  case " $* " in
    *" --background "* | *" --stop "*) exec node "$REPO/bin/branch-space.js" --self-host "$@" ;;
  esac
  RUNNER="${RUNNER:-$HOME/.branch-space/runner-$(basename "$REPO")}"
  BRANCH_FILE="$RUNNER.branch"
  branch="${BRANCH:-main}"
  LOG="${BRANCH_SPACE_LOG_FILE:-${BRANCH_SPACE_HOME:-$HOME/.branch-space}/logs/app.log}"
  mkdir -p "$(dirname "$LOG")"
  # Print as before (on 3 and 4), and keep it in the app log.
  if [ -n "${BRANCH_SPACE_STARTED:-}" ]; then exec 3>/dev/null 4>/dev/null; else exec 3>&1 4>&2; fi
  exec > >(stamp command info 3) 2> >(stamp command error 4)

  # Note that Branch Space runs here, so --stop and --background know it, also while it is being built.
  NOTE="${BRANCH_SPACE_HOME:-$HOME/.branch-space}/running/$$.json"
  trap 'rm -f "$NOTE"' EXIT
  node "$REPO/server/running.js" start "$$" "${PORT:-3001}" || code=$?
  if [ "$code" -eq 10 ]; then exit 0; fi # it runs already

  # (Started at login with the branch it was started from before, which may be gone by now.)
  if [ "$branch" != main ] && ! git -C "$REPO" rev-parse --verify -q "$(ref_of "$branch")^{commit}" >/dev/null \
    && git -C "$REPO" rev-parse --verify -q "refs/heads/main^{commit}" >/dev/null; then
    note="$(label "$branch") no longer exists, so the app runs from main."
    echo "$note"
    branch=main
  fi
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
      BRANCH_SPACE_TRIES_REFS=1 BRANCH_SPACE_UPDATE_NOTE="$note" BRANCH_SPACE_LOG_BY_PARENT=1 \
      node server/index.js "$REPO" > >(stamp server info 3) 2> >(stamp server error 4)) || code=$?
    note=""
    if [ "$code" -ne "$RESTART" ]; then
      [ "$code" -eq 0 ] || echo "Branch Space stopped (exit code $code)." >&2
      exit "$code"
    fi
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

# Copy each line read to file descriptor $3 and add it to the app log as an entry from $1 at level $2 (the format
# server/appLog.js reads). The log becomes app.log.1 once it grows past about a megabyte.
stamp() {
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    printf '%s\n' "$line" >&"$3"
    [ -n "${line//[[:space:]]/}" ] || continue
    if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 1048576 ]; then mv -f "$LOG" "$LOG.1"; fi
    printf '%s [%s] %s: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$1" "$2" "$line" >> "$LOG"
  done
}

# Install without package.json's scripts (its "prepare" would build the page too), then build the page once, here, so
# a page that doesn't build always fails the update, whether or not ignore-scripts is set. As in scripts/install.sh.
build() {
  (cd "$1" && npm install --ignore-scripts --silent --no-audit --no-fund && npx vite build --logLevel warn)
}

main "$@"
exit
