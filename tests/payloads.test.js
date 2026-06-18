import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED = { lite: 2685, full: 2802, ultra: 3110 };
const FORBIDDEN_UNICODE = ['—', '–', '→', '…', '·']; // em/en dash, arrow, ellipsis, middot

for (const [mode, bytes] of Object.entries(EXPECTED)) {
  test(`payload ${mode}: exact byte count, ascii-only, no unicode, ends '.', no trailing newline, no persona leak, under budget`, () => {
    const p = path.join(REPO, 'hooks', 'payloads', `ruleset-${mode}.txt`);
    const buf = fs.readFileSync(p);
    assert.equal(buf.length, bytes, `byte count for ${mode}`);
    assert.ok(buf.every((b) => b <= 0x7f), 'pure ASCII (no byte > 0x7f)');
    assert.equal(buf[buf.length - 1], 0x2e, "last byte is '.'");
    assert.notEqual(buf[buf.length - 1], 0x0a, 'no trailing newline');
    const text = buf.toString('utf8');
    for (const u of FORBIDDEN_UNICODE) assert.ok(!text.includes(u), `no forbidden unicode ${JSON.stringify(u)}`);
    assert.ok(!/caveman/i.test(text), 'no persona/self-reference leak');
    assert.ok(text.length < 6000, 'under 6000-char internal budget (10000 cap)');
    assert.ok(/OUTPUT STYLE/.test(text), 'has the contract header');
    assert.ok(/RIGOR CARVE-OUTS/.test(text), 'has rigor carve-outs');
    assert.ok(/PRECEDENCE/.test(text), 'has precedence line');
  });
}
