'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  USAGE_CAVEAT,
  createUsageTally,
  estimatePct,
  measureWindow,
  attribute,
  compareRun,
  formatUsageLine,
  formatUsageDetail
} = require('../src/usage-ledger');
const { modelWeight, effortMultiplier, weightedUnits } = require('../src/quota-calibration');
const { estimateSubscriptionImpact } = require('../src/quota-estimate');

test('createUsageTally merges by provider/model/effort, tracks failures/kinds/unreported, and matches weightedUnits', () => {
  const tally = createUsageTally();

  tally.add({
    provider: 'claude',
    model: 'claude-haiku-4-5-20251001',
    effort: 'medium',
    kind: 'project',
    usage: { input: 10000, output: 1000, cacheRead: 20000, cacheCreate: 4000 }
  });
  tally.add({
    provider: 'claude',
    model: 'claude-haiku-4-5-20251001',
    effort: 'medium',
    kind: 'expand',
    failed: true,
    usage: { input: 5000, output: 200, cacheRead: 0, cacheCreate: 0 }
  });
  // Different effort creates a separate row
  tally.add({
    provider: 'claude',
    model: 'claude-sonnet-4-5-20250929',
    effort: 'high',
    kind: 'overview',
    usage: { input: 4000, output: 800, cacheRead: 2000, cacheCreate: 0 }
  });
  // Empty effort uses multiplier 1 (not effortMultiplier('') = 1.2)
  tally.add({
    provider: 'codex',
    model: 'gpt-5-codex-mini',
    kind: 'project',
    usage: { input: 1000, output: 500, cacheRead: 0, cacheCreate: 0 }
  });
  // Unreported / missing / empty / failed without usage
  tally.add({ provider: 'claude', model: 'haiku', effort: 'low', kind: 'project', failed: true, usage: null });
  tally.add({ provider: 'claude', model: 'haiku', effort: 'low', kind: 'project', usage: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 } });
  tally.add({ provider: 'claude', model: 'haiku', effort: 'low', kind: 'project', usage: { input: -5, output: NaN } });

  const sum = tally.summary();
  assert.equal(sum.byModel.length, 4);

  const haikuRow = sum.byModel[0];
  assert.equal(haikuRow.provider, 'claude');
  assert.equal(haikuRow.model, 'claude-haiku-4-5-20251001');
  assert.equal(haikuRow.effort, 'medium');
  assert.equal(haikuRow.requests, 2);
  assert.equal(haikuRow.failed, 1);
  assert.deepEqual(haikuRow.kinds, { project: 1, expand: 1 });
  assert.equal(haikuRow.input, 15000);
  assert.equal(haikuRow.output, 1200);
  assert.equal(haikuRow.cacheRead, 20000);
  assert.equal(haikuRow.cacheCreate, 4000);

  const expectedHaikuUnits = Math.round(
    weightedUnits({
      input: 15000,
      output: 1200,
      cacheRead: 20000,
      cacheCreate: 4000,
      modelWeight: modelWeight('claude', 'claude-haiku-4-5-20251001'),
      effortMultiplier: effortMultiplier('medium')
    })
  );
  assert.equal(haikuRow.units, expectedHaikuUnits);

  const codexRow = sum.byModel[2];
  const expectedCodexUnits = Math.round(
    weightedUnits({
      input: 1000,
      output: 500,
      cacheRead: 0,
      cacheCreate: 0,
      modelWeight: modelWeight('codex', 'gpt-5-codex-mini'),
      effortMultiplier: 1
    })
  );
  assert.equal(codexRow.units, expectedCodexUnits);

  assert.equal(sum.totals.requests, 7);
  assert.equal(sum.totals.failed, 2);
  assert.equal(sum.totals.unreported, 3);
  assert.equal(sum.totals.input, 20000);
  assert.equal(sum.totals.output, 2500);
  assert.equal(sum.totals.cacheRead, 22000);
  assert.equal(sum.totals.cacheCreate, 4000);
  assert.equal(sum.totals.tokens, 48500);

  // Snapshot isolation: mutating or adding later does not alter earlier summary
  tally.add({ provider: 'claude', model: 'opus', effort: 'max', usage: { input: 100, output: 10 } });
  assert.equal(sum.totals.requests, 7);
  assert.equal(tally.summary().totals.requests, 8);
});

