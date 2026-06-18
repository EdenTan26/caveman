// Clean, dependency-free settings.json safety library. Reimplemented from
// scratch (no third-party code). Pure functions so they unit-test in isolation.
//
// Why this exists: Claude Code parses ~/.claude/settings.json strictly. A single
// malformed hook entry can cause it to reject the file — taking ALL the user's
// hooks with it. So we: read tolerantly, NEVER overwrite a file we can't parse,
// validate every entry before writing, and write atomically.
import fs from 'node:fs';
import path from 'node:path';
import { MARK_SS, MARK_UPS } from './paths.js';

// Claude Code hook types (only `command` carries a shell command we validate
// deeply; the others are accepted as known shapes so we never false-flag them).
const KNOWN_TYPES = new Set(['command', 'http', 'mcp_tool', 'prompt', 'agent']);

// ---- tolerant read -------------------------------------------------------
// String-aware JSONC stripper (READ ONLY): removes // and /* */ comments and
// trailing commas without touching comment-like sequences inside strings.
export function stripJsonc(raw) {
  let out = '';
  let i = 0;
  const n = raw.length;
  let inStr = false;
  let strCh = '';
  let esc = false;
  while (i < n) {
    const c = raw[i];
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === strCh) inStr = false;
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      inStr = true;
      strCh = c;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && raw[i + 1] === '/') {
      while (i < n && raw[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && raw[i + 1] === '*') {
      i += 2;
      while (i < n && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

// Returns { cfg, sawJsonc }. Throws if unparseable even after JSONC stripping —
// the caller MUST abort rather than overwrite a file it cannot understand.
export function parseTolerant(raw) {
  try {
    return { cfg: JSON.parse(raw), sawJsonc: false };
  } catch {
    const stripped = stripJsonc(raw);
    try {
      return { cfg: JSON.parse(stripped), sawJsonc: true };
    } catch (e2) {
      throw new Error('settings.json is unparseable even after JSONC normalization: ' + e2.message);
    }
  }
}

// ---- shape defense -------------------------------------------------------
// Mutates `cfg` into a safe shape for appending. Throws (caller aborts) on a
// corrupt non-object hooks tree rather than guessing.
export function normalizeShape(cfg, { ensureUps = false } = {}) {
  if (cfg == null || typeof cfg !== 'object' || Array.isArray(cfg)) {
    throw new Error('settings root is not a JSON object');
  }
  if (cfg.hooks == null) cfg.hooks = {};
  else if (typeof cfg.hooks !== 'object' || Array.isArray(cfg.hooks)) {
    throw new Error('settings.hooks exists but is not an object — refusing to touch a corrupt shape');
  }
  if (!Array.isArray(cfg.hooks.SessionStart)) cfg.hooks.SessionStart = [];
  if (ensureUps && !Array.isArray(cfg.hooks.UserPromptSubmit)) cfg.hooks.UserPromptSubmit = [];
  return cfg;
}

// ---- author-scoped marker matching --------------------------------------
export function commandIncludesMarker(command, marker) {
  return typeof command === 'string' && command.includes(marker);
}

export function hasMarker(eventArr, marker) {
  if (!Array.isArray(eventArr)) return false;
  return eventArr.some(
    (g) => Array.isArray(g?.hooks) && g.hooks.some((h) => commandIncludesMarker(h?.command, marker))
  );
}

export function isAuthored(command) {
  return commandIncludesMarker(command, MARK_SS) || commandIncludesMarker(command, MARK_UPS);
}

// ---- strict validation (mirror of CC's schema; never mutates) ------------
// Returns an array of verdicts ONLY for entries that FAIL. Empty array = all OK.
// Each verdict: { path, reason, authored }.
export function validateHookFields(cfg) {
  const verdicts = [];
  const hooks = cfg?.hooks;
  if (!hooks || typeof hooks !== 'object') return verdicts;
  for (const [event, arr] of Object.entries(hooks)) {
    if (!Array.isArray(arr)) {
      verdicts.push({ path: `hooks.${event}`, reason: 'event value is not an array', authored: false });
      continue;
    }
    arr.forEach((group, gi) => {
      const gpath = `hooks.${event}[${gi}]`;
      if (!group || typeof group !== 'object' || Array.isArray(group)) {
        verdicts.push({ path: gpath, reason: 'group is not an object', authored: false });
        return;
      }
      if ('matcher' in group && typeof group.matcher !== 'string') {
        verdicts.push({ path: `${gpath}.matcher`, reason: 'matcher is not a string', authored: false });
      }
      if (!Array.isArray(group.hooks) || group.hooks.length === 0) {
        verdicts.push({ path: `${gpath}.hooks`, reason: 'hooks missing/empty/not an array', authored: false });
        return;
      }
      group.hooks.forEach((h, hi) => {
        const hpath = `${gpath}.hooks[${hi}]`;
        const authored = !!h && isAuthored(h.command);
        if (!h || typeof h !== 'object') {
          verdicts.push({ path: hpath, reason: 'hook is not an object', authored: false });
          return;
        }
        if (typeof h.type !== 'string' || !KNOWN_TYPES.has(h.type)) {
          verdicts.push({ path: hpath, reason: `type ${JSON.stringify(h.type)} missing/unknown`, authored });
          return;
        }
        if (h.type === 'command' && (typeof h.command !== 'string' || h.command.length === 0)) {
          verdicts.push({ path: hpath, reason: 'command missing/empty', authored });
        }
        if ('timeout' in h && typeof h.timeout !== 'number') {
          verdicts.push({ path: hpath, reason: 'timeout is not a number', authored });
        }
      });
    });
  }
  return verdicts;
}

// ---- atomic write --------------------------------------------------------
export function serialize(cfg) {
  return JSON.stringify(cfg, null, 2) + '\n';
}

// Write to a temp file in the SAME dir, fsync, chmod, rename over the target.
// CC's file-watcher only ever sees the old or the new complete file, never a
// partial one (rename within a filesystem is atomic).
export function atomicWrite(file, text, mode = 0o600) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, '.' + path.basename(file) + '.' + process.pid + '.tmp');
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}
