#!/usr/bin/env bash
# Installs (or updates) the `branch-space` command from this copy of Branch Space:
#   git clone https://github.com/aikkala/branch-space.git ~/.branch-space/app && ~/.branch-space/app/scripts/install.sh
# Running it again (or `branch-space --update`) picks up a newer version after `git pull`.
# A copy just downloaded first moves to the newest release (a version such as v1.4), so new installs get only
# released versions: see scripts/start-on-release.mjs. Updates and version switches install the copy as it is.
#
# --every-change: install the version downloaded (the tip of main) instead, and have later updates follow every
# change ("Every change" in Settings → App updates), saved as your own choice.
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  echo "Usage: scripts/install.sh [--every-change]"
  echo "  --every-change   Install the newest change instead of the latest release, and have updates follow every change"
}
every_change=0
for arg in "$@"; do
  case "$arg" in
    --every-change) every_change=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "Branch Space needs $1. $2" >&2; exit 1; }
}
need git "Install it from https://git-scm.com and run this again."
need node "Install Node.js 18.17 or newer from https://nodejs.org and run this again."
need npm "It comes with Node.js: reinstall Node.js from https://nodejs.org."
if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 18 || (a === 18 && b >= 17) ? 0 : 1)'; then
  echo "Branch Space needs Node.js 18.17 or newer; this computer has $(node --version)." >&2
  exit 1
fi

# Fresh download: start on the newest release, then run that release's own install script (passing the options on).
# BRANCH_SPACE_STARTED_ON_RELEASE is only this script's own guard against moving twice. With --every-change it stays
# where it is and saves the choice.
if [ "$every_change" = 1 ]; then
  node scripts/start-on-release.mjs --every-change || true
elif [ -z "${BRANCH_SPACE_STARTED_ON_RELEASE:-}" ]; then
  moved=0
  node scripts/start-on-release.mjs || moved=$?
  if [ "$moved" = 10 ]; then
    BRANCH_SPACE_STARTED_ON_RELEASE=1 exec bash scripts/install.sh "$@"
  fi
fi

echo "Installing Branch Space from $(pwd)…"
# Install without package.json's scripts (its "prepare" builds the page, which npm skips anyway when ignore-scripts
# is set), then build the page here, exactly once: a page that doesn't build stops the script, so an update notices
# and goes back to the previous version (see server/selfupdate.js). scripts/self-host.sh builds the same way.
npm install --ignore-scripts --no-audit --no-fund --loglevel=error
npx vite build --logLevel warn

# The `branch-space` command goes in npm's global folder. With Node.js installed for the whole system (apt, dnf, …)
# that folder belongs to root: then it goes in ~/.local instead (its bin folder is usually on the PATH), never sudo.
writable() { mkdir -p "$1" 2>/dev/null && [ -w "$1" ]; }
PREFIX="$(npm prefix -g)"
if ! writable "$PREFIX/lib/node_modules" || ! writable "$PREFIX/bin"; then
  echo "npm's global folder ($PREFIX) isn't yours, so the branch-space command goes in $HOME/.local/bin instead."
  PREFIX="$HOME/.local"
fi
# (--ignore-scripts: `npm link` would otherwise run "prepare" and build the page a second time.)
npm_config_prefix="$PREFIX" npm link --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null

BIN_DIR="$PREFIX/bin"
echo
FOUND="$(command -v branch-space 2>/dev/null || true)"
if [ "$FOUND" = "$BIN_DIR/branch-space" ]; then
  echo "Done. Start it with:  branch-space"
elif [ -n "$FOUND" ]; then
  echo "Done, but another branch-space command comes first on your PATH ($FOUND). Start this one with:"
  echo "  $BIN_DIR/branch-space"
else
  echo "Done, but $BIN_DIR isn't on your PATH yet. Add it, or start Branch Space with:"
  echo "  $BIN_DIR/branch-space"
fi
if ! command -v claude >/dev/null 2>&1; then
  echo
  echo "Branch Space uses Claude Code, which isn't installed yet: see https://claude.com/claude-code,"
  echo "then sign in with:  claude auth login"
fi
