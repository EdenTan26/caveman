#!/bin/sh
# caveman SessionStart hook. Injects the terse OUTPUT STYLE ruleset as context
# (JSON hookSpecificOutput.additionalContext). Pure POSIX sh, zero deps.
# ALWAYS exits 0 (never blocks session start). mode=off => no output.
# Locates its own dir so the absolute install path is irrelevant.
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd)

if [ -n "$DIR" ] && [ -f "$DIR/caveman-flag.sh" ]; then
    . "$DIR/caveman-flag.sh"
    mode=$(caveman_read_mode)
else
    mode=lite
fi

[ "$mode" = off ] && exit 0

ctx="$DIR/session-$mode.json"
[ -f "$ctx" ] && cat "$ctx"
exit 0