test('estimatePct mirrors pctBounds for count < 4, count >= 4, and missing calibration', () => {
  assert.equal(estimatePct(0, { p25: 1000, p75: 2000, count: 5 }), null);
  assert.equal(estimatePct(5000, null), null);
  assert.equal(estimatePct(5000, { p25: 0, p75: 2000, count: 5 }), null);

  const calFew = { p25: 1500, p75: 2500, count: 3 };
  assert.deepEqual(
    estimatePct(12000, calFew),
    estimateSubscriptionImpact({
      provider: 'claude',
      providerLabel: 'Claude',
      workload: { requests: 1, tokensIn: 1000, tokensOutLow: 0, tokensOutHigh: 0, peuLow: 12000, peuHigh: 12000 },
      calibration: { fiveHour: calFew }
    }).pct5h
  );

  const calMany = { p25: 1500, p75: 2500, count: 4 };
  assert.deepEqual(
    estimatePct(12000, calMany),
    estimateSubscriptionImpact({
      provider: 'claude',
      providerLabel: 'Claude',
      workload: { requests: 1, tokensIn: 1000, tokensOutLow: 0, tokensOutHigh: 0, peuLow: 12000, peuHigh: 12000 },
      calibration: { fiveHour: calMany }
    }).pct5h
  );
});

test('measureWindow handles missing, reset, stale, granularity, and normal movement', () => {
  const endedAt = 1_700_001_000_000;
  const resetA = '2026-11-30T15:00:00Z';
  const resetB = '2026-11-30T20:00:00Z';

  assert.deepEqual(measureWindow(null, { pct: 20 }), {
    before: null,
    after: 20,
    delta: null,
    reliable: false,
    reason: 'missing'
  });
  assert.deepEqual(measureWindow({ pct: 20 }, { pct: NaN }), {
    before: 20,
    after: null,
    delta: null,
    reliable: false,
    reason: 'missing'
  });

  // Reset by differing resetsAt
  assert.deepEqual(
    measureWindow(
      { pct: 30, resetsAt: resetA, seenAt: endedAt - 1000 },
      { pct: 35, resetsAt: resetB, seenAt: endedAt + 1000 },
      { endedAt }
    ),
    { before: 30, after: 35, delta: null, reliable: false, reason: 'reset' }
  );

  // Reset by pct decrease even when resetsAt missing
  assert.deepEqual(
    measureWindow(
      { pct: 40, seenAt: endedAt - 1000 },
      { pct: 5, seenAt: endedAt + 1000 },
      { endedAt }
    ),
    { before: 40, after: 5, delta: null, reliable: false, reason: 'reset' }
  );

  // Stale when after.seenAt < endedAt or missing
  assert.deepEqual(
    measureWindow(
      { pct: 30, resetsAt: resetA, seenAt: endedAt - 5000 },
      { pct: 32, resetsAt: resetA, seenAt: endedAt - 100 },
      { endedAt }
    ),
    { before: 30, after: 32, delta: null, reliable: false, reason: 'stale' }
  );
  assert.deepEqual(
    measureWindow(
      { pct: 30, resetsAt: resetA },
      { pct: 32, resetsAt: resetA },
      { endedAt }
    ),
    { before: 30, after: 32, delta: null, reliable: false, reason: 'stale' }
  );

  // Granularity when delta <= 1 (0 or 1), even when ISO vs epoch ms resets match
  assert.deepEqual(
    measureWindow(
      { pct: 31, resetsAt: resetA, seenAt: endedAt - 1000 },
      { pct: 32, resetsAt: Date.parse(resetA), seenAt: endedAt },
      { endedAt }
    ),
    { before: 31, after: 32, delta: 1, reliable: true, reason: 'granularity' }
  );
  assert.deepEqual(
    measureWindow(
      { pct: 0, resetsAt: resetA },
      { pct: 0, resetsAt: resetA }
    ),
    { before: 0, after: 0, delta: 0, reliable: true, reason: 'granularity' }
  );

  // Reliable movement > 1
  assert.deepEqual(
    measureWindow(
      { pct: 31, resetsAt: resetA, seenAt: endedAt - 1000 },
      { pct: 36, resetsAt: resetA, seenAt: endedAt + 500 },
      { endedAt }
    ),
    { before: 31, after: 36, delta: 5, reliable: true }
  );
});

