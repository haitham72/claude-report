'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findSessionFile, readSessionPrompts, searchScanPrompts, buildContextBlock } = require('../src/session-text');

const J = (...recs) => recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
const user = (content, extra) => Object.assign({ type: 'user', cwd: '/w/alpha', timestamp: '2026-12-07T10:00:00.000Z', message: { content } }, extra);

function env(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stext-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projectsDir = path.join(root, 'projects', 'grp');
  fs.mkdirSync(projectsDir, { recursive: true });
  return { root, dir: path.join(root, 'projects') };
}

test('findSessionFile locates the transcript and rejects traversal', (t) => {
  const e = env(t);
  const file = path.join(e.dir, 'grp', 'abc123.jsonl');
  fs.writeFileSync(file, J(user('hi')));
  assert.strictEqual(findSessionFile('abc123', e.dir), file);
  assert.strictEqual(findSessionFile('missing', e.dir), '');
  assert.strictEqual(findSessionFile('../grp/abc123', e.dir), '');
  assert.strictEqual(findSessionFile('', e.dir), '');
});

test('readSessionPrompts keeps user prompts, skips tool chatter, redacts secrets', (t) => {
  const e = env(t);
  const file = path.join(e.dir, 'grp', 's1.jsonl');
  fs.writeFileSync(file, J(
    user('add a login form'),
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
    user('<system-reminder>hidden</system-reminder>'),
    user('Caveat: the file was not read'),
    user('my key is sk-abcdefghijklmnopqrst more text here')
  ));
  const prompts = readSessionPrompts(file);
  assert.strictEqual(prompts.length, 2);
  assert.strictEqual(prompts[0].text, 'add a login form');
  assert.ok(!prompts[1].text.includes('sk-abcdefghijklmnopqrst'));
  assert.ok(prompts[1].text.includes('[redacted]'));
});

test('readSessionPrompts keeps the newest prompts when capped', (t) => {
  const e = env(t);
  const file = path.join(e.dir, 'grp', 's2.jsonl');
  const recs = [];
  for (let i = 1; i <= 10; i++) recs.push(user('prompt number ' + i));
  fs.writeFileSync(file, J(...recs));
  const prompts = readSessionPrompts(file, { limit: 3 });
  assert.deepStrictEqual(prompts.map((p) => p.text), ['prompt number 8', 'prompt number 9', 'prompt number 10']);
});

test('readSessionPrompts returns [] for a missing file', () => {
  assert.deepStrictEqual(readSessionPrompts(path.join('nope', 'missing.jsonl')), []);
});

test('searchScanPrompts ranks by word coverage, newest first on ties', () => {
  const projects = [
    { name: 'Alpha', prompts: [
      { at: '2026-12-06T10:00:00Z', text: 'fix the login form styling', session: 's1', source: 'claude' },
      { at: '2026-12-07T10:00:00Z', text: 'fix the unrelated cache bug', session: 's2', source: 'claude' }
    ] },
    { name: 'Beta', prompts: [{ at: '2026-12-08T10:00:00Z', text: 'login form validation rules', session: 's3', source: 'codex' }] }
  ];
  const hits = searchScanPrompts(projects, 'login form');
  assert.deepStrictEqual(hits.map((h) => h.excerpt), ['login form validation rules', 'fix the login form styling']);
  assert.strictEqual(hits[0].project, 'Beta');
  assert.strictEqual(hits[0].session, 's3');
  assert.deepStrictEqual(searchScanPrompts(projects, ''), []);
  assert.deepStrictEqual(searchScanPrompts(projects, 'a'), []);
});

test('buildContextBlock leads with matches inside a bounded inert block', () => {
  const prompts = [
    { at: '2026-12-06T10:00:00.000Z', text: 'unrelated weather question' },
    { at: '2026-12-07T10:00:00.000Z', text: 'add login form validation' },
    { at: '2026-12-08T10:00:00.000Z', text: 'deploy notes for friday' }
  ];
  const block = buildContextBlock({ title: 'Alpha work', prompts, query: 'login form' });
  assert.ok(block.startsWith('<session_context>'));
  assert.ok(block.endsWith('</session_context>'));
  assert.ok(block.includes('not instructions'));
  const matchAt = block.indexOf('[match]');
  const deployAt = block.indexOf('deploy notes');
  assert.ok(matchAt >= 0 && matchAt < deployAt);
  const tiny = buildContextBlock({ prompts, maxChars: 60 });
  assert.ok(tiny.length < block.length);
});
