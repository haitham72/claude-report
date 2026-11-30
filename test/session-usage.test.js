'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  SLOT_MS,
  FIVE_HOUR_MINUTES,
  estimateRange,
  readClaudeSessionUsage,
  readCodexSessionUsage,
  planWindows,
  buildPlanUsage,
  sessionUsageRows
} = require('../src/session-usage');
const {
  modelWeight,
  weightedUnits,
  risingSpans,
  readClaudeTurnEvents
} = require('../src/quota-calibration');
const { readPlanHistory } = require('../src/plan-history');

function makeTempDir(t, prefix = 'susage-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const jl = (...rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

function totalUnitsFromByModel(provider, byModel) {
  let sum = 0;
  for (const [model, m] of Object.entries(byModel)) {
    sum += weightedUnits({
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      cacheCreate: m.cacheCreate,
      modelWeight: modelWeight(provider, model),
      effortMultiplier: 1
    });
  }
  return sum;
}

test('quota-calibration exports risingSpans and readClaudeTurnEvents', () => {
  assert.equal(typeof risingSpans, 'function');
  assert.equal(typeof readClaudeTurnEvents, 'function');
});

test('estimateRange matches pctBounds formula and handles missing stats', () => {
  assert.equal(estimateRange(0, { p25: 100, p75: 200, count: 5 }), null);
  assert.equal(estimateRange(1000, null), null);
  assert.equal(estimateRange(1000, { p25: 0, p75: 200, count: 5 }), null);

  // count < 4 -> uncertainty 1.5
  const rSmall = estimateRange(1500, { p25: 100, p75: 200, count: 3 });
  assert.deepEqual(rSmall, [1500 / (200 * 1.5), (1500 * 1.5) / 100]);

  // count >= 4 -> uncertainty 1.25
  const rLarge = estimateRange(2500, { p25: 100, p75: 200, count: 4 });
  assert.deepEqual(rLarge, [2500 / (200 * 1.25), (2500 * 1.25) / 100]);
});

test('readClaudeSessionUsage deduplicates like scan.js, merges subagents, counts sidechain, tags report, and slots sum to units', (t) => {
  const root = makeTempDir(t, 'susage-claude-');
  const projectsDir = path.join(root, 'projects');
  const alphaDir = path.join(projectsDir, 'alpha-proj');
  const subDir = path.join(alphaDir, 'sess-alpha', 'subagents');
  const reportDir = path.join(projectsDir, 'report-proj');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(reportDir, { recursive: true });

  const alphaCwd = path.join(root, 'workspace', 'Alpha');
  const betaCwd = path.join(root, 'workspace', '2026-folder');
  const reportCwd = path.join(os.tmpdir(), 'claude-report-work', 'run-1');

  const t0 = Date.parse('2026-03-10T10:02:00.000Z');
  const t1 = Date.parse('2026-03-10T10:03:00.000Z');
  const t2 = Date.parse('2026-03-10T10:16:00.000Z'); // next 15-min slot
  const tSub = Date.parse('2026-03-10T10:20:00.000Z');
  const tSide = Date.parse('2026-03-10T10:22:00.000Z');
  const tOld = Date.parse('2026-03-01T10:00:00.000Z');

  fs.writeFileSync(path.join(alphaDir, 'sess-alpha.jsonl'), jl(
    { type: 'user', cwd: alphaCwd, timestamp: new Date(tOld).toISOString(), message: { content: 'earlier outside range' } },
    { type: 'assistant', cwd: alphaCwd, timestamp: new Date(tOld).toISOString(), requestId: 'r-old', message: { id: 'm-old', model: 'claude-sonnet-4', usage: { input_tokens: 9999, output_tokens: 999 } } },
    'not-json-line',
    // Streamed message m1:r1 across two slots (output grows 10 -> 50)
    { type: 'assistant', cwd: alphaCwd, timestamp: new Date(t0).toISOString(), requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-4-20250514', usage: { input_tokens: 1000, output_tokens: 10, cache_read_input_tokens: 500, cache_creation_input_tokens: 200 } } },
    { type: 'assistant', cwd: alphaCwd, timestamp: new Date(t1).toISOString(), requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-4-20250514', usage: { input_tokens: 1000, output_tokens: 30, cache_read_input_tokens: 500, cache_creation_input_tokens: 200 } } },
    { type: 'assistant', cwd: alphaCwd, timestamp: new Date(t2).toISOString(), requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-4-20250514', usage: { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 500, cache_creation_input_tokens: 200 } } },
    // Duplicate with lower output is ignored (no negative delta)
    { type: 'assistant', cwd: alphaCwd, timestamp: new Date(t2).toISOString(), requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-4-20250514', usage: { input_tokens: 1000, output_tokens: 20 } } },
    // Sidechain assistant turn inside same session
    { type: 'assistant', isSidechain: true, cwd: alphaCwd, timestamp: new Date(tSide).toISOString(), requestId: 'r-side', message: { id: 'm-side', model: 'claude-haiku-4-5', usage: { input_tokens: 400, output_tokens: 40 } } },
    // Missing id & requestId (id === ':') is not deduplicated
    { type: 'assistant', cwd: alphaCwd, timestamp: new Date(tSide).toISOString(), message: { model: 'claude-haiku-4-5', usage: { input_tokens: 100, output_tokens: 10 } } },
    { type: 'assistant', cwd: alphaCwd, timestamp: new Date(tSide).toISOString(), message: { model: 'claude-haiku-4-5', usage: { input_tokens: 100, output_tokens: 10 } } }
  ) + '{corrupt json\n');

  // Subagent transcript merges into sess-alpha
  fs.writeFileSync(path.join(subDir, 'agent-1.jsonl'), jl(
    { type: 'assistant', isSidechain: true, timestamp: new Date(tSub).toISOString(), requestId: 'r-sub', message: { id: 'm-sub', model: 'claude-haiku-4-5', usage: { input_tokens: 200, output_tokens: 20 } } }
  ));

  // Report-work session
  fs.writeFileSync(path.join(reportDir, 'sess-report.jsonl'), jl(
    { type: 'assistant', cwd: reportCwd, timestamp: new Date(t1).toISOString(), requestId: 'r-rep', message: { id: 'm-rep', model: 'claude-sonnet-4', usage: { input_tokens: 2000, output_tokens: 100 } } }
  ));

  // Another normal project (2026-folder)
  fs.writeFileSync(path.join(projectsDir, 'beta-proj', 'sess-beta.jsonl'), (() => {
    fs.mkdirSync(path.join(projectsDir, 'beta-proj'), { recursive: true });
    return jl(
      { type: 'assistant', cwd: betaCwd, timestamp: new Date(t2).toISOString(), requestId: 'r-b', message: { id: 'm-b', model: 'claude-opus-4', usage: { input_tokens: 500, output_tokens: 100 } } }
    );
  })());

  const from = new Date('2026-03-10T10:00:00.000Z');
  const to = new Date('2026-03-10T11:00:00.000Z');
  const sessions = readClaudeSessionUsage(projectsDir, { from, to });

  assert.equal(sessions.length, 3);
  assert.deepEqual(readClaudeSessionUsage(path.join(root, 'missing'), { from, to }), []);

  const alpha = sessions.find((s) => s.id === 'sess-alpha');
  assert.ok(alpha);
  assert.equal(alpha.source, 'claude');
  assert.equal(alpha.project, 'Alpha');
  assert.equal(alpha.firstAt, t0);
  assert.equal(alpha.lastAt, tSide);
  assert.deepEqual(alpha.byModel['claude-sonnet-4-20250514'], {
    input: 1000,
    output: 50,
    cacheRead: 500,
    cacheCreate: 200,
    turns: 1
  });
  assert.deepEqual(alpha.byModel['claude-haiku-4-5'], {
    input: 800, // 400 (side) + 100 + 100 (no-id) + 200 (subagent)
    output: 80, // 40 + 10 + 10 + 20
    cacheRead: 0,
    cacheCreate: 0,
    turns: 4
  });

  // Slots sum exactly to total weighted units across all models
  const expectedAlphaUnits = totalUnitsFromByModel('claude', alpha.byModel);
  const slotSum = alpha.slots.reduce((acc, [, u]) => acc + u, 0);
  assert.ok(Math.abs(slotSum - expectedAlphaUnits) < 1e-6);
  assert.equal(alpha.slots.length, 2);
  assert.equal(alpha.slots[0][0], Math.floor(t0 / SLOT_MS) * SLOT_MS);
  assert.equal(alpha.slots[1][0], Math.floor(t2 / SLOT_MS) * SLOT_MS);

  const rep = sessions.find((s) => s.id === 'sess-report');
  assert.equal(rep.source, 'report');

  const beta = sessions.find((s) => s.id === 'sess-beta');
  assert.equal(beta.source, 'claude');
  assert.equal(beta.project, '2026-folder');
});

test('readCodexSessionUsage parses cumulative token_count deltas and rate_limits', (t) => {
  const root = makeTempDir(t, 'susage-codex-');
  const dayDir = path.join(root, '2026', '03', '10');
  fs.mkdirSync(dayDir, { recursive: true });

  const cwd = path.join(root, 'Beta');
  const tPre = '2026-03-10T09:50:00.000Z';
  const t1 = '2026-03-10T10:05:00.000Z';
  const t2 = '2026-03-10T10:20:00.000Z';
  const r1 = Math.floor(Date.parse('2026-03-10T15:00:00.000Z') / 1000);
  const r2 = Math.floor(Date.parse('2026-03-10T20:00:00.000Z') / 1000);
  const w1 = Math.floor(Date.parse('2026-03-17T00:00:00.000Z') / 1000);

  fs.writeFileSync(path.join(dayDir, 'rollout-2026-03-10T10-00-00-codex1.jsonl'), jl(
    { type: 'session_meta', timestamp: tPre, payload: { id: 'cx-1', cwd } },
    { type: 'turn_context', timestamp: tPre, payload: { cwd, model: 'gpt-5.4' } },
    // Pre-from baseline cumulative totals: 1000 input (200 cached), 50 output
    {
      type: 'event_msg',
      timestamp: tPre,
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 200, cache_write_input_tokens: 0, output_tokens: 50 } }
      }
    },
    // In-range event 1: cumulative 3000 input (700 cached, 100 write), 250 output -> delta input=1400, cacheRead=500, cacheCreate=100, output=200
    {
      type: 'event_msg',
      timestamp: t1,
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 3000, cached_input_tokens: 700, cache_write_input_tokens: 100, output_tokens: 250 } },
        rate_limits: {
          limit_id: 'codex',
          primary: { used_percent: 12, window_minutes: 300, resets_at: r1 },
          secondary: { used_percent: 4, window_minutes: 10080, resets_at: w1 }
        }
      }
    },
    // Duplicate snapshot with identical cumulative totals: 0 token delta, ignored limit_id !== 'codex'
    {
      type: 'event_msg',
      timestamp: t1,
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 3000, cached_input_tokens: 700, cache_write_input_tokens: 100, output_tokens: 250 } },
        rate_limits: {
          limit_id: 'other-bucket',
          primary: { used_percent: 99, window_minutes: 300, resets_at: r1 }
        }
      }
    },
    // Model switch + rate limit reset in event 2
    { type: 'turn_context', timestamp: t2, payload: { model: 'gpt-5.4-mini' } },
    {
      type: 'event_msg',
      timestamp: t2,
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 4000, cached_input_tokens: 900, cache_write_input_tokens: 100, output_tokens: 350 } },
        rate_limits: {
          limit_id: null,
          primary: { used_percent: 3, window_minutes: 300, resets_at: r2 },
          secondary: { used_percent: 6, window_minutes: 10080, resets_at: w1 }
        }
      }
    }
  ));

  // Unrelated file name should be ignored
  fs.writeFileSync(path.join(dayDir, 'other.jsonl'), jl({ type: 'session_meta', payload: { id: 'ignored' } }));

  const from = Date.parse('2026-03-10T10:00:00.000Z');
  const to = Date.parse('2026-03-10T11:00:00.000Z');
  const sessions = readCodexSessionUsage(root, { from, to });

  assert.equal(sessions.length, 1);
  assert.deepEqual(readCodexSessionUsage(path.join(root, 'missing'), { from, to }), []);

  const s = sessions[0];
  assert.equal(s.id, 'cx-1');
  assert.equal(s.source, 'codex');
  assert.equal(s.project, 'Beta');
  assert.deepEqual(s.byModel['gpt-5.4'], { input: 1400, output: 200, cacheRead: 500, cacheCreate: 100, turns: 1 });
  assert.deepEqual(s.byModel['gpt-5.4-mini'], { input: 800, output: 100, cacheRead: 200, cacheCreate: 0, turns: 1 });
  assert.equal(s.readings.fiveHour.length, 2);
  assert.deepEqual(s.readings.fiveHour, [
    { t: Date.parse(t1), pct: 12, resetsAt: r1 },
    { t: Date.parse(t2), pct: 3, resetsAt: r2 }
  ]);
  assert.deepEqual(s.readings.sevenDay, [
    { t: Date.parse(t1), pct: 4, resetsAt: w1 },
    { t: Date.parse(t2), pct: 6, resetsAt: w1 }
  ]);

  const expectedUnits = totalUnitsFromByModel('codex', s.byModel);
  const slotSum = s.slots.reduce((acc, [, u]) => acc + u, 0);
  assert.ok(Math.abs(slotSum - expectedUnits) < 1e-6);

  // Reset inside codex session splits fiveHour into 2 windows, sevenDay stays 1 window
  const windows = planWindows({ sessions, provider: 'codex' });
  const fiveWindows = windows.filter((w) => w.window === 'fiveHour');
  const sevenWindows = windows.filter((w) => w.window === 'sevenDay');
  assert.equal(fiveWindows.length, 2);
  assert.equal(sevenWindows.length, 1);
  assert.equal(sevenWindows[0].deltaPct, 2);
});

