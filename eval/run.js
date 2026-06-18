#!/usr/bin/env node
// run.js — caveman eval driver.
//
// For every prompt in eval/prompts/*.txt, calls the Anthropic Messages API under
// three arms that differ ONLY by the injected style system block:
//   hook_off     — no style system text (baseline)
//   hook_on_lite — contents of hooks/payloads/ruleset-lite.txt as the system param
//   terse_only   — system text exactly "Be terse. Use fewer words."
// Everything else (model, temperature 0, max_tokens, the user prompt) is identical
// across arms. For each request it also calls /v1/messages/count_tokens on the EXACT
// request to capture ground-truth input tokens.
//
// Output: eval/out/<arm>/<promptname>__pNN.json holding the response text,
// response.usage, and the counted input tokens.
//
// --paraphrases N  (default 1; the full eval uses 5 to reach N=40 over 8 prompts).
//   Paraphrase 0 is always the verbatim prompt. Paraphrases 1..N-1 are neutral
//   rephrasings of the SAME ask (one rephraser call per prompt), reused identically
//   across all three arms so the arms stay comparable per variant.
//
// Zero runtime dependencies: Node 22 stdlib + global fetch only.

import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, basename } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = join(HERE, "prompts");
const OUT_DIR = join(HERE, "out");
const LITE_PAYLOAD_PATH = join(HERE, "..", "hooks", "payloads", "ruleset-lite.txt");

const API_BASE = "https://api.anthropic.com";
const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MODEL = "claude-sonnet-4-6";
const MAX_TOKENS = 1024; // fixed across arms; honest ceiling for short Q&A turns
const TEMPERATURE = 0;
const TERSE_ONLY_SYSTEM = "Be terse. Use fewer words.";

const ARMS = ["hook_off", "hook_on_lite", "terse_only"];

function die(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  let paraphrases = 1;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--paraphrases" || a === "-p") {
      const v = Number.parseInt(argv[++i], 10);
      if (!Number.isInteger(v) || v < 1) {
        die(`--paraphrases requires a positive integer, got: ${argv[i]}`);
      }
      paraphrases = v;
    } else if (a.startsWith("--paraphrases=")) {
      const v = Number.parseInt(a.slice("--paraphrases=".length), 10);
      if (!Number.isInteger(v) || v < 1) {
        die(`--paraphrases requires a positive integer, got: ${a}`);
      }
      paraphrases = v;
    } else {
      die(`Unknown argument: ${a}`);
    }
  }
  return { paraphrases };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One shared HTTP path for both endpoints, with light retry/backoff on 429/5xx.
async function anthropic(apiKey, path, body, { maxRetries = 5 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_VERSION,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch (networkErr) {
      // Connection-level failure — retryable.
      lastErr = networkErr;
      const delay = backoff(attempt);
      process.stderr.write(
        `  network error (${networkErr.message}); retry ${attempt + 1}/${maxRetries} in ${delay}ms\n`,
      );
      await sleep(delay);
      continue;
    }

    if (res.ok) {
      return res.json();
    }

    const text = await res.text().catch(() => "");
    const retryable = res.status === 429 || res.status >= 500;
    lastErr = new Error(`HTTP ${res.status} on ${path}: ${text.slice(0, 500)}`);
    if (!retryable || attempt === maxRetries) {
      throw lastErr;
    }
    // Honor Retry-After when present; otherwise exponential backoff with jitter.
    const retryAfter = Number.parseFloat(res.headers.get("retry-after") ?? "");
    const delay = Number.isFinite(retryAfter) ? retryAfter * 1000 : backoff(attempt);
    process.stderr.write(
      `  ${lastErr.message.slice(0, 120)}; retry ${attempt + 1}/${maxRetries} in ${delay}ms\n`,
    );
    await sleep(delay);
  }
  throw lastErr;
}

function backoff(attempt) {
  const base = Math.min(1000 * 2 ** attempt, 30000);
  return base + Math.floor(Math.random() * 500);
}

