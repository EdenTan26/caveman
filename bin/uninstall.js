#!/usr/bin/env node
// caveman uninstaller. Surgically removes ONLY caveman's hooks (author-scoped by
// marker), leaving every other hook byte-identical. Node stdlib only.
//
// Usage: node bin/uninstall.js [--restore] [--purge]
//   --restore  restore the pristine settings.json.bak instead of surgical edit
//   --purge    also delete the ~/.caveman-mode flag file
import fs from 'node:fs';
import path from 'node:path';
import { paths, MARK_SS, MARK_UPS } from '../lib/paths.js';
import { parseTolerant, validateHookFields, serialize, atomicWrite, commandIncludesMarker } from '../lib/settings.js';

const args = new Set(process.argv.slice(2));
const RESTORE = args.has('--restore');
const PURGE = args.has('--purge');

function log(...a) { console.log('caveman:', ...a); }
function warn(...a) { console.warn('caveman: WARNING:', ...a); }

function removeRuntimeArtifacts(P) {
  if (fs.existsSync(P.hookdir)) {
    for (const f of fs.readdirSync(P.hookdir)) {
      fs.rmSync(path.join(P.hookdir, f), { force: true });
    }
    try { fs.rmdirSync(P.hookdir); } catch {}
  }
  if (PURGE && fs.existsSync(P.flag)) {
    fs.rmSync(P.flag, { force: true });
    log('purged flag', P.flag);
  }
}

function main() {
  const P = paths();
  if (!fs.existsSync(P.settings)) {
    log('no settings.json — nothing to uninstall.');
    removeRuntimeArtifacts(P);
    return;
  }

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
    const raw = fs.readFileSync(P.settings, 'utf8');
    let cfg, sawJsonc;
    try {
      ({ cfg, sawJsonc } = parseTolerant(raw));
    } catch (e) {
      console.error('caveman: ' + e.message + ' — refusing to write. Fix or remove settings.json.');
      process.exit(1);
    }

    // Refuse to surgically edit a JSONC file (would strip comments). A
    // wholesale --restore from the pristine .bak is still allowed.
    if (sawJsonc && !(RESTORE && fs.existsSync(P.bak))) {
      console.error('caveman: settings.json contains comments/trailing commas (JSONC). Refusing to surgically edit it.');
      console.error('caveman: convert it to plain JSON, or remove the caveman hook entries by hand.');
      process.exit(1);
    }

    // Safety backup (even uninstall is reversible).
    const pre = path.join(P.configDir, `settings.json.pre-uninstall.${Date.now()}`);
    fs.copyFileSync(P.settings, pre);

    // --restore path: return the canonical pristine backup wholesale.
    if (RESTORE) {
      if (fs.existsSync(P.bak)) {
        atomicWrite(P.settings, fs.readFileSync(P.bak, 'utf8'), 0o600);
        log('restored pristine', P.bak, '->', P.settings, '(pre-uninstall safety copy at', pre + ')');
        removeRuntimeArtifacts(P);
        return;
      }
      warn('--restore requested but no settings.json.bak found; falling back to surgical removal.');
    }

    // Surgical author-scoped removal.
    let removed = 0;
    const hooks = cfg?.hooks;
    if (hooks && typeof hooks === 'object') {
      for (const [event, marker] of [['SessionStart', MARK_SS], ['UserPromptSubmit', MARK_UPS]]) {
        if (!Array.isArray(hooks[event])) continue;
        hooks[event] = hooks[event]
          .map((group) => {
            if (!Array.isArray(group?.hooks)) return group;
            const before = group.hooks.length;
            const kept = group.hooks.filter((h) => !commandIncludesMarker(h?.command, marker));
            removed += before - kept.length;
            return { ...group, hooks: kept };
          })
          .filter((group) => !Array.isArray(group?.hooks) || group.hooks.length > 0);
        if (hooks[event].length === 0) delete hooks[event];
      }
    }

    if (removed === 0) {
      log('no caveman entries found (already uninstalled). settings.json left untouched.');
      fs.rmSync(pre, { force: true }); // no change made; drop the pointless backup
      removeRuntimeArtifacts(P);
      return;
    }

    // Validate-before-write (log non-authored bad siblings, never delete them).
    for (const v of validateHookFields(cfg)) {
      if (v.authored) {
        console.error(`caveman: ABORT — produced an invalid authored entry at ${v.path}: ${v.reason}.`);
        process.exit(1);
      }
      warn(`pre-existing entry at ${v.path} would be dropped by Claude Code: ${v.reason} (left untouched).`);
    }

    atomicWrite(P.settings, serialize(cfg), 0o600);
    log(`removed ${removed} caveman hook entr${removed === 1 ? 'y' : 'ies'} from`, P.settings);

    // Self-verify markers gone.
    const { cfg: vcfg } = parseTolerant(fs.readFileSync(P.settings, 'utf8'));
    const stillSS = (vcfg.hooks?.SessionStart || []).some((g) => (g.hooks || []).some((h) => commandIncludesMarker(h?.command, MARK_SS)));
    const stillUPS = (vcfg.hooks?.UserPromptSubmit || []).some((g) => (g.hooks || []).some((h) => commandIncludesMarker(h?.command, MARK_UPS)));
    if (stillSS || stillUPS) {
      console.error('caveman: post-uninstall verify FAILED. Pre-uninstall backup at', pre);
      process.exit(1);
    }

    removeRuntimeArtifacts(P);
    if (!PURGE && fs.existsSync(P.flag)) log('kept flag', P.flag, '(use --purge to remove your mode preference).');
    log('done.');
  } finally {
    try { fs.closeSync(lockFd); } catch {}
    try { fs.unlinkSync(P.lock); } catch {}
  }
}

main();