test('attribute and compareRun split measured delta proportionally with otherUnits', () => {
  assert.equal(attribute(5, 1000, 0), 5);
  assert.equal(attribute(5, 1000, 1000), 2.5);
  assert.equal(attribute(5, 1000, 2000), 1.7);
  assert.equal(attribute(0, 1000, 500), 0);
  assert.equal(attribute(-2, 1000, 500), 0);
  assert.equal(attribute(5, 0, 500), 0);

  const tally = createUsageTally();
  tally.add({ provider: 'claude', model: 'sonnet', effort: 'high', usage: { input: 6000, output: 600 } });
  const summary = tally.summary(); // units = 6000 + 5*2*600 = 12000
  assert.equal(summary.totals.units, 12000);

  const endedAt = 1_700_001_000_000;
  const reset5 = '2026-11-30T15:00:00Z';
  const reset7 = '2026-12-07T00:00:00Z';

  const cmp = compareRun({
    summary,
    before: {
      fiveHour: { pct: 31, resetsAt: reset5, seenAt: endedAt - 10000 },
      sevenDay: { pct: 10, resetsAt: reset7, seenAt: endedAt - 10000 }
    },
    after: {
      fiveHour: { pct: 36, resetsAt: reset5, seenAt: endedAt + 1000 },
      sevenDay: { pct: 10, resetsAt: reset7, seenAt: endedAt - 5000 } // stale
    },
    calibration: {
      fiveHour: { p25: 1500, p75: 2500, count: 4 },
      sevenDay: null
    },
    otherUnits: 12000,
    startedAt: endedAt - 10000,
    endedAt
  });

  assert.equal(cmp.fiveHour.before, 31);
  assert.equal(cmp.fiveHour.after, 36);
  assert.equal(cmp.fiveHour.measured, 5);
  assert.equal(cmp.fiveHour.attributed, 2.5);
  assert.equal(cmp.fiveHour.reliable, true);
  assert.equal(cmp.fiveHour.otherUnits, 12000);
  assert.deepEqual(cmp.fiveHour.estimated, [3.84, 10]);

  assert.equal(cmp.sevenDay.measured, null);
  assert.equal(cmp.sevenDay.attributed, null);
  assert.equal(cmp.sevenDay.reliable, false);
  assert.equal(cmp.sevenDay.reason, 'stale');
  assert.equal(cmp.sevenDay.estimated, null);
});

test('formatUsageLine covers k/M tokens, ×counts, ask scope, missing calibration, edge reasons, local, cancelled, and unreported', () => {
  // Standard cloud run matching §5.1 format
  const runTally = createUsageTally();
  for (let i = 0; i < 6; i++) {
    runTally.add({ provider: 'claude', model: 'claude-haiku-4-5', effort: 'medium', usage: { input: 24000, output: 1000 } });
  }
  runTally.add({ provider: 'claude', model: 'claude-sonnet-4-5', effort: 'high', usage: { input: 30000, output: 2000 } });
  const runSummary = runTally.summary(); // 182k tokens
  assert.equal(runSummary.totals.tokens, 182000);

  const runCmp = {
    fiveHour: {
      before: 31,
      after: 36,
      estimated: [3, 6],
      measured: 5,
      attributed: 5,
      reliable: true,
      otherUnits: 0
    },
    sevenDay: { before: null, after: null, estimated: null, measured: null, attributed: null, reliable: false, reason: 'missing', otherUnits: 0 }
  };

  assert.equal(
    formatUsageLine(runSummary, runCmp),
    '182k tokens · Haiku ×6 · Sonnet ×1 · 5-hour 31% → 36% (+5%; tokens suggest 3–6%)'
  );

  // Other activity attribution
  assert.equal(
    formatUsageLine(runSummary, {
      fiveHour: { ...runCmp.fiveHour, attributed: 2.5, otherUnits: 5000 }
    }),
    '182k tokens · Haiku ×6 · Sonnet ×1 · 5-hour 31% → 36% (+5%; tokens suggest 3–6%; ~2.5% ours, other activity during run)'
  );

  // Granularity + cancelled
  assert.equal(
    formatUsageLine(runSummary, {
      fiveHour: { before: 31, after: 32, estimated: [3, 6], measured: 1, attributed: 1, reliable: true, reason: 'granularity', otherUnits: 0 }
    }, { cancelled: true }),
    '182k tokens · Haiku ×6 · Sonnet ×1 · 5-hour 31% → 32% (<1%; tokens suggest 3–6%) · cancelled'
  );

  // Reset
  assert.equal(
    formatUsageLine(runSummary, {
      fiveHour: { before: 80, after: 2, estimated: [3, 6], measured: null, attributed: null, reliable: false, reason: 'reset', otherUnits: 0 }
    }),
    '182k tokens · Haiku ×6 · Sonnet ×1 · 5-hour window reset during run (tokens suggest 3–6%)'
  );

  // Stale & missing calibration
  assert.equal(
    formatUsageLine(runSummary, {
      fiveHour: { before: 31, after: 31, estimated: null, measured: null, attributed: null, reliable: false, reason: 'stale', otherUnits: 0 }
    }),
    '182k tokens · Haiku ×6 · Sonnet ×1 · 5-hour reading stale (quota impact unavailable)'
  );

  // Missing status line
  assert.equal(
    formatUsageLine(runSummary, {
      fiveHour: { before: null, after: null, estimated: [3, 6], measured: null, attributed: null, reliable: false, reason: 'missing', otherUnits: 0 }
    }),
    '182k tokens · Haiku ×6 · Sonnet ×1 · 5-hour measured unavailable — connect the status line (tokens suggest 3–6%)'
  );

  // Ask scope matching §5.5 format
  const askTally = createUsageTally();
  askTally.add({ provider: 'claude', model: 'sonnet', effort: 'high', usage: { input: 13000, output: 1000 } });
  assert.equal(
    formatUsageLine(askTally.summary(), { fiveHour: { estimated: [0.3, 0.6] } }, { scope: 'ask' }),
    'This ask: 14k tokens · Sonnet · ≈0.3–0.6% of 5-hour'
  );
  assert.equal(
    formatUsageLine(askTally.summary(), { fiveHour: { estimated: null } }, { scope: 'ask' }),
    'This ask: 14k tokens · Sonnet · quota impact unavailable'
  );

  // M token formatting & local mode
  const bigTally = createUsageTally();
  bigTally.add({ provider: 'local', model: 'qwen2.5-14b', usage: { input: 1200000, output: 0 } });
  assert.equal(
    formatUsageLine(bigTally.summary(), null, { local: true }),
    '1.2M tokens · qwen2.5-14b ×1 · runs on this computer — no plan usage'
  );

  // Unreported tokens
  const unrepTally = createUsageTally();
  unrepTally.add({ provider: 'claude', model: 'sonnet', effort: 'high', usage: null });
  unrepTally.add({ provider: 'claude', model: 'sonnet', effort: 'high', usage: null });
  assert.equal(
    formatUsageLine(unrepTally.summary(), null),
    '2 requests · Sonnet ×2 · tokens not reported'
  );
});

