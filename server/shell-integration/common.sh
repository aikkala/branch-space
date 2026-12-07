# Branch Space: shared by its bash and zsh integration (see server/shell.js). Prints the invisible markers its
# console reads; each carries this terminal's secret, so a program printing look-alike ones can't fool it.
__bs_nonce="$BRANCH_SPACE_SHELL_NONCE"
unset BRANCH_SPACE_SHELL_NONCE BRANCH_SPACE_SHELL_DIR
__bs_mark() { builtin printf '\033]6973;%s;%s\007' "$__bs_nonce" "$1"; }
__bs_esc() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//;/\\x3b}"
  s="${s//$'\a'/\\x07}"
  s="${s//$'\e'/\\x1b}"
  builtin printf '%s' "$s"
}
__bs_a="$(builtin printf '\033]6973;%s;A\007' "$__bs_nonce")"
__bs_b="$(builtin printf '\033]6973;%s;B\007' "$__bs_nonce")"
