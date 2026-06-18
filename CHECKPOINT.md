# caveman — session checkpoint (resume doc)

Last updated: 2026-06-19. Written for a fresh session with **no prior context**. Read this
top-to-bottom and you can resume.

## TL;DR state

- **What:** our own clean reimplementation of an always-on terse OUTPUT STYLE for Claude Code.
  Inspired by github.com/JuliusBrussee/caveman; **none of its code copied** (we studied it
  read-only, then built fresh). Scoped to Claude Code only.
- **Where:** this repo, `~/Desktop/caveman/`. The PBOS repo (`~/Desktop/Personal Brand
  Operating System`) was **never touched** and must stay that way.
- **Tests:** 62/62 pass (`npm test`). All shell passes `dash -n`.
- **Installed:** YES, **SessionStart-only**, into the live `~/.claude/settings.json` on
  2026-06-18 (backup at `~/.claude/settings.json.bak`). It activates on the **next** Claude
  Code session start (not the session it was installed in).
- **Not installed:** the optional per-turn `UserPromptSubmit` reinforcement (gated on the eval).
- **Git:** committed (this checkpoint is the snapshot). Branch `main`.

## How it works (architecture)

- A user-level `SessionStart` hook in `~/.claude/settings.json` runs
  `~/.claude/hooks/caveman/caveman-session-start.sh`, which prints
  `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"<ruleset>"}}`
  and exits 0. Claude Code injects `additionalContext` into the session = terse from msg one.
  (This is the **correctness fix** over upstream, which used plain stdout — the legacy path.)
- The ruleset text is **pre-escaped into JSON at install time** by the Node installer
  (`JSON.stringify`), written as `session-<mode>.json` / `prompt-<mode>.json` in the hook dir.
  The runtime `sh` hooks just `cat` the right file — zero runtime escaping, zero deps, no `jq`.
- **Mode flag:** `${CLAUDE_CONFIG_DIR:-~/.claude}/.caveman-mode`, one token of
  `{off,lite,full,ultra}`, default **lite**. Hardened read/write in `hooks/caveman-flag.sh`
  (symlink-refuse on file+parent, 64-byte bounded first-line read, exact-match allowlist,
  atomic 0600 write). Injection/junk content collapses to `lite` (tested).
- **Optional** `UserPromptSubmit` hook re-injects the reminder each turn + parses toggles
  (`/caveman <level>`, "stop caveman", "talk like caveman", etc.). Always exits 0 (never 2,
  which would erase the prompt).

## Decisions locked (do not relitigate without reason)

1. **Always-on**, global (user `settings.json`, fires all projects). Default **lite**.
2. Ship **lite / full / ultra + off**. Dropped **wenyan** (gimmick for an English writer).
3. **Hardened flag file** for persistent level/off switching (user picked this over env-var
   / no-flag).
4. **Compress STYLE, never RIGOR.** Rigor carve-outs (citations+star/commit/version,
   trade-offs+each cost, OWASP/security, unit-economics CAC/LTV/payback+math, kill-criteria)
   are NEVER compressed — this is what lets it coexist with the user's verbose
   principal-engineer/strategist `~/.claude/CLAUDE.md`. Auto-Clarity reverts to full prose for
   security/irreversible/ordered-multistep/confused-user.
5. **JSONC settings.json → hard-abort** (refuse to auto-edit a comment-bearing file rather
   than silently strip comments). User's real file is plain JSON, so unaffected.
6. **UPS (per-turn reinforcement) is gated on the eval** — pre-registered kill criterion, not
   shipped on faith. Installed SessionStart-only for now.
