'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadMemory, saveMemory, clearMemory, isMemoryEnabled, setMemoryEnabled } = require('../src/memory');

const advice = {
  strength: { text: 'Gives clear reproduction steps', evidence: 'Seen in the Alpha report' },
  watch: { text: 'Skips verification follow-ups', evidence: 'Seen twice in Beta' },
  habit: { text: 'Ask for a test plan each time' }
};

function env(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('memory is off by default and toggles through prefs', (t) => {
  const dir = env(t);
  assert.strictEqual(isMemoryEnabled(dir), false);
  setMemoryEnabled(dir, true);
  assert.strictEqual(isMemoryEnabled(dir), true);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'prefs.json'), 'utf8'))['memory.enabled'], true);
  setMemoryEnabled(dir, false);
  assert.strictEqual(isMemoryEnabled(dir), false);
});

test('save and load round-trip the three coaching cards', (t) => {
  const dir = env(t);
  const saved = saveMemory(dir, advice, { month: '2026-12', now: new Date('2026-12-08T10:00:00Z') });
  assert.strictEqual(saved.month, '2026-12');
  assert.strictEqual(saved.updatedAt, '2026-12-08T10:00:00.000Z');
  assert.deepStrictEqual(loadMemory(dir), saved);
});

test('incomplete advice is rejected and leaves no file', (t) => {
  const dir = env(t);
  assert.strictEqual(saveMemory(dir, { strength: advice.strength }, { month: '2026-12' }), null);
  assert.strictEqual(loadMemory(dir), null);
  assert.ok(!fs.existsSync(path.join(dir, 'prompting-memory.json')));
});

test('long texts are clipped to thirty words', (t) => {
  const dir = env(t);
  const long = Array.from({ length: 50 }, (_, i) => 'word' + i).join(' ');
  const saved = saveMemory(dir, { strength: { text: long }, watch: advice.watch, habit: advice.habit }, {});
  assert.ok(saved.strength.text.split(' ').length <= 31);
  assert.ok(saved.strength.text.endsWith('…'));
});

test('clear removes the stored memory', (t) => {
  const dir = env(t);
  saveMemory(dir, advice, {});
  clearMemory(dir);
  assert.strictEqual(loadMemory(dir), null);
  clearMemory(dir); // already gone: no throw
});

test('a corrupt file loads as no memory', (t) => {
  const dir = env(t);
  fs.writeFileSync(path.join(dir, 'prompting-memory.json'), '{oops');
  assert.strictEqual(loadMemory(dir), null);
});