// Extract the concatenated text of all text blocks from a Messages response.
function extractText(message) {
  if (!message || !Array.isArray(message.content)) return "";
  return message.content
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
}

// Build the exact request body for an arm. The ONLY thing that varies is `system`.
function buildRequest(model, systemText, userText) {
  const body = {
    model,
    max_tokens: MAX_TOKENS,
    temperature: TEMPERATURE,
    messages: [{ role: "user", content: userText }],
  };
  if (systemText != null) body.system = systemText;
  return body;
}

function systemForArm(arm, litePayload) {
  if (arm === "hook_off") return null;
  if (arm === "hook_on_lite") return litePayload;
  if (arm === "terse_only") return TERSE_ONLY_SYSTEM;
  throw new Error(`unknown arm: ${arm}`);
}

// Generate (N-1) neutral paraphrases of a prompt. Paraphrase 0 is the verbatim
// original (added by the caller), so this is only invoked when N > 1.
async function paraphrase(apiKey, model, promptText, count) {
  const schemaHint =
    'Return ONLY a JSON array of strings, e.g. ["...","..."], with no prose, no keys, no code fences.';
  const body = {
    model,
    max_tokens: 2048,
    temperature: 1, // diversity wanted HERE only — never in the measured arms
    system:
      "You rewrite a user request into alternative phrasings that ask for exactly the same thing. " +
      "Preserve the full meaning, scope, every constraint, and any specific names, numbers, or code symbols. " +
      "Do not answer the request. Do not add or remove requirements. Vary wording and sentence structure only.",
    messages: [
      {
        role: "user",
        content:
          `Produce ${count} distinct paraphrases of the request below. ${schemaHint}\n\n` +
          `REQUEST:\n${promptText}`,
      },
    ],
  };
  const msg = await anthropic(apiKey, "/v1/messages", body);
  const raw = extractText(msg).trim();
  const arr = tolerantJsonArray(raw);
  // Defensive: keep only non-empty strings; pad by repeating the original if the
  // model under-produced (so arm comparability per index is preserved).
  const cleaned = arr.filter((s) => typeof s === "string" && s.trim().length > 0);
  while (cleaned.length < count) cleaned.push(promptText);
  return cleaned.slice(0, count);
}

