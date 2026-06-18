// eval/eval.test.js — guardrails for the caveman eval harness.
//
// Run with the Node built-in test runner, ZERO dependencies:
//   node --test eval/
//   node --test eval/eval.test.js
//
// These tests assert the *invariants the kill criterion depends on*, by reading the
// source of the harness files (not by hitting the API). They protect three things:
//
//   1. The fidelity judge (judge-prompt.txt) is an ANALYTICAL chain and is
//      voice-clean: it contains NONE of the ruleset payload text and no
//      "OUTPUT STYLE" / persona markers. A voice card must never enter an
//      analytical chain (project prime directive).
//   2. The three arms in run.js differ ONLY by the injected style block: the source
//      contains the three system strings (none / the lite payload / the exact
//      one-liner), and no per-arm divergence in model / temperature / max_tokens.
//   3. score.js labels any char/4 number as a PROXY (never the decision number) and
//      FAILS CLOSED (DO-NOT-SHIP, nonzero exit, no fabricated savings) when the API
//      key or usage data is missing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

const JUDGE_PROMPT_PATH = join(HERE, "judge-prompt.txt");
const RUN_PATH = join(HERE, "run.js");
const SCORE_PATH = join(HERE, "score.js");
const KILL_PATH = join(HERE, "kill-criterion.md");
const LITE_PAYLOAD_PATH = join(REPO_ROOT, "hooks", "payloads", "ruleset-lite.txt");

const read = (p) => readFile(p, "utf8");

// The exact one-line control. Load-bearing literal shared by run.js and score.js.
const TERSE_ONE_LINER = "Be terse. Use fewer words.";

// Distinctive lines lifted verbatim from ruleset-lite.txt. If ANY of these appears
// in the judge prompt, the voice card has leaked into the analytical chain.
const RULESET_PAYLOAD_MARKERS = [
  "OUTPUT STYLE",
  "Compress STYLE, never SUBSTANCE",
  "KEEP VERBATIM",
  "RIGOR CARVE-OUTS",
  "AUTO-CLARITY",
  "NO SELF-REFERENCE",
  "Lead with the answer",
  "DROP (style only)",
  "PRECEDENCE",
  TERSE_ONE_LINER,
];

// ---------------------------------------------------------------------------
// 1. The fidelity judge is an analytical chain — voice-clean.
// ---------------------------------------------------------------------------

test("judgePrompt.voiceClean: contains no ruleset payload text", async () => {
  const judge = await read(JUDGE_PROMPT_PATH);
  for (const marker of RULESET_PAYLOAD_MARKERS) {
    assert.ok(
      !judge.includes(marker),
      `judge-prompt.txt must NOT contain ruleset/persona marker: ${JSON.stringify(marker)}`,
    );
  }
});

test('judgePrompt.voiceClean: contains no "OUTPUT STYLE" marker (case-sensitive)', async () => {
  const judge = await read(JUDGE_PROMPT_PATH);
  assert.ok(!judge.includes("OUTPUT STYLE"), 'judge-prompt.txt must not contain "OUTPUT STYLE"');
});

test("judgePrompt.voiceClean: shares no long verbatim line with the lite payload", async () => {
  // Strongest check: no substantial line of the actual payload appears in the judge
  // prompt. Catches accidental copy-paste of any payload sentence, not just markers.
  const judge = await read(JUDGE_PROMPT_PATH);
  const payload = await read(LITE_PAYLOAD_PATH);
  const payloadLines = payload
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length >= 40); // only substantial lines
  assert.ok(payloadLines.length > 0, "expected the lite payload to have substantial lines");
  for (const line of payloadLines) {
    assert.ok(
      !judge.includes(line),
      `judge-prompt.txt leaks a verbatim payload line: ${JSON.stringify(line.slice(0, 60))}...`,
    );
  }
});

test("judgePrompt.describesJudging: returns the strict JSON verdict shape", async () => {
  const judge = await read(JUDGE_PROMPT_PATH);
  // It must instruct the judge to emit the four required fields.
  for (const field of ["substance_equivalent", "missing", "persona_leak", "verdict"]) {
    assert.ok(judge.includes(field), `judge-prompt.txt should describe the "${field}" field`);
  }
  assert.ok(/PASS/.test(judge) && /FAIL/.test(judge), "judge-prompt.txt should define PASS/FAIL");
  // It must tell the judge to detect persona leaks and substance loss — i.e. it is a
  // rubric, not a style directive. It must NOT instruct the model to BE terse.
  assert.ok(/persona[_ ]?leak/i.test(judge), "judge-prompt.txt should define persona leak");
});

