#!/usr/bin/env bash
# Installs (or updates) the `branch-space` command from this copy of Branch Space:
#   git clone https://github.com/aikkala/branch-space.git ~/.branch-space/app && ~/.branch-space/app/scripts/install.sh
# Running it again (or `branch-space --update`) picks up a newer version after `git pull`.
# A copy just downloaded first moves to the newest release (a version such as v1.4), so new installs get only
# released versions: see scripts/start-on-release.mjs. Updates and version switches install the copy as it is.
set -euo pipefail
cd "$(dirname "$0")/.."

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "Branch Space needs $1. $2" >&2; exit 1; }
}
need git "Install it from https://git-scm.com and run this again."
need node "Install Node.js 18 or newer from https://nodejs.org and run this again."
need npm "It comes with Node.js: reinstall Node.js from https://nodejs.org."
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)'; then
  echo "Branch Space needs Node.js 18 or newer; this computer has $(node --version)." >&2
  exit 1
fi

# Fresh download: start on the newest release, then run that release's own install script.
if [ -z "${BRANCH_SPACE_STARTED_ON_RELEASE:-}" ]; then
  moved=0
  node scripts/start-on-release.mjs || moved=$?
  if [ "$moved" = 10 ]; then
    BRANCH_SPACE_STARTED_ON_RELEASE=1 exec bash scripts/install.sh "$@"
  fi
fi

echo "Installing Branch Space from $(pwd)…"
npm install --no-audit --no-fund --loglevel=error
npm link --no-audit --no-fund --loglevel=error >/dev/null

BIN_DIR="$(npm prefix -g)/bin"
echo
if command -v branch-space >/dev/null 2>&1; then
  echo "Done. Start it with:  branch-space"
else
  echo "Done, but $BIN_DIR isn't on your PATH yet. Add it, or start Branch Space with:"
  echo "  $BIN_DIR/branch-space"
fi
if ! command -v claude >/dev/null 2>&1; then
  echo
  echo "Branch Space uses Claude Code, which isn't installed yet: see https://claude.com/claude-code,"
  echo "then sign in with:  claude auth login"
fi
