import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseTolerant,
  stripJsonc,
  normalizeShape,
  commandIncludesMarker,
  hasMarker,
  isAuthored,
  validateHookFields,
  serialize,
  atomicWrite,
} from '../lib/settings.js';
import { MARK_SS } from '../lib/paths.js';

test('parseTolerant: strict JSON, no JSONC flag', () => {
  const { cfg, sawJsonc } = parseTolerant('{"a":1}');
  assert.deepEqual(cfg, { a: 1 });
  assert.equal(sawJsonc, false);
});

test('parseTolerant: JSONC comments + trailing comma -> sawJsonc true, usable cfg', () => {
  const raw = '{\n  // a comment\n  "a": 1,\n  "b": [1, 2,],\n  /* block */ "c": "x",\n}';
  const { cfg, sawJsonc } = parseTolerant(raw);
  assert.equal(sawJsonc, true);
  assert.deepEqual(cfg, { a: 1, b: [1, 2], c: 'x' });
});

test('stripJsonc: does NOT corrupt comment-like sequences inside strings', () => {
  const raw = '{"url":"http://x.com","p":"a/* not a comment */b"}';
  const cfg = JSON.parse(stripJsonc(raw));
  assert.equal(cfg.url, 'http://x.com');
  assert.equal(cfg.p, 'a/* not a comment */b');
});

test('parseTolerant: truncated garbage throws (caller must abort)', () => {
  assert.throws(() => parseTolerant('{"a":'), /unparseable/);
});

test('normalizeShape: missing/array/non-object handling', () => {
  assert.deepEqual(normalizeShape({}).hooks.SessionStart, []);
  assert.deepEqual(normalizeShape({ hooks: {} }).hooks.SessionStart, []);
  const keep = normalizeShape({ hooks: { SessionStart: [{ hooks: [] }] } });
  assert.equal(keep.hooks.SessionStart.length, 1);
  assert.ok('UserPromptSubmit' in normalizeShape({}, { ensureUps: true }).hooks);
  assert.throws(() => normalizeShape({ hooks: [] }), /not an object/);
  assert.throws(() => normalizeShape(null), /not a JSON object/);
});

test('marker matching is path-segment scoped, not bare-token', () => {
  assert.ok(commandIncludesMarker(`sh "/x/.claude/hooks/caveman/caveman-session-start.sh"`, MARK_SS));
  assert.ok(!commandIncludesMarker('echo caveman-session-start.sh.bak', MARK_SS));
  assert.ok(isAuthored(`sh "/a/hooks/caveman/caveman-session-start.sh"`));
  assert.ok(!isAuthored('node /a/hooks/gsd-check-update.js'));
  const arr = [{ hooks: [{ type: 'command', command: `sh "/h/caveman/caveman-session-start.sh"` }] }];
  assert.ok(hasMarker(arr, MARK_SS));
  assert.ok(!hasMarker([{ hooks: [{ type: 'command', command: 'node x.js' }] }], MARK_SS));
});

test('validateHookFields: flags empty command, bad type, string timeout; reports authored', () => {
  const cfg = {
    hooks: {
      SessionStart: [
        { hooks: [{ type: 'command', command: 'node ok.js' }] }, // valid
        { hooks: [{ type: 'command', command: '' }] }, // invalid: empty command
        { hooks: [{ type: 'weird' }] }, // invalid: unknown type
        { hooks: [{ type: 'command', command: 'x', timeout: '5' }] }, // invalid: string timeout
      ],
    },
  };
  const v = validateHookFields(cfg);
  const reasons = v.map((x) => x.reason).join(' | ');
  assert.match(reasons, /command missing\/empty/);
  assert.match(reasons, /type .* missing\/unknown/);
  assert.match(reasons, /timeout is not a number/);
  assert.ok(v.every((x) => x.authored === false), 'none authored here');
});

test('validateHookFields: clean config yields zero verdicts', () => {
  const cfg = { hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'node a.js', timeout: 5 }] }] } };
  assert.equal(validateHookFields(cfg).length, 0);
});

test('atomicWrite: writes content, mode 0600, leaves no .tmp', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman-aw-'));
  const f = path.join(dir, 'settings.json');
  atomicWrite(f, serialize({ ok: true }), 0o600);
  assert.equal(fs.readFileSync(f, 'utf8'), '{\n  "ok": true\n}\n');
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.ok(fs.readdirSync(dir).every((n) => !n.endsWith('.tmp')), 'no temp left behind');
  fs.rmSync(dir, { recursive: true, force: true });
});
