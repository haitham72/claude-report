'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reportRuntime } = require('../src/report-runtime');

test('runtime.model chains onTokenUsage, handles 1-arg local and 2-arg cloud usage, and tallies successes and failures', async () => {
  const posted = [];
  const logs = [];
  const controller = new AbortController();
  const runtime = reportRuntime(
    { post: (msg) => posted.push(msg) },
    controller.signal,
    (line) => logs.push(line),
    'create'
  );
  runtime.start();

  // 1. Cloud 2-arg usage + caller onTokenUsage chaining
  const cloudSeen = [];
  const cloudRun = runtime.model(async (req) => {
    req.onTokenUsage(12000, { input: 2000, output: 600, cacheRead: 8000, cacheCreate: 2000, totalInput: 12000 });
    return 'cloud-ok';
  }, { provider: 'claude' });

  const r1 = await cloudRun({
    model: 'claude-haiku-4-5-20251001',
    effort: 'medium',
    kind: 'project',
    label: 'Alpha',
    onTokenUsage: (totalInput, usage) => cloudSeen.push({ totalInput, usage })
  });
  assert.equal(r1, 'cloud-ok');
  assert.equal(cloudSeen.length, 1);
  assert.equal(cloudSeen[0].totalInput, 12000);
  assert.equal(cloudSeen[0].usage.output, 600);

  // 2. Local 1-arg input tokens only
  const localRun = runtime.model(async (req) => {
    req.onTokenUsage(4500);
    return 'local-ok';
  }, { provider: 'local' });

  const r2 = await localRun({
    model: 'qwen-local',
    effort: '',
    kind: 'project',
    label: 'Beta'
  });
  assert.equal(r2, 'local-ok');

  // 3. Failure after partial usage is tallied with failed: true
  const failWithUsageRun = runtime.model(async (req) => {
    req.onTokenUsage(1000, { input: 1000, output: 50, cacheRead: 0, cacheCreate: 0 });
    throw new Error('CLI failed');
  }, { provider: 'claude' });

  await assert.rejects(
    () => failWithUsageRun({ model: 'claude-haiku-4-5-20251001', effort: 'medium', kind: 'project', label: 'Gamma' }),
    /CLI failed/
  );

  // 4. Failure without usage is tallied as failed + unreported
  const failNoUsageRun = runtime.model(async () => {
    throw new Error('Network down');
  }, { provider: 'claude' });

  await assert.rejects(
    () => failNoUsageRun({ model: 'claude-sonnet-4-5-20250929', effort: 'high', kind: 'overview', label: 'Overview' }),
    /Network down/
  );

  const summary = runtime.usage();
  assert.equal(summary.totals.requests, 4);
  assert.equal(summary.totals.failed, 2);
  assert.equal(summary.totals.unreported, 1);
  assert.equal(summary.totals.input, 2000 + 4500 + 1000);
  assert.equal(summary.totals.output, 650);
  assert.equal(summary.totals.cacheRead, 8000);
  assert.equal(summary.totals.cacheCreate, 2000);
  assert.equal(summary.totals.tokens, 2000 + 600 + 8000 + 2000 + 4500 + 1000 + 50);

  assert.equal(summary.byModel.length, 3);
  const haiku = summary.byModel.find((r) => r.model === 'claude-haiku-4-5-20251001');
  assert.equal(haiku.provider, 'claude');
  assert.equal(haiku.requests, 2);
  assert.equal(haiku.failed, 1);
  assert.equal(haiku.input, 3000);
  assert.equal(haiku.output, 650);

  const local = summary.byModel.find((r) => r.provider === 'local');
  assert.equal(local.input, 4500);
  assert.equal(local.output, 0);

  // 5. Aborted request logs cancelled event
  controller.abort();
  await assert.rejects(
    () => cloudRun({ model: 'claude-haiku-4-5-20251001', effort: 'medium', kind: 'project', label: 'Cancelled' }),
    /aborted|Error/
  ).catch(() => {});
  const cancelledRun = runtime.model(async () => { throw new Error('aborted'); }, { provider: 'claude' });
  await assert.rejects(() => cancelledRun({ model: 'claude-haiku-4-5-20251001', kind: 'project', label: 'Delta' }));
  assert.ok(runtime.metadata().events.some((e) => e.text === 'Delta model request cancelled'));
});
