import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALL = path.join(REPO, 'bin', 'install.js');
const UNINSTALL = path.join(REPO, 'bin', 'uninstall.js');

const FIXTURE = {
  model: 'opus',
  hooks: {
    SessionStart: [
      { hooks: [{ type: 'command', command: 'node "/home/u/.claude/hooks/gsd-check-update.js"' }] },
      { matcher: '', hooks: [{ type: 'command', command: 'node /home/u/.claude/get-shit-right/hooks/gsr-check-update.js' }] },
      { hooks: [{ type: 'command', command: 'bash /home/u/.claude/hooks/gsd-session-state.sh' }] },
    ],
    PostToolUse: [
      { matcher: 'Bash|Edit', hooks: [{ type: 'command', command: 'node "/home/u/.claude/hooks/gsd-context-monitor.js"', timeout: 10 }] },
    ],
  },
};

function mkcfg() { return fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-uninst-')); }
function seed(d) {
  const raw = JSON.stringify(FIXTURE, null, 2);
  fs.writeFileSync(path.join(d, 'settings.json'), raw);
  return raw;
}
function read(d) { return fs.readFileSync(path.join(d, 'settings.json'), 'utf8'); }
function run(bin, d, args = []) {
  return spawnSync('node', [bin, ...args], { env: { ...process.env, CLAUDE_CONFIG_DIR: d }, encoding: 'utf8' });
}

test('uninstall: surgical removal restores the 3 original groups, drops UPS, keeps PostToolUse', () => {
  const d = mkcfg();
  seed(d);
  assert.equal(run(INSTALL, d).status, 0);
  assert.ok(fs.existsSync(path.join(d, 'hooks', 'caveman')), 'hooks deployed');
  const r = run(UNINSTALL, d);
  assert.equal(r.status, 0, r.stderr);
  const after = JSON.parse(read(d));
  assert.deepEqual(after.hooks.SessionStart, FIXTURE.hooks.SessionStart, 'back to original 3');
  assert.ok(!('UserPromptSubmit' in after.hooks), 'empty UPS key dropped');
  assert.deepEqual(after.hooks.PostToolUse, FIXTURE.hooks.PostToolUse, 'PostToolUse untouched');
  assert.ok(!fs.existsSync(path.join(d, 'hooks', 'caveman')), 'runtime artifacts removed');
});

test('uninstall --restore: returns the pristine backup byte-for-byte', () => {
  const d = mkcfg();
  const rawOrig = seed(d);
  run(INSTALL, d);
  const r = run(UNINSTALL, d, ['--restore']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(d), rawOrig, 'settings.json == pristine original');
});

test('uninstall: no-op when nothing installed, settings untouched', () => {
  const d = mkcfg();
  const rawOrig = seed(d);
  const r = run(UNINSTALL, d);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /no caveman entries/);
  assert.equal(read(d), rawOrig, 'untouched (no pointless rewrite)');
});

test('uninstall: keeps flag by default, removes it with --purge', () => {
  const d = mkcfg();
  seed(d);
  run(INSTALL, d);
  fs.writeFileSync(path.join(d, '.caveman-mode'), 'ultra\n');
  run(UNINSTALL, d);
  assert.ok(fs.existsSync(path.join(d, '.caveman-mode')), 'flag kept by default');
  run(INSTALL, d);
  run(UNINSTALL, d, ['--purge']);
  assert.ok(!fs.existsSync(path.join(d, '.caveman-mode')), 'flag purged with --purge');
});