test('formatUsageDetail includes per-model rows, unreported note, windows, heavy-cache note, and caveat', () => {
  const tally = createUsageTally();
  tally.add({
    provider: 'claude',
    model: 'claude-opus-4-5',
    effort: 'high',
    usage: { input: 10000, output: 2000, cacheRead: 200000, cacheCreate: 5000 }
  });
  tally.add({
    provider: 'claude',
    model: 'claude-opus-4-5',
    effort: 'high',
    failed: true,
    usage: null
  });
  const summary = tally.summary();
  const cmp = {
    fiveHour: {
      before: 12,
      after: 20,
      estimated: [4, 7],
      measured: 8,
      attributed: 5.5,
      reliable: true,
      otherUnits: 15000
    },
    sevenDay: {
      before: 20,
      after: 22,
      estimated: [1, 2],
      measured: 2,
      attributed: 1.4,
      reliable: true,
      otherUnits: 15000
    }
  };

  const lines = formatUsageDetail(summary, cmp);
  assert.ok(lines.some((l) => /Opus \(high\)/.test(l) && /2 requests \(1 failed\)/.test(l) && /cache read 200k/.test(l) && /cache write 5k/.test(l) && /units/.test(l)));
  assert.ok(lines.some((l) => /1 request did not report token usage/.test(l)));
  assert.ok(lines.some((l) => /^5-hour: 12% → 20%/.test(l) && /5\.5% ours/.test(l) && /15k other units/.test(l)));
  assert.ok(lines.some((l) => /^Weekly: 20% → 22%/.test(l)));
  assert.ok(lines.some((l) => /0\.1×/.test(l)), 'heavy cache reads note should appear');
  assert.equal(lines[lines.length - 1], USAGE_CAVEAT);

  // Local detail omits caveat and plan windows
  const localTally = createUsageTally();
  localTally.add({ provider: 'local', model: 'llama3', usage: { input: 800, output: 100 } });
  const localLines = formatUsageDetail(localTally.summary(), null, { local: true });
  assert.ok(!localLines.includes(USAGE_CAVEAT));
  assert.ok(localLines.some((l) => /no plan usage/i.test(l)));
  assert.ok(!localLines.some((l) => /0\.1×/.test(l)), 'no heavy cache note without heavy cache reads');
});
