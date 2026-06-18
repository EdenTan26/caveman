#!/usr/bin/env node
// caveman installer. Safely wires the SessionStart (always-on) + optional
// UserPromptSubmit (per-turn reinforcement) hooks into ~/.claude/settings.json
// WITHOUT clobbering any existing hook. Node stdlib only; no npm, no network.
//
// Usage: node bin/install.js [--no-ups]
//   --no-ups   install SessionStart only (skip the per-turn reinforcement hook)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { paths, MARK_SS, MARK_UPS } from '../lib/paths.js';
import { envelopesForPayload } from '../lib/context.js';
import {
  parseTolerant,
  normalizeShape,
  hasMarker,
  validateHookFields,
  serialize,
  atomicWrite,
} from '../lib/settings.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const UPS_ENABLED = !args.has('--no-ups');
const MODES = ['lite', 'full', 'ultra'];

function log(...a) { console.log('caveman:', ...a); }
function warn(...a) { console.warn('caveman: WARNING:', ...a); }

// Step 1: materialize the runtime hooks + escaped context payloads into HOOKDIR.
function materializeHooks(P) {
  fs.mkdirSync(P.hookdir, { recursive: true, mode: 0o700 });
  for (const f of ['caveman-flag.sh', 'caveman-session-start.sh', 'caveman-user-prompt-submit.sh']) {
    fs.copyFileSync(path.join(REPO, 'hooks', f), path.join(P.hookdir, f));
    fs.chmodSync(path.join(P.hookdir, f), 0o755);
  }
  for (const mode of MODES) {
    const env = envelopesForPayload(path.join(REPO, 'hooks', 'payloads', `ruleset-${mode}.txt`));
    const sj = path.join(P.hookdir, `session-${mode}.json`);
    const pj = path.join(P.hookdir, `prompt-${mode}.json`);
    fs.writeFileSync(sj, env.session); fs.chmodSync(sj, 0o644);
    fs.writeFileSync(pj, env.prompt); fs.chmodSync(pj, 0o644);
  }
}

