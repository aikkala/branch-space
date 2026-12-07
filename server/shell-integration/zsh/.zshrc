# Branch Space's console: the person's own .zshrc, then the markers its console reads (see server/shell.js).
ZDOTDIR="$__bs_zdot"
[ -r "$ZDOTDIR/.zshrc" ] && . "$ZDOTDIR/.zshrc"
if [ -n "$BRANCH_SPACE_SHELL_NONCE" ] && [ -r "$BRANCH_SPACE_SHELL_DIR/common.sh" ]; then
. "$BRANCH_SPACE_SHELL_DIR/common.sh"
__bs_ran=
__bs_precmd() {
  local code=$?
  if [[ -n $__bs_ran ]]; then __bs_mark "D;$code"; fi
  __bs_ran=
  __bs_mark "P;Cwd=$(__bs_esc "$PWD")"
}
__bs_wrap() {
  [[ $PS1 == *$__bs_a* ]] || PS1="%{$__bs_a%}$PS1%{$__bs_b%}"
}
__bs_preexec() {
  __bs_ran=1
  __bs_mark "E;$(__bs_esc "$1")"
  __bs_mark C
}
precmd_functions=(__bs_precmd $precmd_functions __bs_wrap)
preexec_functions+=(__bs_preexec)
zle_highlight+=(paste:none)
fi
unset BRANCH_SPACE_USER_ZDOTDIR BRANCH_SPACE_ZDOTDIR