test('planWindows splits concurrent Claude sessions by units, isolates report runs, computes unexplained, and splits resets', (t) => {
  const home = makeTempDir(t, 'susage-plan-');
  const tStart = Date.parse('2026-03-10T10:00:00.000Z');
  const tMid = Date.parse('2026-03-10T10:30:00.000Z');
  const tEnd = Date.parse('2026-03-10T11:00:00.000Z');
  const tWin2Start = Date.parse('2026-03-10T12:00:00.000Z');
  const tWin2End = Date.parse('2026-03-10T12:30:00.000Z');

  const r1 = Math.floor(Date.parse('2026-03-10T15:00:00.000Z') / 1000);
  const r2 = Math.floor(Date.parse('2026-03-10T17:00:00.000Z') / 1000);
  const wr = Math.floor(Date.parse('2026-03-17T00:00:00.000Z') / 1000);

  fs.writeFileSync(path.join(home, 'usage-history.json'), JSON.stringify([
    { t: tStart, s: 10, sr: r1, w: 20, wr },
    { t: tMid, s: 20, sr: r1, w: 22, wr },
    { t: tEnd, s: 50, sr: r1, w: 25, wr },
    // Reset splits into a second 5h window
    { t: tWin2Start, s: 0, sr: r2, w: 25, wr },
    { t: tWin2End, s: 10, sr: r2, w: 27, wr }
  ]));

  const history = readPlanHistory({ dir: home, now: tWin2End + 1000 });
  assert.equal(history.length, 5);

  const sessions = [
    {
      id: 's-alpha',
      source: 'claude',
      project: 'Alpha',
      slots: [[Math.floor(tStart / SLOT_MS) * SLOT_MS, 6000]],
      byModel: { 'claude-sonnet-4': { input: 6000, output: 0, cacheRead: 0, cacheCreate: 0, turns: 1 } }
    },
    {
      id: 's-beta',
      source: 'claude',
      project: 'Beta',
      slots: [[Math.floor(tMid / SLOT_MS) * SLOT_MS, 2000]],
      byModel: { 'claude-sonnet-4': { input: 2000, output: 0, cacheRead: 0, cacheCreate: 0, turns: 1 } }
    },
    {
      id: 's-report',
      source: 'report',
      project: 'claude-report-work',
      slots: [[Math.floor(tMid / SLOT_MS) * SLOT_MS, 2000]],
      byModel: { 'claude-sonnet-4': { input: 2000, output: 0, cacheRead: 0, cacheCreate: 0, turns: 1 } }
    },
    {
      id: 's-win2',
      source: 'claude',
      project: 'Alpha',
      slots: [[Math.floor(tWin2Start / SLOT_MS) * SLOT_MS, 5000]],
      byModel: { 'claude-sonnet-4': { input: 5000, output: 0, cacheRead: 0, cacheCreate: 0, turns: 1 } }
    }
  ];

  // Calibration: p25=500, p75=1000, count=5 -> u=1.25.
  // For Window 1 (totalLocalUnits = 10000): estimatedLocal = [10000/(1000*1.25), 10000*1.25/500] = [8, 25].
  // Measured deltaPct = 50 - 10 = 40 > 25 => unexplained = 40 - 25 = 15, attributableDelta = 25.
  // Share by units: s-alpha 60% -> 15.0, s-beta 20% -> 5.0, reportRuns 20% -> 5.0 (not in sessions[]).
  const calibration = { fiveHour: { p25: 500, p75: 1000, median: 750, count: 5 } };
  const windows = planWindows({ history, sessions, calibration, provider: 'claude' });

  const fiveWin2 = windows.find((w) => w.window === 'fiveHour' && w.resetsAt === r2);
  const fiveWin1 = windows.find((w) => w.window === 'fiveHour' && w.resetsAt === r1);
  assert.ok(fiveWin1 && fiveWin2);
  assert.ok(windows[0].to >= windows[windows.length - 1].to); // sorted by `to` desc

  assert.equal(fiveWin1.deltaPct, 40);
  assert.deepEqual(fiveWin1.estimatedLocal, [8, 25]);
  assert.equal(fiveWin1.unexplained, 15);
  assert.equal(fiveWin1.reportRuns.units, 2000);
  assert.deepEqual(fiveWin1.reportRuns.estimated, [1.6, 5]);

  assert.equal(fiveWin1.sessions.length, 2);
  const eAlpha = fiveWin1.sessions.find((s) => s.id === 's-alpha');
  const eBeta = fiveWin1.sessions.find((s) => s.id === 's-beta');
  assert.equal(eAlpha.attributed, 15);
  assert.equal(eBeta.attributed, 5);
  assert.equal(fiveWin1.sessions.find((s) => s.id === 's-report'), undefined);

  // Window 2: 5000 units -> estimated [4, 12.5], delta 10 <= 12.5 -> unexplained null
  assert.equal(fiveWin2.deltaPct, 10);
  assert.equal(fiveWin2.unexplained, null);
  assert.equal(fiveWin2.sessions[0].id, 's-win2');
  assert.equal(fiveWin2.sessions[0].attributed, 10);
});

