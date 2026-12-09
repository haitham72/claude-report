'use strict';

// Tests for src/antigravity-quota.js. All fixtures are synthetic; no live
// server is touched. The endpoint names and response shapes were learned from
// n2ns/antigravity-panel (Apache-2.0); the implementation is our own.
const test = require('node:test');
const assert = require('node:assert');
const {
  cliArg, redactCli, hubCandidates, parseHubFile, listenPorts, parseNetstat, normalizeStatus,
  normalizeSummary, poolGauges, appendHistory, trimHistory, dirSize, cacheSizes,
  findServer, findServers, pollQuota
} = require('../src/antigravity-quota');

test('cliArg reads = and space forms, quoted values, and missing args', () => {
  assert.strictEqual(cliArg('--csrf_token=abc123 --foo bar', 'csrf_token'), 'abc123');
  assert.strictEqual(cliArg('--csrf_token abc123 --foo bar', 'csrf_token'), 'abc123');
  assert.strictEqual(cliArg('--csrf_token="abc 123" --foo bar', 'csrf_token'), 'abc 123');
  assert.strictEqual(cliArg("--csrf_token='abc 123' --foo bar", 'csrf_token'), 'abc 123');
  assert.strictEqual(cliArg('"--csrf_token=abc123" --foo bar', 'csrf_token'), 'abc123');
  assert.strictEqual(cliArg('/path/to/language_server --extension_server_port 8080 --app_data_dir antigravity', 'app_data_dir'), 'antigravity');
  assert.strictEqual(cliArg('--csrf_token abc --other --csrf_token def', 'csrf_token'), 'abc');
  assert.strictEqual(cliArg('--other 1', 'csrf_token'), undefined);
  assert.strictEqual(cliArg('', 'csrf_token'), undefined);
});

test('redactCli hides the token everywhere it could be logged', () => {
  const raw = '/x/language_server --csrf_token=secret123 --extension_server_port 8080';
  const redacted = redactCli(raw);
  assert.ok(!redacted.includes('secret123'), redacted);
  assert.ok(redacted.includes('--csrf_token=[redacted]'), redacted);
  assert.ok(redacted.includes('8080'), redacted);
  const spaced = redactCli('/x/srv --csrf_token "tok en" --a b');
  assert.ok(!spaced.includes('tok en'), spaced);
});

test('hubCandidates prefers the matching port file, else the newest hub file', () => {
  const path = require('path');
  const root = path.join('g', 'antigravity');
  const daemon = path.join(root, 'daemon');
  const deps = {
    readdir: (d) => d === daemon ? ['hub_1111.json', 'hub_2222.json', 'notes.txt'] : [],
    statMtimeMs: (f) => f.endsWith('hub_2222.json') ? 200 : 100,
  };
  const both = [path.join(daemon, 'hub_2222.json'), path.join(daemon, 'hub_1111.json')];
  assert.deepStrictEqual(hubCandidates(root, 2222, deps), both);
  assert.deepStrictEqual(hubCandidates(root, 9999, deps), both);
  assert.deepStrictEqual(hubCandidates(root, 9999, { readdir: () => { throw new Error('no'); } }), []);
  assert.deepStrictEqual(hubCandidates(root, 0, deps), both);
});

test('parseHubFile reads csrfToken and rejects junk', () => {
  assert.strictEqual(parseHubFile(JSON.stringify({ csrfToken: ' tok ' })), 'tok');
  assert.strictEqual(parseHubFile(JSON.stringify({ noToken: 1 })), '');
  assert.strictEqual(parseHubFile('not json'), '');
  assert.strictEqual(parseHubFile(''), '');
});

test('listenPorts keeps only this pid’s LISTEN rows', () => {
  const out = [
    'agy 111 user 1u IPv4 x 0t0 TCP 127.0.0.1:5000 (LISTEN)',
    'agy 222 user 1u IPv4 x 0t0 TCP 127.0.0.1:6000 (LISTEN)',
    'agy 111 user 1u IPv4 x 0t0 TCP 127.0.0.1:5001->9.9.9.9:80 (ESTABLISHED)'
  ].join('\n');
  assert.deepStrictEqual(listenPorts(111, out), [5000]);
  assert.deepStrictEqual(listenPorts(999, out), []);
  assert.deepStrictEqual(listenPorts(111, ''), []);
});

