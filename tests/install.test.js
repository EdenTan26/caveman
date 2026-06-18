import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALL = path.join(REPO, 'bin', 'install.js');

// Mirrors the real ~/.claude/settings.json shape: 3 SessionStart groups (one
// with matcher ""), plus PostToolUse + PreToolUse, plus non-hook keys.
const FIXTURE = {
  env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' },
  model: 'opus',
  hooks: {
    SessionStart: [
      { hooks: [{ type: 'command', command: 'node "/home/u/.claude/hooks/gsd-check-update.js"' }] },
      { matcher: '', hooks: [{ type: 'command', command: 'node /home/u/.claude/get-shit-right/hooks/gsr-check-update.js' }] },
      { hooks: [{ type: 'command', command: 'bash /home/u/.claude/hooks/gsd-session-state.sh' }] },
    ],
    PostToolUse: [
      { matcher: 'Bash|Edit|Write', hooks: [{ type: 'command', command: 'node "/home/u/.claude/hooks/gsd-context-monitor.js"', timeout: 10 }] },
    ],
    PreToolUse: [
      { matcher: 'Write|Edit', hooks: [{ type: 'command', command: 'node "/home/u/.claude/hooks/gsd-prompt-guard.js"', timeout: 5 }] },
    ],
  },
  enabledPlugins: { 'superpowers@claude-plugins-official': true },
};

function mkcfg() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-inst-'));
}
function seed(d, obj = FIXTURE) {
  const raw = JSON.stringify(obj, null, 2);
  fs.writeFileSync(path.join(d, 'settings.json'), raw);
  return raw;
}
function read(d) {
  return fs.readFileSync(path.join(d, 'settings.json'), 'utf8');
}
function runInstall(d, args = []) {
  return spawnSync('node', [INSTALL, ...args], { env: { ...process.env, CLAUDE_CONFIG_DIR: d }, encoding: 'utf8' });
}

test('install: adds exactly one SessionStart group, creates UserPromptSubmit, preserves everything else', () => {
  const d = mkcfg();
  const rawOrig = seed(d);
  const r = runInstall(d);
  assert.equal(r.status, 0, r.stderr);
  const after = JSON.parse(read(d));
  assert.equal(after.hooks.SessionStart.length, 4, 'SessionStart 3 -> 4');
  assert.deepEqual(after.hooks.SessionStart.slice(0, 3), FIXTURE.hooks.SessionStart, '3 originals intact');
  assert.deepEqual(after.hooks.PostToolUse, FIXTURE.hooks.PostToolUse);
  assert.deepEqual(after.hooks.PreToolUse, FIXTURE.hooks.PreToolUse);
  assert.deepEqual(after.enabledPlugins, FIXTURE.enabledPlugins);
  assert.equal(after.model, 'opus');
  // our SessionStart command: absolute, double-quoted, no '~'
  const ours = after.hooks.SessionStart[3].hooks[0].command;
  assert.match(ours, /^sh "\/.+\/hooks\/caveman\/caveman-session-start\.sh"$/);
  assert.ok(!ours.includes('~'));
  // UPS created with one timed group
  assert.equal(after.hooks.UserPromptSubmit.length, 1);
  assert.match(after.hooks.UserPromptSubmit[0].hooks[0].command, /caveman-user-prompt-submit\.sh"$/);
  assert.equal(after.hooks.UserPromptSubmit[0].hooks[0].timeout, 5);
  // pristine backup == original bytes
  assert.equal(fs.readFileSync(path.join(d, 'settings.json.bak'), 'utf8'), rawOrig);
});

test('install: --no-ups installs SessionStart only', () => {
  const d = mkcfg();
  seed(d);
  assert.equal(runInstall(d, ['--no-ups']).status, 0);
  const after = JSON.parse(read(d));
  assert.equal(after.hooks.SessionStart.length, 4);
  assert.ok(!('UserPromptSubmit' in after.hooks), 'no UPS group when --no-ups');
});

test('install: idempotent no-op on re-run', () => {
  const d = mkcfg();
  seed(d);
  runInstall(d);
  const after1 = read(d);
  const r2 = runInstall(d);
  assert.equal(r2.status, 0);
  assert.match(r2.stdout, /already installed/);
  assert.equal(read(d), after1, 'second run leaves file identical');
  assert.equal(JSON.parse(read(d)).hooks.SessionStart.length, 4);
});

test('install: JSONC settings.json -> HARD ABORT, file untouched, no backup', () => {
  const d = mkcfg();
  const raw = '{\n  // my comment\n  "model": "opus",\n  "hooks": { "SessionStart": [] },\n}';
  fs.writeFileSync(path.join(d, 'settings.json'), raw);
  const r = runInstall(d);
  assert.notEqual(r.status, 0, 'nonzero exit');
  assert.equal(read(d), raw, 'original byte-unchanged');
  assert.ok(!fs.existsSync(path.join(d, 'settings.json.bak')), 'no backup written on abort');
});

test('install: unparseable settings.json -> HARD ABORT, untouched', () => {
  const d = mkcfg();
  const raw = '{"hooks": ';
  fs.writeFileSync(path.join(d, 'settings.json'), raw);
  const r = runInstall(d);
  assert.notEqual(r.status, 0);
  assert.equal(read(d), raw);
});

test('install: pre-existing malformed sibling is WARNED, not deleted; install still proceeds', () => {
  const d = mkcfg();
  const fix = structuredClone(FIXTURE);
  fix.hooks.SessionStart.push({ hooks: [{ type: 'command' }] }); // missing command, non-authored
  seed(d, fix);
  const r = runInstall(d);
  assert.equal(r.status, 0, 'proceeds despite bad sibling');
  assert.match(r.stderr, /would be dropped by Claude Code/);
  const after = JSON.parse(read(d));
  const badStillThere = after.hooks.SessionStart.some(
    (g) => Array.isArray(g.hooks) && g.hooks.some((h) => h.type === 'command' && !('command' in h))
  );
  assert.ok(badStillThere, 'malformed sibling preserved, never deleted');
});

test('install: fresh machine (no settings.json) creates one with our group, no backup', () => {
  const d = mkcfg();
  const r = runInstall(d);
  assert.equal(r.status, 0, r.stderr);
  const after = JSON.parse(read(d));
  assert.equal(after.hooks.SessionStart.length, 1);
  assert.ok(!fs.existsSync(path.join(d, 'settings.json.bak')), 'nothing to back up');
});

test('install: marker appears exactly once after install', () => {
  const d = mkcfg();
  seed(d);
  runInstall(d);
  const raw = read(d);
  const count = (raw.match(/caveman-session-start\.sh/g) || []).length;
  assert.equal(count, 1);
});