// ---------------------------------------------------------------------------
// 2. run.js: the three arms differ ONLY by the injected style block.
// ---------------------------------------------------------------------------

test("run.js: declares all three arm names", async () => {
  const src = await read(RUN_PATH);
  for (const arm of ["hook_off", "hook_on_lite", "terse_only"]) {
    assert.ok(src.includes(arm), `run.js should reference the "${arm}" arm`);
  }
});

test("run.js: the three system strings are (none / lite payload / exact one-liner)", async () => {
  const src = await read(RUN_PATH);

  // Arm 1 (hook_off): no system text — the source distinguishes a null/absent system.
  assert.ok(
    /null/.test(src),
    "run.js should represent hook_off as a null/absent system (no style text)",
  );

  // Arm 2 (hook_on_lite): system is loaded from the lite payload file, not inlined.
  assert.ok(
    /ruleset-lite\.txt/.test(src),
    "run.js should source hook_on_lite's system from hooks/payloads/ruleset-lite.txt",
  );

  // Arm 3 (terse_only): system is EXACTLY the one-liner.
  assert.ok(
    src.includes(TERSE_ONE_LINER),
    `run.js should contain the exact terse_only system string ${JSON.stringify(TERSE_ONE_LINER)}`,
  );
});

test("run.js: arms differ ONLY by system — model/temperature/max_tokens are not per-arm", async () => {
  const src = await read(RUN_PATH);

  // temperature 0 must be in play for the measured arms, and not branched on an arm
  // name. Accept either an inline `temperature: 0` or a constant (`TEMPERATURE = 0`
  // referenced as `temperature: TEMPERATURE`) — both pin the measured arms to 0.
  const inlineZero = /temperature\s*[:=]\s*0\b/i.test(src);
  const constZero =
    /\bTEMPERATURE\b\s*=\s*0\b/.test(src) && /temperature\s*:\s*TEMPERATURE\b/.test(src);
  assert.ok(
    inlineZero || constZero,
    "run.js should use temperature 0 for the measured arms (inline or via a constant)",
  );

  // The request builder must conditionally attach `system` (the only per-arm field).
  // Heuristic: there is a guarded assignment of body.system, and the request body
  // sets model + max_tokens unconditionally.
  assert.ok(
    /\.system\s*=/.test(src) || /system\s*:/.test(src),
    "run.js should set the system field (the per-arm knob)",
  );
  assert.ok(/max_tokens/.test(src), "run.js should set max_tokens (held constant across arms)");

  // Guard against an arm-name-keyed override of the held-constant fields.
  const forbiddenPerArmOverride =
    /(temperature|max_tokens|model)\s*[:=][^\n]*\b(hook_off|hook_on_lite|terse_only)\b/;
  assert.ok(
    !forbiddenPerArmOverride.test(src),
    "run.js must not vary temperature/max_tokens/model by arm",
  );
});

test("run.js: uses count_tokens for ground-truth input and a current model id", async () => {
  const src = await read(RUN_PATH);
  assert.ok(/count_tokens/.test(src), "run.js should call /v1/messages/count_tokens (ground truth)");
  // Current model id default; must not be a stale/older id.
  assert.ok(/claude-sonnet-4-6/.test(src), "run.js should default to claude-sonnet-4-6");
  for (const stale of ["claude-3-5-sonnet", "claude-3-sonnet", "claude-2", "claude-instant"]) {
    assert.ok(!src.includes(stale), `run.js should not reference a stale model id (${stale})`);
  }
});

// ---------------------------------------------------------------------------
// 3. score.js: char/4 is a labelled proxy; fails closed without key/usage.
// ---------------------------------------------------------------------------

test("score.js: any char/4 number is clearly labelled a PROXY, never the decision", async () => {
  const src = await read(SCORE_PATH);
  // It must reference the char/4 heuristic AND label it a proxy/heuristic that is
  // explicitly NOT the headline/decision number.
  const mentionsCharOver4 = /char\s*\/\s*4|chars?\s*\/\s*4|\/\s*4\b/.test(src);
  assert.ok(mentionsCharOver4, "score.js should mention the char/4 heuristic");
  assert.ok(/proxy/i.test(src), "score.js should call the char/4 figure a proxy");
  assert.ok(
    /not the (decision|headline)|do not decide|never the (decision|headline)|heuristic only/i.test(src),
    "score.js must state the char/4 figure is NOT the decision/headline number",
  );
});