7. **Dropped** (with reasons in git/PLAN history): statusline badge; caveman-stats (fabricated
   savings math — hardcodes 0.65, prints nothing for lite); caveman-compress (overwrites your
   CLAUDE.md + ships it to a 3rd-party API); caveman-commit (its "no AI trailer" rule
   CONFLICTS with the user's required `Co-Authored-By: Claude` trailer); caveman-review
   (redundant — user has 4 review tools); cavecrew; MCP shrink; the ~1400-LOC 30-agent installer.

## Honest value caveat (tell the user again if relevant)

At `lite` this is a **readability** win, not a reliable **token/cost** win: an always-on hook
pays the ruleset's input cost every turn, and lite keeps full sentences so it saves little
output. Net can be flat/negative on short turns. The upstream "~75%" is output-only theater.
The eval exists to get the real number before shipping the always-on per-turn variant.

## Outstanding / next steps (in priority order)

1. **Run the eval** to decide UPS. Needs `ANTHROPIC_API_KEY`; ~150 API calls (costs money):
   ```bash
   cd ~/Desktop/caveman
   ANTHROPIC_API_KEY=sk-... node eval/run.js --paraphrases 5   # 8 prompts x5 = 40 turns x 3 arms
   node eval/score.js                                          # prints SHIP / DO-NOT-SHIP
   ```
   - Default model `claude-sonnet-4-6` (override `ANTHROPIC_MODEL`).
   - **Kill criterion** (`eval/kill-criterion.md`, frozen 2026-06-18): ship UPS only if judge
     PASS ≥ 95% (≥38/40) AND zero persona leaks AND median net output savings ≥ 8% after the
     ~700-token/turn input tax. Secondary: if the trivial `terse_only` control is within 2 pts
     on both, ship the one-liner instead of the 2685-byte ruleset.
2. **If eval passes:** `node bin/install.js` (no flag) adds the UPS hook (idempotent; keeps the
   SessionStart group).
3. **Verify activation:** start a NEW Claude Code session, ask something chatty, confirm the
   reply is terse-but-rigorous. Toggle test: `/caveman ultra`, `/caveman off`.
4. **Optional/future:** statusline badge `[CAVEMAN:LITE]`; caveman-compress as a MANUAL opt-in
   that writes a NEW file (never overwrites, never egresses) — only if wanted.
5. **Decide** whether to keep private or publish (MIT, README is written).

## Commands

```bash
cd ~/Desktop/caveman
npm test                              # 62 tests (uses globs; see gotcha below)
node bin/install.js [--no-ups]        # install (idempotent); --no-ups = SessionStart only
node bin/uninstall.js                 # surgical remove (keeps other hooks + your flag pref)
node bin/uninstall.js --restore       # restore pristine ~/.claude/settings.json.bak
node bin/uninstall.js --purge         # also delete ~/.caveman-mode
```
In-session toggles (once UPS is installed): `/caveman lite|full|ultra|off`; "stop caveman";
"talk like caveman" / "caveman mode" / "be brief|concise|terse".

## Gotchas / things learned (save future debugging time)

- **Node 22.13 `node --test <dir>` is broken** — it treats a bare directory as a module
  ("Cannot find module"). Use shell globs: `node --test tests/*.test.js eval/*.test.js`
  (that's what `npm test` does).
- **Flag path** is `${CLAUDE_CONFIG_DIR:-~/.claude}/.caveman-mode` (inside the config dir),
  NOT `~/.caveman-mode`. Standardized; any other tool expecting home-root will read the wrong
  file.
- The user's real `~/.claude/settings.json` had **10 hooks** (3 SessionStart gsd/gsr, 3
  PostToolUse incl. a tsc typecheck, 4 PreToolUse gsd guards) and **no statusLine**. The
  installer must never clobber these — verified after install they're byte-intact.
- **Whole-file-discard on one bad hook is UNCONFIRMED** in the live docs (they only document
  graceful ignore of a bad `matcher`). We engineer for the worst case anyway
  (validate-before-write, warn-don't-delete siblings) — safe either way.
- **Fixed a real false-positive:** the toggle's on-intent must NOT be a bare `*caveman*`
  substring (it matched "cavemania" and every mention of the word). It's explicit phrases now.
- **Payload byte counts** (ASCII-only, last byte `.`, NO trailing newline): lite 2685, full
  2802, ultra 3110 — all far under the 10000-char `additionalContext` cap. `tests/payloads.test.js`
  locks these; if you edit a ruleset, update the expected counts there.
- The hook fires at **session start** — installing/changing it has no effect on the current
  session; start a new one.

## File map

```
hooks/caveman-flag.sh                 # hardened flag read/write/parse (POSIX sh)
hooks/caveman-session-start.sh        # SessionStart: cat session-<mode>.json
hooks/caveman-user-prompt-submit.sh   # UserPromptSubmit: toggle + reminder (optional hook)
hooks/payloads/ruleset-{lite,full,ultra}.txt   # SINGLE SOURCE of the rule text
lib/paths.js                          # all paths + markers (CLAUDE_CONFIG_DIR-aware)
lib/context.js                        # buildEnvelope() — JSON.stringify escaping + 10k budget
lib/settings.js                       # tolerant read / shape guard / validate / atomic write
bin/install.js  bin/uninstall.js      # the safe installers (Node stdlib only)
tests/*.test.js                       # 48 core tests
eval/                                 # 14 integrity tests + live harness (run.js/score.js/judge-prompt.txt/kill-criterion.md)
README.md                             # user-facing docs
```

## Constraint that produced this work (for context)

Research → planning → build were done with multi-agent workflows ("ultracode"); the outputs
are fully baked into this repo, and the 3rd-party clone (`/tmp/caveman-study`) + temp payloads
were deleted. Nothing here depends on those temp dirs.
