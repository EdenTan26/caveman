import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(REPO, 'hooks', 'caveman-flag.sh');

function tmpcfg() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-flag-'));
}
function sh(dir, snippet, opts = {}) {
  return execFileSync('sh', ['-c', `. "${LIB}"; ${snippet}`], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: dir },
    encoding: 'utf8',
    ...opts,
  });
}
function read(dir) {
  return sh(dir, 'caveman_read_mode').trim();
}
function writeFlag(dir, content) {
  fs.writeFileSync(path.join(dir, '.caveman-mode'), content);
}

test('flag syntax is valid under sh -n and dash -n', () => {
  execFileSync('sh', ['-n', LIB]);
  try { execFileSync('dash', ['-n', LIB]); } catch (e) { if (e.code !== 'ENOENT') throw e; }
});

test('read: default lite when flag absent', () => {
  assert.equal(read(tmpcfg()), 'lite');
});

test('read: each allowlisted token echoed', () => {
  for (const t of ['off', 'lite', 'full', 'ultra']) {
    const d = tmpcfg();
    writeFlag(d, t + '\n');
    assert.equal(read(d), t);
  }
});

test('read: case-insensitive (ULTRA -> ultra)', () => {
  const d = tmpcfg();
  writeFlag(d, 'ULTRA\n');
  assert.equal(read(d), 'ultra');
});

test('read: non-allowlist junk -> lite (exact match, not substring)', () => {
  for (const junk of ['fullish', 'litefull', 'offoff', '', 'xxxxx', '12345']) {
    const d = tmpcfg();
    writeFlag(d, junk + '\n');
    assert.equal(read(d), 'lite', `junk ${JSON.stringify(junk)} -> lite`);
  }
});

test('read: first line only (anti multi-line smuggle)', () => {
  const d = tmpcfg();
  writeFlag(d, 'lite\nfull\n');
  assert.equal(read(d), 'lite');
});

test('read: shell-injection content collapses to inert default, executes nothing', () => {
  const d = tmpcfg();
  const canary = path.join(d, 'canary');
  fs.writeFileSync(canary, 'alive');
  writeFlag(d, `lite; rm -rf ${canary}\n`);
  assert.equal(read(d), 'lite');
  assert.ok(fs.existsSync(canary), 'canary not deleted -> content never executed');
});

test('read: symlinked flag file -> default lite, NOT the target content', () => {
  const d = tmpcfg();
  const real = path.join(d, 'real-ultra');
  fs.writeFileSync(real, 'ultra\n');
  fs.symlinkSync(real, path.join(d, '.caveman-mode'));
  assert.equal(read(d), 'lite', 'attacker cannot force a mode via symlink');
});

test('read: symlinked parent dir -> default lite', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-base-'));
  const realdir = path.join(base, 'realcfg');
  fs.mkdirSync(realdir);
  fs.writeFileSync(path.join(realdir, '.caveman-mode'), 'ultra\n');
  const linkdir = path.join(base, 'linkcfg');
  fs.symlinkSync(realdir, linkdir);
  assert.equal(read(linkdir), 'lite');
});

test('read: fifo / non-regular file -> lite without hanging', () => {
  const d = tmpcfg();
  try {
    execFileSync('mkfifo', [path.join(d, '.caveman-mode')]);
  } catch (e) {
    if (e.code === 'ENOENT') return; // no mkfifo on this box; skip
    throw e;
  }
  assert.equal(read(d), 'lite');
});

test('read: 64-byte newline-less input terminates and yields lite', () => {
  const d = tmpcfg();
  writeFlag(d, 'a'.repeat(64));
  assert.equal(read(d), 'lite');
});

test('write: valid token persisted as 0600, single token + newline', () => {
  const d = tmpcfg();
  sh(d, 'caveman_write_mode ultra');
  const f = path.join(d, '.caveman-mode');
  assert.equal(fs.readFileSync(f, 'utf8'), 'ultra\n');
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.equal(read(d), 'ultra');
  assert.ok(fs.readdirSync(d).every((n) => !n.endsWith('.tmp')), 'no temp left');
});

test('write: bad arg is a no-op (exit 0, no flag created)', () => {
  const d = tmpcfg();
  const out = sh(d, 'caveman_write_mode bogus; echo "rc=$?"');
  assert.match(out, /rc=0/);
  assert.ok(!fs.existsSync(path.join(d, '.caveman-mode')), 'no flag written for bad arg');
});

test('write: refuses to write through a symlink (exit 1, target untouched)', () => {
  const d = tmpcfg();
  const target = path.join(d, 'target');
  fs.writeFileSync(target, 'ORIGINAL');
  fs.symlinkSync(target, path.join(d, '.caveman-mode'));
  let rc = 0;
  try {
    execFileSync('sh', ['-c', `. "${LIB}"; caveman_write_mode full`], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: d }, stdio: 'pipe',
    });
  } catch (e) {
    rc = e.status;
  }
  assert.equal(rc, 1, 'write through symlink exits 1');
  assert.equal(fs.readFileSync(target, 'utf8'), 'ORIGINAL', 'symlink target NOT clobbered');
});

test('parse_and_toggle: precedence slash > off > on', () => {
  let d = tmpcfg();
  assert.equal(sh(d, 'caveman_parse_and_toggle "please /caveman off now"').trim(), 'off');
  d = tmpcfg();
  assert.equal(sh(d, 'caveman_parse_and_toggle "talk like caveman please"').trim(), 'lite');
  d = tmpcfg();
  assert.equal(sh(d, 'caveman_parse_and_toggle "caveman off"').trim(), 'off', 'off beats bare-on');
  d = tmpcfg();
  writeFlag(d, 'full\n');
  assert.equal(sh(d, 'caveman_parse_and_toggle "tell me about /cavemania stuff"').trim(), 'full', 'no match -> current mode');
  d = tmpcfg();
  writeFlag(d, 'full\n');
  assert.equal(sh(d, 'caveman_parse_and_toggle "/caveman bogus"').trim(), 'full', 'bogus arg -> no write, current mode');
});