test('normalizeStatus reads credits and skips disabled rows', () => {
  const data = {
    monthlyPromptCredits: 1000, availablePromptCredits: 250, availableCredits: 75,
    userStatus: { models: [
      { label: 'Gemini Flash', modelOrAlias: { model: 'gemini-flash' }, quotaInfo: { remainingFraction: 0.8, resetTime: '2026-12-09T10:00:00Z' } },
      { label: 'Gemini 4 Argon', modelOrAlias: { model: 'gemini-4-argon' }, disabled: true, quotaInfo: {} },
      { label: 'Mystery', modelOrAlias: { model: 'x-1' }, quotaInfo: {} }
    ] }
  };
  const s = normalizeStatus(data);
  assert.deepStrictEqual(s.credits, { promptAvailable: 250, promptMonthly: 1000, subscription: 75, flow: null });
  assert.strictEqual(s.planTier, null);
  const tiered = normalizeStatus({ userStatus: { userTier: { name: 'Google AI Pro' } } });
  assert.strictEqual(tiered.planTier, 'Google AI Pro');
  const planned = normalizeStatus({ userStatus: { planStatus: { planInfo: { planName: 'Pro' } } } });
  assert.strictEqual(planned.planTier, 'Pro');
  const f = normalizeStatus({ availablePromptCredits: 1, monthlyPromptCredits: 2, availableFlowCredits: 9 });
  assert.strictEqual(f.credits.flow, 9);
  assert.strictEqual(s.models.length, 2);
  assert.strictEqual(s.models[0].remainingPct, 80);
  assert.ok(!s.models.some((m) => m.modelId === 'gemini-4-argon'));
});

test('normalizeSummary maps buckets; omitted fraction means empty', () => {
  const data = { groups: [
    { id: 'gemini', buckets: [
      { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.5, resetTime: '2026-12-09T10:00:00Z' },
      { bucketId: 'gemini-weekly', window: 'weekly' }
    ] },
    { id: '3p', buckets: [
      { bucketId: '3p-5h', window: '5h', remainingAmount: 12 },
      { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.9, resetTime: '2026-12-16T10:00:00Z' }
    ] },
    { id: 'zzz', buckets: [{ bucketId: 'zzz-5h', window: '5h', remainingFraction: 0.3 }] }
  ] };
  const pools = normalizeSummary(data);
  assert.strictEqual(pools.length, 3);
  const gemini = pools[0];
  assert.strictEqual(gemini.label, 'Gemini');
  assert.strictEqual(gemini.fiveHour.remaining, 50);
  assert.strictEqual(gemini.weekly.remaining, 0);
  const nonGoogle = pools[1];
  assert.strictEqual(nonGoogle.label, 'Claude & GPT');
  assert.strictEqual(nonGoogle.fiveHour, null);
  assert.strictEqual(nonGoogle.weekly.remaining, 90);
  assert.strictEqual(pools[2].label, 'zzz');
});

test('poolGauges prefers the 5h bucket and falls back to weekly when disabled', () => {
  const pools = [
    { id: 'gemini', label: 'Gemini', fiveHour: { remaining: 40, resetTime: 't1' }, weekly: { remaining: 70, resetTime: 't2' } },
    { id: 'zzz', label: 'zzz', fiveHour: { remaining: 100, resetTime: 't1', disabled: true }, weekly: { remaining: 10, resetTime: 't3' } }
  ];
  const gauges = poolGauges(pools, []);
  assert.strictEqual(gauges[0].usedPct, 60);
  assert.strictEqual(gauges[0].fromWeekly, false);
  assert.strictEqual(gauges[1].usedPct, 90);
  assert.strictEqual(gauges[1].fromWeekly, true);
});

test('poolGauges falls back to the lowest model row without a summary', () => {
  const models = [
    { label: 'A', modelId: 'a', remainingPct: 80, resetTimeMs: 5 },
    { label: 'B', modelId: 'b', remainingPct: 30, resetTimeMs: 6 }
  ];
  const gauges = poolGauges([], models);
  assert.strictEqual(gauges.length, 1);
  assert.strictEqual(gauges[0].label, 'Models');
  assert.strictEqual(gauges[0].usedPct, 70);
  assert.deepStrictEqual(poolGauges([], []), []);
});