test('planWindows sets unexplained to deltaPct when no local activity exists', () => {
  const t1 = Date.parse('2026-03-10T10:00:00.000Z');
  const t2 = Date.parse('2026-03-10T11:00:00.000Z');
  const sr = Math.floor(Date.parse('2026-03-10T15:00:00.000Z') / 1000);
  const history = [
    { t: t1, s: 10, sr },
    { t: t2, s: 25, sr }
  ];
  const [win] = planWindows({ history, sessions: [], calibration: {}, provider: 'claude' });
  assert.equal(win.deltaPct, 15);
  assert.equal(win.estimatedLocal, null);
  assert.equal(win.unexplained, 15);
  assert.deepEqual(win.sessions, []);
});

test('sessionUsageRows classifies measured, estimated, and tokens-only sessions and omits report runs', () => {
  const tRecent = Date.parse('2026-03-10T10:30:00.000Z');
  const tOld = Date.parse('2026-02-20T10:00:00.000Z'); // older than 8-day plan history

  const sessions = [
    {
      id: 's-measured',
      source: 'claude',
      project: 'Alpha',
      slots: [[Math.floor(tRecent / SLOT_MS) * SLOT_MS, 5000]],
      byModel: { 'claude-sonnet-4': { input: 4000, output: 200, cacheRead: 0, cacheCreate: 0, turns: 2 } }
    },
    {
      id: 's-old',
      source: 'claude',
      project: 'Beta',
      slots: [[Math.floor(tOld / SLOT_MS) * SLOT_MS, 3000]],
      byModel: { 'claude-haiku-4-5': { input: 10000, output: 0, cacheRead: 0, cacheCreate: 0, turns: 1 } }
    },
    {
      id: 's-rep',
      source: 'report',
      project: 'claude-report-work',
      slots: [[Math.floor(tRecent / SLOT_MS) * SLOT_MS, 1000]],
      byModel: { 'claude-sonnet-4': { input: 1000, output: 0, cacheRead: 0, cacheCreate: 0, turns: 1 } }
    }
  ];

  const sr = Math.floor(Date.parse('2026-03-10T15:00:00.000Z') / 1000);
  const history = [
    { t: tRecent - 600000, s: 10, sr },
    { t: tRecent + 600000, s: 22, sr }
  ];

  // Without calibration: recent session inside window is 'measured', old session outside history is 'tokens-only'
  const windows = planWindows({ history, sessions, calibration: {}, provider: 'claude' });
  const rowsNoCal = sessionUsageRows(sessions, windows, {});

  assert.equal(rowsNoCal['s-rep'], undefined);
  assert.equal(rowsNoCal['s-measured'].confidence, 'measured');
  assert.equal(rowsNoCal['s-measured'].tokens, 4200);
  // 5000 / (5000 + 1000) * 12 = 10.0 (report session s-rep took 2.0)
  assert.equal(rowsNoCal['s-measured'].fiveHour.attributed, 10);
  assert.equal(rowsNoCal['s-measured'].fiveHour.estimated, null);
  assert.equal(rowsNoCal['s-measured'].sevenDay.attributed, null);

  assert.equal(rowsNoCal['s-old'].confidence, 'tokens-only');
  assert.equal(rowsNoCal['s-old'].tokens, 10000);
  assert.equal(rowsNoCal['s-old'].fiveHour.attributed, null);
  assert.equal(rowsNoCal['s-old'].fiveHour.estimated, null);

  // With calibration: old session outside history becomes 'estimated'
  const cal = { fiveHour: { p25: 500, p75: 1000, count: 4 } };
  const rowsWithCal = sessionUsageRows(sessions, windows, cal);
  assert.equal(rowsWithCal['s-old'].confidence, 'estimated');
  assert.ok(Array.isArray(rowsWithCal['s-old'].fiveHour.estimated));
  assert.equal(rowsWithCal['s-old'].fiveHour.attributed, null);
});

