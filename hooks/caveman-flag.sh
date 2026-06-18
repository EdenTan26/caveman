#!/bin/sh
# ============================================================================
# caveman flag mechanism - pure POSIX sh. Runs under /bin/dash (no bashisms,
# no jq, no sed-alternation).
# Flag: ${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.caveman-mode  (one token + \n, 0600)
# Allowed tokens: off | lite | full | ultra   ;  safe default: lite
# This file only DEFINES functions; sourcing it executes nothing.
# ============================================================================

caveman_flag_path() {
    printf '%s/.caveman-mode' "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
}

# ---------------------------------------------------------------------------
# READ: infallible. Always prints exactly one allowlisted token. Never errors,
# never hangs, never executes file content. Symlink (file OR parent) => default.
# ---------------------------------------------------------------------------
caveman_read_mode() {
    _flag=$(caveman_flag_path)
    _dir=$(dirname "$_flag")

    # 1. Symlink refuse on the flag AND its parent dir (CWE-59, predictable path).
    #    Degrade to the SAME default an attacker cannot influence.
    if [ -L "$_flag" ] || [ -L "$_dir" ]; then
        printf 'lite\n'
        return 0
    fi

    # 2. Must exist and be a regular file (rejects missing / fifo / dir).
    if [ ! -f "$_flag" ]; then
        printf 'lite\n'
        return 0
    fi

    # 3. Bounded read: <=64 bytes, FIRST LINE ONLY, lowercase, charset-strip.
    #    head -c 64 caps bytes (cannot hang); head -n 1 stops multi-line smuggle;
    #    tr lower normalizes case; tr -cd a-z neutralizes injection/space/NUL.
    _raw=$(head -c 64 < "$_flag" 2>/dev/null | head -n 1 \
           | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z')

    # 4. Exact-match allowlist (NOT substring). Anything else => safe default.
    case "$_raw" in
        off|lite|full|ultra) printf '%s\n' "$_raw" ;;
        *)                   printf 'lite\n' ;;
    esac
    return 0
}

# ---------------------------------------------------------------------------
# WRITE: symlink-refuse (file + dir), temp-in-same-dir, atomic mv, 0600.
# Arg $1 = desired token. Bad/unknown arg => no-op exit 0. Never breaks a turn.
# ---------------------------------------------------------------------------
caveman_write_mode() {
    # 0. Re-validate (defense in depth) - never persist a non-allowlisted value.
    case "$1" in
        off|lite|full|ultra) _new="$1" ;;
        *) return 0 ;;
    esac

    _flag=$(caveman_flag_path)
    _dir=$(dirname "$_flag")
    mkdir -p "$_dir" 2>/dev/null || true

    # 2. Symlink refuse on target AND dir (a write via symlink = arbitrary
    #    file overwrite). Fail LOUD; do not auto-delete attacker state.
    if [ -L "$_flag" ] || [ -L "$_dir" ]; then
        printf 'caveman: refusing to write through symlink at %s\n' "$_flag" >&2
        return 1
    fi

    # 3. Temp file IN THE SAME DIR (so mv is an atomic same-fs rename), created
    #    under umask 077 in a subshell (never briefly world-readable).
    _tmp="$_dir/.caveman-mode.$$.tmp"
    ( umask 077; printf '%s\n' "$_new" > "$_tmp" ) || { rm -f "$_tmp"; return 1; }

    # 4. Tighten perms on the TEMP before publish (layered with umask 077).
    chmod 600 "$_tmp" 2>/dev/null || true

    # 5. Atomic publish: rename(2) - readers see old-or-new, never torn.
    mv -f "$_tmp" "$_flag" || { rm -f "$_tmp"; return 1; }

    return 0
}

# ---------------------------------------------------------------------------
# Parse a prompt string for a toggle and persist it. Echoes the resulting mode
# (for the reminder decision). Order matters: slash > off-intent > on-intent >
# (no change -> read current). On-intents are explicit phrases, never a bare
# "caveman" substring (that would false-match "cavemania" and mere mentions).
# ---------------------------------------------------------------------------
caveman_parse_and_toggle() {
    _p=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')

    # 1of3: explicit slash command "/caveman <word>" (trailing space required).
    case "$_p" in
        */caveman\ *)
            _rest=${_p##*/caveman }
            _word=$(printf '%s' "$_rest" | tr -cd 'a-z ' \
                    | { IFS=' ' read -r _w _; printf '%s' "$_w"; })
            case "$_word" in
                off|lite|full|ultra)
                    caveman_write_mode "$_word"; printf '%s\n' "$_word"; return 0 ;;
            esac
            ;;
    esac

    # 2of3: OFF / STOP intents (BEFORE on-intents so "caveman off" => off).
    case "$_p" in
        *stop\ caveman*|*caveman\ off*|*caveman\ stop*|\
        *normal\ mode*|*talk\ normal*|*stop\ talking\ like*)
            caveman_write_mode off; printf 'off\n'; return 0 ;;
    esac

    # 3of3: ON intents (explicit phrases only; default-on level is LITE).
    # Deliberately NOT a bare "*caveman*" substring: that false-matches words
    # like "cavemania" and every incidental mention of the tool's name.
    case "$_p" in
        *talk\ like\ caveman*|*caveman\ mode*|*caveman\ on*|\
        *be\ brief*|*be\ concise*|*be\ terse*)
            caveman_write_mode lite; printf 'lite\n'; return 0 ;;
    esac

    # No toggle in this prompt: report the persisted mode unchanged.
    caveman_read_mode
    return 0
}