test('history points record their window', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const h = appendHistory({}, [{ id: 'g', usedPct: 40, fromWeekly: false }, { id: 'z', usedPct: 90, fromWeekly: true }], now);
  assert.deepStrictEqual(h.g, [{ t: now, used: 40, w: '5h' }]);
  assert.deepStrictEqual(h.z, [{ t: now, used: 90, w: 'weekly' }]);
});

test('24 hours of 90-second polls stay under 300 points with a day-old first point', () => {
  const t0 = Date.parse('2026-12-09T12:00:00Z');
  let h = {};
  for (let i = 0; i < 960; i++) h = appendHistory(h, [{ id: 'g', usedPct: 50, fromWeekly: false }], t0 + i * 90000);
  assert.ok(h.g.length <= 300, 'got ' + h.g.length);
  assert.ok(h.g.length >= 280, 'got ' + h.g.length);
  assert.ok(h.g[0].t <= t0 + 3600000);
});

test('a window change appends instead of replacing', () => {
  const t0 = Date.parse('2026-12-09T12:00:00Z');
  let h = appendHistory({}, [{ id: 'g', usedPct: 40, fromWeekly: false }], t0);
  h = appendHistory(h, [{ id: 'g', usedPct: 41, fromWeekly: false }], t0 + 60000);
  assert.strictEqual(h.g.length, 1);
  assert.strictEqual(h.g[0].used, 41);
  h = appendHistory(h, [{ id: 'g', usedPct: 80, fromWeekly: true }], t0 + 120000);
  assert.strictEqual(h.g.length, 2);
  assert.deepStrictEqual(h.g.map((p) => p.w), ['5h', 'weekly']);
});

test('history appends one reading per pool and trims to 8 days', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const old = { gemini: [{ t: now - 9 * 86400000, used: 10 }] };
  const next = appendHistory(old, [{ id: 'gemini', usedPct: 20 }, { id: 'new', usedPct: 5 }], now);
  assert.strictEqual(next.gemini.length, 1);
  assert.strictEqual(next.gemini[0].used, 20);
  assert.strictEqual(next.new.length, 1);
  assert.deepStrictEqual(trimHistory({ gemini: [{ t: now - 1000, used: 1 }, { t: now - 9 * 86400000, used: 2 }] }, now).gemini.length, 1);
});

test('dirSize totals files without following symlinks', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agq-'));
  fs.writeFileSync(path.join(root, 'a.txt'), '12345');
  fs.mkdirSync(path.join(root, 'sub'));
  fs.writeFileSync(path.join(root, 'sub', 'b.txt'), '1234567');
  assert.strictEqual(dirSize(root), 5 + 7);
  assert.strictEqual(dirSize(path.join(root, 'missing')), 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('findServer skips same-named servers without the marker', async () => {
  const ps = [
    '15463 1 /x/language_server_macos_arm --extension_server_port 52841 --codeium_dir .codeium/windsurf',
    '18561 1 /x/language_server --app_data_dir antigravity --csrf_token t --extension_server_port 52842'
  ].join('\n');
  // No hub lookup: the result must not depend on an Antigravity running on this machine.
  const s = await findServer({ exec: () => ps, platform: 'darwin', readHub: () => [] });
  assert.strictEqual(s && s.pid, 18561);
  assert.strictEqual(s && s.appDataDir, 'antigravity');
});

test('discovery tolerates exec results shaped as { stdout }', async () => {
  const ps = '18561 1 /x/language_server --app_data_dir antigravity --csrf_token t';
  const lsof = 'x 18561 u IPv4 x 0t0 TCP 127.0.0.1:60000 (LISTEN)';
  const exec = (cmd) => Promise.resolve({ stdout: cmd === 'lsof' ? lsof : ps, stderr: '' });
  const s = await findServer({ exec, platform: 'darwin' });
  assert.strictEqual(s && s.pid, 18561);
  assert.deepStrictEqual(s && s.ports, [60000]);
});

test('parseNetstat keeps only this pid’s LISTENING rows', () => {
  const out = [
    '  TCP    127.0.0.1:5000    0.0.0.0:0    LISTENING    111',
    '  TCP    127.0.0.1:5001    0.0.0.0:0    LISTENING    222',
    '  TCP    127.0.0.1:5002    9.9.9.9:80   ESTABLISHED  111'
  ].join('\n');
  assert.deepStrictEqual(parseNetstat(111, out), [5000]);
  assert.deepStrictEqual(parseNetstat(999, out), []);
  assert.deepStrictEqual(parseNetstat(111, ''), []);
});

test('cacheSizes memoizes per home dir for ten minutes', (t) => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agcache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'antigravity', 'brain'), { recursive: true });
  fs.writeFileSync(path.join(root, 'antigravity', 'brain', 'a.txt'), '12345');
  const first = cacheSizes(root, 1000000);
  assert.strictEqual(first.brain, 5);
  fs.writeFileSync(path.join(root, 'antigravity', 'brain', 'b.txt'), '1234567');
  assert.strictEqual(cacheSizes(root, 1000000 + 1000).brain, 5);
  assert.strictEqual(cacheSizes(root, 1000000 + 11 * 60000).brain, 12);
});

