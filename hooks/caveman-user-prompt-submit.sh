#!/bin/sh
# caveman UserPromptSubmit hook. Two jobs per turn:
#   (A) parse the prompt for a slash/natural-language toggle and persist it;
#   (B) re-inject the terse ruleset reminder for the current mode.
# Pure POSIX sh, zero deps. ALWAYS exits 0 — NEVER exit 2 (that erases the
# user's prompt). mode=off => emit nothing. Fail-open on any parse failure.
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd)

# No flag lib => do nothing, never break the turn.
[ -n "$DIR" ] && [ -f "$DIR/caveman-flag.sh" ] || exit 0
. "$DIR/caveman-flag.sh"

# Best-effort: pull the JSON "prompt" string value from stdin. If it fails,
# $prompt is empty -> no toggle -> current mode is read -> reminder still emits.
extract_prompt() {
    sed -n 's/.*"prompt"[[:space:]]*:[[:space:]]*"\(.*\)".*/\1/p' 2>/dev/null | head -n 1
}

input=$(cat 2>/dev/null)
prompt=$(printf '%s' "$input" | extract_prompt)
mode=$(caveman_parse_and_toggle "$prompt")

[ "$mode" = off ] && exit 0

ctx="$DIR/prompt-$mode.json"
[ -f "$ctx" ] && cat "$ctx"
exit 0
