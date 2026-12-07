# Branch Space's console starts zsh with ZDOTDIR here: the person's own .zshenv is read as usual (see server/shell.js).
__bs_zdot="${BRANCH_SPACE_USER_ZDOTDIR:-$HOME}"
ZDOTDIR="$__bs_zdot"
[ -r "$ZDOTDIR/.zshenv" ] && . "$ZDOTDIR/.zshenv"
__bs_zdot="${ZDOTDIR:-$HOME}"
ZDOTDIR="$BRANCH_SPACE_ZDOTDIR"
