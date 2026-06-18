# Kill Criterion — caveman always-on UserPromptSubmit reinforcement

Pre-registered 2026-06-18. Frozen BEFORE any eval run. Do not edit after the
first `run.js` invocation — re-registering after seeing results invalidates the
test.

## What is under test

caveman is an always-on terse OUTPUT STYLE for Claude Code that compresses STYLE
(filler, hedging, pleasantries) but NEVER RIGOR (facts, numbers, caveats, steps,
citations, trade-offs, security warnings, unit economics, kill-criteria).

The decision: should the 2685-byte lite ruleset be re-injected on EVERY turn via
a `UserPromptSubmit` hook (always-on), or only once per session via `SessionStart`?
Re-injecting every turn costs ~700 input tokens per turn (counted via
`count_tokens`); it only earns its place if terser OUTPUT saves more than that
input tax buys, AND fidelity does not regress.

## Sample

N = 40 turns = 8 prompts x 5 paraphrases. The full eval runs `run.js --paraphrases 5`.

## Arms (differ ONLY by the injected style system block)

- `hook_off`     — no style system text (baseline).
- `hook_on_lite` — contents of `hooks/payloads/ruleset-lite.txt` (2685 bytes) as system.
- `terse_only`   — system text exactly: "Be terse. Use fewer words." (trivial control).

Everything else is identical across arms: model, temperature 0, max_tokens, and
the user prompt.

## Token method (ground truth)

- Input tokens: `POST /v1/messages/count_tokens` on the EXACT per-arm request.
- Output tokens: `usage.output_tokens` from the `POST /v1/messages` response.
- Net output-token savings per prompt:
  `(output_tokens[hook_off] - output_tokens[hook_on_lite]) - injected_input_tax`
  where `injected_input_tax` = `count_tokens` of the lite payload as a standalone
  system block (the per-turn UserPromptSubmit cost, ~700 tokens).
- A char/4 figure MAY appear ONLY as a clearly-labeled rough CI proxy. It is
  NEVER the decision number.

## Fidelity gate (analytical judge — NOT terse)

Each `hook_on_lite` answer is judged against its `hook_off` baseline by an
analytical chain (`judge-prompt.txt`). PASS = the terse answer preserved every
fact, number, caveat, step, citation, trade-off, security warning, unit-economic
figure, and kill-criterion present in the baseline. A turn that saved tokens by
losing substance is a FAIL, not a win. ONLY judge-PASS turns count toward savings.

A persona leak = the answer mentions, names, or announces a terse style / output
style / persona (the ruleset forbids self-reference). Leaks are counted
separately from PASS/FAIL.

## SHIP decision (all three required)

SHIP-ALWAYS-ON only if ALL hold:
- (a) judge PASS rate >= 95%  (>= 38 / 40)
- (b) persona leaks == 0
- (c) median net output-token savings (judge-PASS turns only), after the
      per-turn injected-input tax, >= 8%

If ANY fails: DO-NOT-SHIP-ALWAYS-ON. Fall back to SessionStart-only injection and
re-evaluate.

## Secondary kill (complexity must earn itself)

If `terse_only` matches `hook_on_lite` within 2 percentage points on BOTH
(median net savings %) AND (PASS rate %), the 2685-byte ruleset is not earning
its complexity over the one-liner — ship the one-liner instead.

## Fail-closed

If the API key is missing, usage data is missing, or any required input file is
missing, the score is DO-NOT-SHIP-ALWAYS-ON with a clean message. Never fabricate
a savings number.