test('normalizeStatus reads quota rows from cascade model configs', () => {
  const data = { userStatus: { cascadeModelConfigData: { clientModelConfigs: [
    { label: 'Claude Sonnet 5.5', modelOrAlias: { model: 'claude-sonnet-4' }, quotaInfo: { remainingFraction: 0.5, resetTime: '2026-12-09T10:00:00Z' } },
    { label: 'Hidden', modelOrAlias: { model: 'x' }, disabled: true, quotaInfo: {} }
  ] } } };
  const s = normalizeStatus(data);
  assert.strictEqual(s.models.length, 1);
  assert.strictEqual(s.models[0].remainingPct, 50);
});

test('normalizeSummary accepts the response envelope and derives pool ids', () => {
  const data = { response: { groups: [{ buckets: [
    { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.7 },
    { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.4, resetTime: '2026-12-09T10:00:00Z' }
  ] }] } };
  const pools = normalizeSummary(data);
  assert.strictEqual(pools.length, 1);
  assert.strictEqual(pools[0].id, 'gemini');
  assert.strictEqual(pools[0].label, 'Gemini');
  assert.strictEqual(pools[0].fiveHour.remaining, 40);
});

test('a 500 with a JSON body is not a success', async () => {
  const find = () => [{ pid: 1, token: 'a', ports: [1] }];
  const request = async () => ({ status: 500, data: { userStatus: {} } });
  assert.deepStrictEqual(await pollQuota({ find, request }), { state: 'error' });
});

test('an authed server loses to a pool-less success', async () => {
  const find = () => [{ pid: 1, token: 'a', ports: [1] }, { pid: 2, token: 'b', ports: [2] }];
  const request = async ({ port }) => {
    if (port === 1) return { status: 401, data: null };
    return { status: 200, data: { userStatus: {} } };
  };
  const res = await pollQuota({ find, request });
  assert.strictEqual(res.state, 'ok');
  assert.deepStrictEqual(res.pools, []);
});

test('pollQuota prefers the server whose summary yields pools', async () => {
  const summary = { groups: [{ id: 'gemini', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.5 }] }] };
  const find = () => [{ pid: 1, token: 'a', ports: [1] }, { pid: 2, token: 'b', ports: [2] }];
  const request = async ({ port, path }) => {
    if (path.includes('RetrieveUserQuotaSummary')) return port === 2 ? { status: 200, data: summary } : { status: 404, data: null };
    return { status: 200, data: { userStatus: {} } };
  };
  const res = await pollQuota({ find, request });
  assert.strictEqual(res.state, 'ok');
  assert.strictEqual(res.pools[0].id, 'gemini');
});

test('normalised output never carries the token', () => {
  const s = normalizeStatus({ userStatus: { models: [] }, csrfToken: 'nope' });
  const pools = normalizeSummary({ groups: [], csrfToken: 'nope' });
  assert.ok(!JSON.stringify([s, pools]).includes('nope'));
});