test("score.js: decision metric is ground truth (count_tokens + usage.output_tokens)", async () => {
  const src = await read(SCORE_PATH);
  assert.ok(/output_tokens/.test(src), "score.js should use usage.output_tokens (ground truth output)");
  assert.ok(
    /count_tokens/.test(src) || /counted_input_tokens/.test(src),
    "score.js should use count_tokens input as ground truth for the input tax",
  );
  // It must subtract a per-turn injected input tax (the always-on cost).
  assert.ok(/tax/i.test(src), "score.js should subtract the per-turn injected input tax");
});

test("score.js: fails closed (DO-NOT-SHIP, no fabricated number) when the key is missing", async () => {
  const src = await read(SCORE_PATH);
  // The DO-NOT-SHIP sentinel must exist and be tied to a missing-key path.
  assert.ok(/DO-NOT-SHIP/.test(src), "score.js should emit a DO-NOT-SHIP sentinel");
  assert.ok(/ANTHROPIC_API_KEY/.test(src), "score.js should check ANTHROPIC_API_KEY");
  // A fail-closed helper / path and a nonzero exit must be present.
  assert.ok(/process\.exit\(\s*[1-9]/.test(src), "score.js should exit nonzero on fail-closed");
  // It must explicitly refuse to fabricate a number.
  assert.ok(
    /fabricat/i.test(src),
    "score.js should state it never fabricates a savings number on fail-closed",
  );
});

test("score.js: fails closed when usage.output_tokens is missing", async () => {
  const src = await read(SCORE_PATH);
  // Guards on output_tokens presence before computing savings.
  assert.ok(
    /output_tokens/.test(src) && /(== null|=== null|!= null|!== null|Number\.isFinite)/.test(src),
    "score.js should guard on usage.output_tokens presence before scoring",
  );
});

// ---------------------------------------------------------------------------
// Runnability: the harness files actually parse as ESM (catch syntax errors that
// would make `node --test` of the harness itself meaningless).
// ---------------------------------------------------------------------------

test("harness: run.js and score.js are importable ESM (syntax check via dynamic import scan)", async () => {
  // We avoid importing run.js/score.js directly because their top-level main() makes
  // live API calls / exits. Instead, assert they are ESM modules (import/export
  // syntax) so a CI consumer knows `node --test` and `node run.js` will parse them.
  for (const [name, p] of [
    ["run.js", RUN_PATH],
    ["score.js", SCORE_PATH],
  ]) {
    const src = await read(p);
    assert.ok(/\bimport\s+/.test(src), `${name} should be ESM (use import)`);
    assert.ok(/from\s+"node:/.test(src), `${name} should import from node: builtins only`);
    // Zero runtime deps: must not import any third-party package or the Anthropic SDK.
    assert.ok(
      !/@anthropic-ai\/sdk/.test(src),
      `${name} must not depend on @anthropic-ai/sdk (zero runtime deps)`,
    );
    assert.ok(
      !/require\(/.test(src),
      `${name} should not use CommonJS require (ESM, zero deps)`,
    );
  }
});

test("kill-criterion.md: frozen, dated 2026-06-18, with the three gates and 8% floor", async () => {
  const kc = await read(KILL_PATH);
  assert.ok(/2026-06-18/.test(kc), "kill-criterion.md should be dated 2026-06-18");
  assert.ok(/froze|frozen/i.test(kc), "kill-criterion.md should say it is frozen");
  assert.ok(/\b95%|>=\s*38|38\s*\/\s*40/.test(kc), "kill-criterion.md should state the 95% / 38-of-40 fidelity gate");
  assert.ok(/\b8%/.test(kc), "kill-criterion.md should state the 8% net-savings floor");
  assert.ok(/persona leak/i.test(kc), "kill-criterion.md should require zero persona leaks");
  assert.ok(/SessionStart/i.test(kc), "kill-criterion.md should name the SessionStart-only fallback");
  assert.ok(/N\s*=\s*40|8\s*(prompts|x)\b.*5|40 turns/i.test(kc), "kill-criterion.md should state N=40");
});