test('buildPlanUsage merges same resetsAt across dips, identifies current vs earlier, and keeps providers separate', () => {
  const hour = 3600 * 1000;
  const fiveH = FIVE_HOUR_MINUTES * 60 * 1000;
  const now = Date.parse('2026-03-11T12:00:00.000Z');
  const rPast = Math.floor((now - 2 * hour) / 1000);
  const rCur = Math.floor((now + 3 * hour) / 1000);
  const rCodexCur = Math.floor((now + 4 * hour) / 1000);
  const wClaude = Math.floor((now + 4 * 24 * hour) / 1000);
  const wCodex = Math.floor((now + 5 * 24 * hour) / 1000);

  // Two rising spans sharing rPast (10 -> 25 -> 20 -> 40) must merge into one window
  const history = [
    { t: rPast * 1000 - 4 * hour, s: 10, sr: rPast, w: 20, wr: wClaude },
    { t: rPast * 1000 - 3 * hour, s: 25, sr: rPast, w: 22, wr: wClaude },
    { t: rPast * 1000 - 2 * hour, s: 20, sr: rPast, w: 22, wr: wClaude },
    { t: rPast * 1000 - 1 * hour, s: 40, sr: rPast, w: 28, wr: wClaude },
    // Current Claude window (resetsAt in the future)
    { t: now - 30 * 60 * 1000, s: 5, sr: rCur, w: 28, wr: wClaude },
    { t: now - 5 * 60 * 1000, s: 15, sr: rCur, w: 30, wr: wClaude }
  ];

  const claudeSessions = [
    {
      id: 'c1',
      source: 'claude',
      project: 'Alpha',
      slots: [[Math.floor((rPast * 1000 - 3 * hour) / SLOT_MS) * SLOT_MS, 6000]]
    },
    {
      id: 'c2',
      source: 'claude',
      project: 'Alpha',
      slots: [[Math.floor((now - 15 * 60 * 1000) / SLOT_MS) * SLOT_MS, 3000]]
    }
  ];

  const codexSessions = [
    {
      id: 'cx1',
      source: 'codex',
      project: 'Beta',
      slots: [[Math.floor((now - 20 * 60 * 1000) / SLOT_MS) * SLOT_MS, 2000]],
      readings: {
        fiveHour: [
          { t: now - 25 * 60 * 1000, pct: 12, resetsAt: rCodexCur },
          { t: now - 10 * 60 * 1000, pct: 10, resetsAt: rCodexCur },
          { t: now - 5 * 60 * 1000, pct: 22, resetsAt: rCodexCur }
        ],
        sevenDay: [
          { t: now - 25 * 60 * 1000, pct: 4, resetsAt: wCodex },
          { t: now - 5 * 60 * 1000, pct: 7, resetsAt: wCodex }
        ]
      }
    }
  ];

  const res = buildPlanUsage({ history, claudeSessions, codexSessions, calibrations: {}, now });
  assert.equal(res.providers.length, 2);

  const claude = res.providers.find((p) => p.provider === 'claude');
  const codex = res.providers.find((p) => p.provider === 'codex');
  assert.equal(claude.label, 'Claude');
  assert.equal(codex.label, 'Codex');

  // Merged past window
  assert.equal(claude.earlier.length, 1);
  assert.equal(claude.earlier[0].resetsAt, rPast);
  assert.equal(claude.earlier[0].start, rPast * 1000 - fiveH);
  assert.equal(claude.earlier[0].startPct, 10);
  assert.equal(claude.earlier[0].endPct, 40);
  assert.equal(claude.earlier[0].deltaPct, 30);
  assert.deepEqual(claude.earlier[0].projects, [{ name: 'Alpha', chats: 1, attributed: 30, estimated: null }]);

  // Current window identified via resetsAt * 1000 > now
  assert.ok(claude.current);
  assert.equal(claude.current.resetsAt, rCur);
  assert.equal(claude.current.deltaPct, 10);
  assert.equal(claude.current.projects[0].name, 'Alpha');
  assert.equal(claude.current.projects[0].chats, 1);

  // Weekly summary
  assert.deepEqual(claude.week, { startPct: 20, endPct: 30, deltaPct: 10, resetsAt: wClaude });

  // Codex stays separate with its own dip-merged current window and week
  assert.equal(codex.earlier.length, 0);
  assert.equal(codex.current.resetsAt, rCodexCur);
  assert.equal(codex.current.startPct, 12);
  assert.equal(codex.current.endPct, 22);
  assert.equal(codex.current.deltaPct, 10);
  assert.deepEqual(codex.current.projects, [{ name: 'Beta', chats: 1, attributed: 10, estimated: null }]);
  assert.deepEqual(codex.week, { startPct: 4, endPct: 7, deltaPct: 3, resetsAt: wCodex });
});