// Step 1 (cont): prove the hooks are syntactically valid AND emit valid JSON
// with the right event name BEFORE we wire any path into settings.json.
function smokeTest(P) {
  for (const f of [P.flagLib, P.sessionHook, P.promptHook]) {
    execFileSync('sh', ['-n', f]); // throws on syntax error
  }
  // Isolated CLAUDE_CONFIG_DIR so the smoke run is deterministic (no real flag).
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-smoke-'));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: tmp };
  const ses = execFileSync('sh', [P.sessionHook], { input: '', env }).toString();
  const sj = JSON.parse(ses);
  if (sj?.hookSpecificOutput?.hookEventName !== 'SessionStart' || !sj.hookSpecificOutput.additionalContext) {
    throw new Error('SessionStart hook smoke test failed');
  }
  const ups = execFileSync('sh', [P.promptHook], { input: '{"prompt":"hi"}', env }).toString();
  const pj = JSON.parse(ups);
  if (pj?.hookSpecificOutput?.hookEventName !== 'UserPromptSubmit') {
    throw new Error('UserPromptSubmit hook smoke test failed');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

function main() {
  const P = paths();
  fs.mkdirSync(P.configDir, { recursive: true });

  // Step 0: advisory lock.
  let lockFd;
  try {
    lockFd = fs.openSync(P.lock, 'wx');
  } catch (e) {
    if (e.code === 'EEXIST') {
      console.error(`caveman: another install/uninstall is in progress (lock ${P.lock}). If stale, remove it.`);
      process.exit(1);
    }
    throw e;
  }

  try {
    // Step 1.
    materializeHooks(P);
    smokeTest(P);
    log('runtime hooks materialized + smoke-tested at', P.hookdir);

    // Steps 2-4: tolerant read / abort on unparseable.
    let cfg = {};
    let sawJsonc = false;
    const settingsExists = fs.existsSync(P.settings);
    if (settingsExists) {
      const raw = fs.readFileSync(P.settings, 'utf8');
      try {
        ({ cfg, sawJsonc } = parseTolerant(raw));
      } catch (e) {
        console.error('caveman: ' + e.message);
        console.error('caveman: refusing to write over a settings.json I cannot parse. Fix or remove it, then re-run.');
        process.exit(1);
      }

      // Step 4b: refuse JSONC. A strict write would strip the user's comments;
      // we never silently mutate what we cannot perfectly preserve.
      if (sawJsonc) {
        console.error('caveman: settings.json contains comments or trailing commas (JSONC).');
        console.error('caveman: refusing to auto-edit it — a strict write would strip them. Convert to plain JSON, then re-run.');
        process.exit(1);
      }

      // Step 5: backup-once (pristine), else timestamped audit copy.
      if (!fs.existsSync(P.bak)) {
        fs.copyFileSync(P.settings, P.bak);
        log('backed up pristine settings ->', P.bak);
      } else {
        const ts = path.join(P.configDir, `settings.json.bak.${Date.now()}`);
        fs.copyFileSync(P.settings, ts);
        log('canonical .bak already exists (kept); wrote audit backup ->', ts);
      }
    }

    // Step 6: defensive shape normalize (on the object we will write).
    const next = normalizeShape(structuredClone(cfg), { ensureUps: UPS_ENABLED });

    // Step 7: author-scoped idempotency.
    const ssPresent = hasMarker(next.hooks.SessionStart, MARK_SS);
    const upsPresent = hasMarker(next.hooks.UserPromptSubmit, MARK_UPS);
    if (ssPresent && (upsPresent || !UPS_ENABLED)) {
      log('already installed (idempotent no-op).');
      return;
    }

    // Step 8: build groups with ABSOLUTE, double-quoted command paths.
    const SS_GROUP = { hooks: [{ type: 'command', command: `sh "${P.sessionHook}"` }] };
    const UPS_GROUP = { hooks: [{ type: 'command', command: `sh "${P.promptHook}"`, timeout: 5 }] };

    // Step 9: append (only what's missing).
    const added = [];
    if (!ssPresent) { next.hooks.SessionStart.push(SS_GROUP); added.push(['SessionStart', SS_GROUP]); }
    if (UPS_ENABLED && !upsPresent) { next.hooks.UserPromptSubmit.push(UPS_GROUP); added.push(['UserPromptSubmit', UPS_GROUP]); }

    // Step 10: validate-before-write. Abort on our own bad entry; LOG (don't
    // delete) a pre-existing bad sibling so the user knows CC may reject it.
    for (const v of validateHookFields(next)) {
      if (v.authored) {
        console.error(`caveman: ABORT — our own entry is invalid at ${v.path}: ${v.reason}. Wrote nothing.`);
        process.exit(1);
      }
      warn(`pre-existing entry at ${v.path} would be dropped by Claude Code strict validation: ${v.reason} (left untouched).`);
    }

    // Step 11: serialize (JSONC already refused above, so no comment-loss path).
    const text = serialize(next);

    // Step 12: atomic 0600 write.
    atomicWrite(P.settings, text, 0o600);

    // Step 13: group-only diff.
    log('added to', P.settings + ':');
    for (const [event, group] of added) {
      console.log(`  + hooks.${event} += ` + JSON.stringify(group, null, 2).replace(/\n/g, '\n  '));
    }
    if (settingsExists) log('backup at', P.bak);

    // Step 14: post-write self-verify.
    const verifyRaw = fs.readFileSync(P.settings, 'utf8');
    const { cfg: vcfg } = parseTolerant(verifyRaw);
    const vbad = validateHookFields(vcfg).filter((v) => v.authored);
    if (vbad.length || !hasMarker(vcfg.hooks?.SessionStart, MARK_SS)) {
      console.error('caveman: post-write verify FAILED. Restore with:  cp', P.bak, P.settings);
      process.exit(1);
    }
    if (UPS_ENABLED && !hasMarker(vcfg.hooks?.UserPromptSubmit, MARK_UPS)) {
      console.error('caveman: post-write verify FAILED (UPS). Restore with:  cp', P.bak, P.settings);
      process.exit(1);
    }
    log('verified. Restart Claude Code (or start a new session) to activate. Default mode: lite.');
    log('toggle:  /caveman lite|full|ultra|off   or say "stop caveman" / "talk like caveman".');
  } finally {
    try { fs.closeSync(lockFd); } catch {}
    try { fs.unlinkSync(P.lock); } catch {}
  }
}

main();
