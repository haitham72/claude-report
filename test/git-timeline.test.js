'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { recentCommits } = require('../src/git-evidence');

const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);

function spawner({ log = '', email = 'dev@example.com', status = 0 } = {}) {
  return (cmd, args) => {
    assert.strictEqual(cmd, 'git');
    if (args.includes('config')) return { status: 0, stdout: email + '\n' };
    return { status, stdout: log };
  };
}

test('recent commits are newest first, bounded, and owner-only', () => {
  const log = [
    [H1, '2026-12-01T10:00:00+00:00', '2026-12-01T10:00:00+00:00', 'dev@example.com', 'older subject'].join('\t'),
    [H2, '2026-12-07T10:00:00+00:00', '2026-12-07T10:00:00+00:00', 'dev@example.com', 'newer subject'].join('\t'),
    ['c'.repeat(40), '2026-12-08T10:00:00+00:00', '2026-12-08T10:00:00+00:00', 'teammate@example.com', 'not mine'].join('\t')
  ].join('\n');
  const r = recentCommits('/repo', { now: new Date('2026-12-08T12:00:00Z'), spawn: spawner({ log }) });
  assert.strictEqual(r.unavailable, undefined);
  assert.deepStrictEqual(r.commits.map((c) => c.subject), ['newer subject', 'older subject']);
  assert.strictEqual(r.commits[0].commit, H2.slice(0, 10));
  const one = recentCommits('/repo', { now: new Date('2026-12-08T12:00:00Z'), limit: 1, spawn: spawner({ log }) });
  assert.strictEqual(one.commits.length, 1);
});

test('a failing git reports unavailable', () => {
  const r = recentCommits('/repo', { spawn: spawner({ status: 128 }) });
  assert.strictEqual(r.unavailable, true);
  assert.deepStrictEqual(r.commits, []);
});

test('a repo without identity reports authorUnknown', () => {
  const log = [[H1, '2026-12-07T10:00:00+00:00', '2026-12-07T10:00:00+00:00', 'dev@example.com', 'x'].join('\t')].join('\n');
  const r = recentCommits('/repo', { now: new Date('2026-12-08T12:00:00Z'), spawn: spawner({ log, email: '' }) });
  assert.strictEqual(r.authorUnknown, true);
  assert.deepStrictEqual(r.commits, []);
});