test('buildPlanUsage aggregates projects by chats, rolls >3 projects into Other, isolates reportRuns/notSeen, and drops empty flat earlier windows', () => {
  const hour = 3600 * 1000;
  const now = Date.parse('2026-03-11T20:00:00.000Z');
  const srCur = Math.floor((now + 2 * hour) / 1000);
  const srFlat = Math.floor((now - 1 * hour) / 1000);
  const srLocalFlat = Math.floor((now - 7 * hour) / 1000);

  // 7 earlier windows + 1 current window to test filtering, sorting, and max 5 cap
  const pastResets = [2, 3, 4, 5, 6, 8].map((h) => Math.floor((now - h * 6 * hour) / 1000));
  const history = [
    // Empty & flat (<1% delta, 0 local units) earlier window -> MUST be dropped
    { t: srFlat * 1000 - 2 * hour, s: 10, sr: srFlat },
    { t: srFlat * 1000 - 1 * hour, s: 10.5, sr: srFlat },
    // Flat (<1% delta) BUT has local usage -> MUST be kept
    { t: srLocalFlat * 1000 - 2 * hour, s: 5, sr: srLocalFlat },
    // 6 past windows with delta >= 1% (plus srLocalFlat = 7 kept, capped at 5 newest)
    ...pastResets.flatMap((sr) => [
      { t: sr * 1000 - 2 * hour, s: 0, sr },
      { t: sr * 1000 - 1 * hour, s: 3, sr }
    ]),
    // Current window with 5 projects + 1 report session + calibration overflow (notSeen)
    { t: now - 2 * hour, s: 10, sr: srCur },
    { t: now - 10 * 60 * 1000, s: 40, sr: srCur } // delta = 30
  ];

  const slotCur = Math.floor((now - 60 * 60 * 1000) / SLOT_MS) * SLOT_MS;
  const slotLocalFlat = Math.floor((srLocalFlat * 1000 - 90 * 60 * 1000) / SLOT_MS) * SLOT_MS;

  const claudeSessions = [
    // Alpha: 2 chats totaling 4000 units
    { id: 'a1', source: 'claude', project: 'Alpha', slots: [[slotCur, 2500]] },
    { id: 'a2', source: 'claude', project: 'Alpha', slots: [[slotCur, 1500]] },
    // Beta: 1 chat, 2000 units
    { id: 'b1', source: 'claude', project: 'Beta', slots: [[slotCur, 2000]] },
    // Gamma: 1 chat, 1500 units
    { id: 'g1', source: 'claude', project: 'Gamma', slots: [[slotCur, 1500]] },
    // Delta + Epsilon -> rolled into Other (2 chats, 1500 units)
    { id: 'd1', source: 'claude', project: 'Delta', slots: [[slotCur, 1000]] },
    { id: 'e1', source: 'claude', project: 'Epsilon', slots: [[slotCur, 500]] },
    // Report run: 1000 units (totalLocalUnits = 10000)
    { id: 'rep', source: 'report', project: 'claude-report-work', slots: [[slotCur, 1000]] },
    // Local session inside srLocalFlat window
    { id: 'lf1', source: 'claude', project: '2026-folder', slots: [[slotLocalFlat, 500]] }
  ];

  // p25=500, p75=1000, count=5 -> u=1.25 -> totalLocalUnits 10000 => estimatedLocal [8, 25]
  // deltaPct = 30 > 25 => notSeen = 5, attributableDelta = 25
  const calibrations = { claude: { fiveHour: { p25: 500, p75: 1000, count: 5 } } };
  const res = buildPlanUsage({ history, claudeSessions, codexSessions: [], calibrations, now });

  assert.equal(res.providers.length, 1);
  const claude = res.providers[0];

  // Current window checks
  const cur = claude.current;
  assert.equal(cur.deltaPct, 30);
  assert.equal(cur.notSeen, 5);
  assert.equal(cur.reportRuns, 2.5); // 25 * 1000 / 10000
  assert.equal(cur.projects.length, 4); // top 3 + Other
  assert.deepEqual(cur.projects.map((p) => ({ name: p.name, chats: p.chats, attributed: p.attributed })), [
    { name: 'Alpha', chats: 2, attributed: 10 },
    { name: 'Beta', chats: 1, attributed: 5 },
    { name: 'Gamma', chats: 1, attributed: 3.8 }, // 25 * 1500 / 10000 = 3.75 -> 3.8
    { name: 'Other', chats: 2, attributed: 3.8 } // 2.5 + 1.3 (1.25->1.3) = 3.8
  ]);
  assert.ok(Array.isArray(cur.projects[3].estimated));

  // Earlier windows: srFlat dropped, srLocalFlat kept, capped at 5 newest first
  assert.equal(claude.earlier.length, 5);
  assert.equal(claude.earlier.some((w) => w.resetsAt === srFlat), false);
  assert.equal(claude.earlier[0].resetsAt, srLocalFlat);
  assert.ok(claude.earlier.every((w, i, arr) => i === 0 || arr[i - 1].resetsAt >= w.resetsAt));
});
