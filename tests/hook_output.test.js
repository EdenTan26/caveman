import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { envelopesForPayload } from '../lib/context.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Materialize a runtime hook dir the way the installer would (sh + escaped JSON).
function deploy() {
  const hookdir = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-hd-'));
  for (const f of ['caveman-flag.sh', 'caveman-session-start.sh', 'caveman-user-prompt-submit.sh']) {
    fs.copyFileSync(path.join(REPO, 'hooks', f), path.join(hookdir, f));
  }
  for (const mode of ['lite', 'full', 'ultra']) {
    const env = envelopesForPayload(path.join(REPO, 'hooks', 'payloads', `ruleset-${mode}.txt`));
    fs.writeFileSync(path.join(hookdir, `session-${mode}.json`), env.session);
    fs.writeFileSync(path.join(hookdir, `prompt-${mode}.json`), env.prompt);
  }
  return hookdir;
}
function cfgWith(mode) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-cf-'));
  if (mode) fs.writeFileSync(path.join(d, '.caveman-mode'), mode + '\n');
  return d;
}
function run(hookfile, cfgdir, input = '') {
  const r = spawnSync('sh', [hookfile], { env: { ...process.env, CLAUDE_CONFIG_DIR: cfgdir }, input, encoding: 'utf8' });
  return { stdout: r.stdout || '', status: r.status };
}

const HD = deploy();
const SES = path.join(HD, 'caveman-session-start.sh');
const UPS = path.join(HD, 'caveman-user-prompt-submit.sh');

test('hooks pass sh -n and dash -n', () => {
  for (const f of [SES, UPS]) {
    assert.equal(spawnSync('sh', ['-n', f]).status, 0);
    const d = spawnSync('dash', ['-n', f]);
    if (d.error && d.error.code === 'ENOENT') continue;
    assert.equal(d.status, 0);
  }
});

test('SessionStart: valid envelope at default lite, additionalContext non-empty < 10000, exit 0', () => {
  const { stdout, status } = run(SES, cfgWith(null));
  assert.equal(status, 0);
  const j = JSON.parse(stdout);
  assert.equal(j.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.ok(j.hookSpecificOutput.additionalContext.length > 0);
  assert.ok(j.hookSpecificOutput.additionalContext.length < 10000);
});

test('SessionStart: full and ultra select their own payloads', () => {
  const full = JSON.parse(run(SES, cfgWith('full')).stdout).hookSpecificOutput.additionalContext;
  const ultra = JSON.parse(run(SES, cfgWith('ultra')).stdout).hookSpecificOutput.additionalContext;
  assert.ok(full.includes('(full)'));
  assert.ok(ultra.includes('(ultra)'));
});

test('SessionStart: off => empty stdout, exit 0', () => {
  const { stdout, status } = run(SES, cfgWith('off'));
  assert.equal(status, 0);
  assert.equal(stdout, '');
});

test('UserPromptSubmit: valid envelope, hookEventName UserPromptSubmit, exit 0', () => {
  const { stdout, status } = run(UPS, cfgWith(null), '{"prompt":"hello"}');
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout).hookSpecificOutput.hookEventName, 'UserPromptSubmit');
});

test('UserPromptSubmit: empty/malformed stdin still exits 0 (NEVER 2)', () => {
  for (const input of ['', 'not json at all', '{bad', '{"prompt":']) {
    const { status } = run(UPS, cfgWith(null), input);
    assert.equal(status, 0, `input ${JSON.stringify(input)} -> exit 0`);
  }
});

test('UserPromptSubmit: off => empty stdout, exit 0', () => {
  const { stdout, status } = run(UPS, cfgWith('off'), '{"prompt":"hi"}');
  assert.equal(status, 0);
  assert.equal(stdout, '');
});

test('UserPromptSubmit: "/caveman ultra" in the prompt flips the persisted flag', () => {
  const d = cfgWith(null);
  const { stdout, status } = run(UPS, d, '{"prompt":"ok now /caveman ultra please"}');
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout).hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.equal(fs.readFileSync(path.join(d, '.caveman-mode'), 'utf8').trim(), 'ultra');
});

test('UserPromptSubmit: "caveman off" flips to off and emits nothing', () => {
  const d = cfgWith('lite');
  const { stdout, status } = run(UPS, d, '{"prompt":"caveman off please"}');
  assert.equal(status, 0);
  assert.equal(stdout, '');
  assert.equal(fs.readFileSync(path.join(d, '.caveman-mode'), 'utf8').trim(), 'off');
});
