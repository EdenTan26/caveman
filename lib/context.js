// Build the exact Claude Code hook JSON envelope that carries the ruleset as
// additionalContext. JSON.stringify handles ALL escaping (quotes, newlines,
// backslashes) — the envelope is valid JSON by construction, so the runtime
// sh hooks never escape anything; they just `cat` the file this produces.
import fs from 'node:fs';

// additionalContext char cap. Above this Claude Code spills to a file and the
// context silently degrades, so we refuse to ship a payload near it.
export const CAP = 10000;
export const BUDGET = 6000; // internal budget, well under CAP

export function buildEnvelope(hookEventName, additionalContext) {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName, additionalContext },
  });
}

// Read a ruleset payload .txt and return the two event envelopes for it.
export function envelopesForPayload(payloadPath) {
  const text = fs.readFileSync(payloadPath, 'utf8');
  if (text.length >= BUDGET) {
    throw new Error(
      `payload ${payloadPath} is ${text.length} chars (>= ${BUDGET} budget; cap ${CAP})`
    );
  }
  return {
    session: buildEnvelope('SessionStart', text),
    prompt: buildEnvelope('UserPromptSubmit', text),
  };
}
