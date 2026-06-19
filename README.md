# caveman

An always-on **terse output style** for [Claude Code](https://docs.claude.com/en/docs/claude-code).
A `SessionStart` hook injects one rule into context every session: **compress STYLE, never
SUBSTANCE.** Cut filler, hedging, and pleasantries — keep every fact, number, citation,
trade-off, security caveat, and step.

This is our own clean reimplementation (inspired by [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman),
not derived from its code), scoped to Claude Code only, with a real test suite and an honest eval.

## Be honest about what this buys you

It is a **readability** win, not a guaranteed **token/cost** win.

- An always-on hook pays the ruleset's **input** cost *every* turn it's injected.
- The default `lite` level keeps full sentences, so it saves little **output**.
- On short turns, net tokens can be **flat or negative**.

The upstream project's headline "~75% savings" is output-only and oversold. We ship an
eval (below) with a **pre-registered kill criterion** so the decision to run the per-turn
reinforcement is made on measured net tokens, not vibes. Default install is the cheap path
(`SessionStart` only).

## Install

```bash
node bin/install.js            # SessionStart only (recommended; near-zero per-turn cost)
node bin/install.js --no-ups   # explicit: same as above
```

`--ups`/full per-turn reinforcement is gated on the eval — see "Eval & kill criterion".

The installer is careful with your live `~/.claude/settings.json` (which likely already wires
other hooks):

- **Backs up once** to `settings.json.bak` (pristine), timestamped copies thereafter.
- **Refuses** to touch an unparseable or JSONC (comment-bearing) file rather than corrupt it.
- **Validates every hook entry** before writing; warns (never deletes) a pre-existing
  malformed sibling that Claude Code might reject.
- **Appends exactly one group**, idempotently (re-runs are no-ops), and never rewrites your
  existing hooks.
- **Atomic write** (temp + rename, mode 0600), then re-reads to self-verify.

Activate by restarting Claude Code (the hook fires at session start).

## Uninstall

```bash
node bin/uninstall.js            # surgical: remove only caveman's hooks, keep the rest
node bin/uninstall.js --restore  # restore the pristine settings.json.bak wholesale
node bin/uninstall.js --purge    # also delete your ~/.caveman-mode level preference
```

## Modes & toggles

Four modes; default **lite**. Persisted in `${CLAUDE_CONFIG_DIR:-~/.claude}/.caveman-mode`
(a hardened, symlink-safe, allowlisted flag).

| Mode | What changes |
|------|--------------|
| `lite` (default) | Drop filler/hedging/pleasantries. Keep articles + full sentences. |
| `full` | Also drop articles; fragments OK; short synonyms. |
| `ultra` | Also abbreviate prose words + causality arrows. Code/identifiers never touched. |
| `off` | Fully silent — no injection. |

Switch in-session (the `UserPromptSubmit` hook parses these, if installed) or just edit the
flag file:

- `/caveman lite|full|ultra|off`
- "talk like caveman", "caveman mode", "be brief/concise/terse" → on (lite)
- "stop caveman", "caveman off", "normal mode" → off

Every level keeps **rigor carve-outs**: citations/sources (incl. star/commit/version),
trade-off analysis (each option + its cost), OWASP/security reasoning, unit economics
(CAC/LTV/payback with the math), and kill-criteria are **never** compressed. Auto-Clarity
drops back to normal prose for security warnings, irreversible actions, and ordered
multi-step sequences. This is what lets it coexist with a rigor-demanding `CLAUDE.md`.

## Eval & kill criterion

`eval/` measures whether terse mode actually nets out, honestly:

```bash
ANTHROPIC_API_KEY=sk-... node eval/run.js --paraphrases 5   # 8 prompts x 5 = 40 turns, 3 arms
node eval/score.js                                          # SHIP / DO-NOT-SHIP verdict
```

- **Arms:** `hook_off` / `hook_on_lite` (real payload) / `terse_only` (a one-line "be terse"
  control — proves the 2685-byte ruleset earns its complexity).
- **Tokens:** ground truth via the Anthropic `count_tokens` (input) + `response.usage`
  (output); a char/4 figure appears only as a clearly-labeled CI proxy.
- **Fidelity gate:** an LLM judge (`eval/judge-prompt.txt`) — an *analytical* chain with **no
  voice card** — disqualifies any answer that drops substance or leaks a persona. Only PASS
  turns count toward savings.
- **Pre-registered kill criterion** (`eval/kill-criterion.md`, frozen 2026-06-18): ship the
  always-on per-turn reinforcement only if PASS ≥ 95%, **zero** persona leaks, and median net
  output savings ≥ **8%** after the per-turn input tax. Otherwise: `SessionStart`-only.

## Layout

```
hooks/
  caveman-flag.sh              # hardened mode flag: read/write/parse (pure POSIX sh)
  caveman-session-start.sh     # SessionStart: cat the escaped envelope for the mode
  caveman-user-prompt-submit.sh# UserPromptSubmit: parse toggle + per-turn reminder
  payloads/ruleset-{lite,full,ultra}.txt   # the rule text (single source of truth)
lib/
  paths.js settings.js context.js          # install-time Node (stdlib only, no deps)
bin/install.js  bin/uninstall.js
tests/          # 48 tests: payloads, flag security, hook output, settings safety, e2e
eval/           # 14 integrity tests + the live harness above
```

Runtime is pure POSIX `sh` (zero dependencies, no `jq`, no network). The installer uses your
existing Node (stdlib only) for a safe JSON merge. `npm test` runs all 62 tests.

## License

MIT — Copyright (c) 2026 Eden Tan. See [LICENSE](LICENSE).