// Tolerant array parse: strip ``` fences, grab the first [...] span, then JSON.parse.
function tolerantJsonArray(text) {
  let t = text.trim();
  t = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = t.indexOf("[");
  const end = t.lastIndexOf("]");
  if (start !== -1 && end !== -1 && end > start) t = t.slice(start, end + 1);
  try {
    const parsed = JSON.parse(t);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function main() {
  const { paraphrases } = parseArgs(process.argv.slice(2));

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || apiKey.trim() === "") {
    die(
      "ANTHROPIC_API_KEY is not set. Export it before running:\n" +
        "  export ANTHROPIC_API_KEY=sk-ant-...\n" +
        "run.js makes live Anthropic API calls and cannot proceed without it.",
    );
  }

  const model = process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_MODEL;

  // Load prompts.
  let entries;
  try {
    entries = await readdir(PROMPTS_DIR);
  } catch (e) {
    die(`Cannot read prompts directory ${PROMPTS_DIR}: ${e.message}`);
  }
  const promptFiles = entries.filter((f) => f.toLowerCase().endsWith(".txt")).sort();
  if (promptFiles.length === 0) {
    die(
      `No prompts found in ${PROMPTS_DIR} (expected *.txt files).\n` +
        "Add prompt files (one user prompt per file) and re-run. The full eval " +
        "uses 8 prompts x 5 paraphrases = 40 turns.",
    );
  }

  const litePayload = await readFile(LITE_PAYLOAD_PATH, "utf8");
  if (litePayload.trim() === "") {
    die(`Lite payload at ${LITE_PAYLOAD_PATH} is empty — nothing to inject.`);
  }

  // Ensure output dirs.
  for (const arm of ARMS) {
    await mkdir(join(OUT_DIR, arm), { recursive: true });
  }

  process.stderr.write(
    `model=${model}  temperature=${TEMPERATURE}  max_tokens=${MAX_TOKENS}  ` +
      `prompts=${promptFiles.length}  paraphrases=${paraphrases}  ` +
      `turns/arm=${promptFiles.length * paraphrases}\n`,
  );

  let written = 0;
  const failures = [];

  for (const file of promptFiles) {
    const promptName = basename(file, ".txt");
    const originalText = (await readFile(join(PROMPTS_DIR, file), "utf8")).trim();
    if (originalText === "") {
      process.stderr.write(`  skip empty prompt: ${file}\n`);
      continue;
    }

    // Variant 0 = verbatim; variants 1..N-1 = neutral paraphrases (one call/prompt).
    const variants = [originalText];
    if (paraphrases > 1) {
      try {
        const extra = await paraphrase(apiKey, model, originalText, paraphrases - 1);
        variants.push(...extra);
      } catch (e) {
        process.stderr.write(
          `  paraphrase failed for ${file} (${e.message}); falling back to verbatim repeats\n`,
        );
        while (variants.length < paraphrases) variants.push(originalText);
      }
    }

    for (let pIdx = 0; pIdx < variants.length; pIdx++) {
      const userText = variants[pIdx];
      const tag = `p${String(pIdx).padStart(2, "0")}`;

      for (const arm of ARMS) {
        const systemText = systemForArm(arm, litePayload);
        const request = buildRequest(model, systemText, userText);

        try {
          // Ground-truth input tokens via count_tokens on the EXACT request.
          // count_tokens does not accept max_tokens/temperature — send only the
          // prompt-shaping fields (model, system, messages) that determine tokens.
          const countBody = { model, messages: request.messages };
          if (request.system != null) countBody.system = request.system;
          const countRes = await anthropic(apiKey, "/v1/messages/count_tokens", countBody);

          const message = await anthropic(apiKey, "/v1/messages", request);

          const record = {
            arm,
            prompt_name: promptName,
            paraphrase_index: pIdx,
            is_verbatim: pIdx === 0,
            model,
            temperature: TEMPERATURE,
            max_tokens: MAX_TOKENS,
            system_label:
              arm === "hook_off"
                ? "(none)"
                : arm === "hook_on_lite"
                  ? "ruleset-lite.txt"
                  : "Be terse. Use fewer words.",
            system_chars: systemText == null ? 0 : systemText.length,
            user_text: userText,
            counted_input_tokens: countRes.input_tokens,
            response_text: extractText(message),
            stop_reason: message.stop_reason ?? null,
            usage: message.usage ?? null,
            response_model: message.model ?? null,
            captured_at: new Date().toISOString(),
          };

          const outPath = join(OUT_DIR, arm, `${promptName}__${tag}.json`);
          await writeFile(outPath, JSON.stringify(record, null, 2));
          written++;
          process.stderr.write(
            `  ok  ${arm.padEnd(12)} ${promptName} ${tag}  ` +
              `in=${countRes.input_tokens} out=${message.usage?.output_tokens ?? "?"} ` +
              `stop=${message.stop_reason ?? "?"}\n`,
          );
        } catch (e) {
          failures.push(`${arm}/${promptName} ${tag}: ${e.message}`);
          process.stderr.write(`  FAIL ${arm} ${promptName} ${tag}: ${e.message}\n`);
        }
      }
    }
  }

  process.stderr.write(`\nWrote ${written} record(s) to ${OUT_DIR}\n`);
  if (failures.length > 0) {
    process.stderr.write(`${failures.length} request(s) failed:\n`);
    for (const f of failures) process.stderr.write(`  - ${f}\n`);
    // Nonzero exit so a partial run is not mistaken for a clean one.
    process.exit(2);
  }
}

main().catch((e) => {
  die(`run.js fatal: ${e.stack || e.message}`);
});
