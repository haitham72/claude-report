'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { onePage, evidenceStatus } = require('../src/one-page');
const { buildData, renderDocument } = require('../src/render');
const { toDraft, applyDraft, validateDraft } = require('../src/report-editor');
const { defaultBody } = require('../src/export');
const { previousMonthSavings, saveRun, setReportArchived } = require('../src/report-store');

const example = (task, status = 'verified', a = 5, b = 1) => ({ task, status, a, b, withoutAI: a + ' h', withAI: b + ' h' });

test('monthly summary counts categories and ranks timed examples across projects', () => {
  const projects = [
    { id: 'alpha', name: 'Alpha', report: { usedFor: ['Fix totals', 'Add tests'], examples: [
      example('Smaller verified example'), example('Top verified example', 'verified', 8), example('Requested', 'requested', 20)
    ] } },
    { id: 'beta', name: 'Beta', report: { usedFor: ['Fix retries'], examples: [
      example('Recorded example', 'recorded', 10), example('Timed estimate', 'verified', 3)
    ] } },
    { id: 'gamma', name: 'Gamma', report: { usedFor: ['Write guide'], examples: [
      { task: 'Time pending', status: 'verified', a: 3 }
    ] } }
  ];
  projects[1].report.examples[1].timeSource = 'estimated';
  const monthly = onePage({ projects }, evidenceStatus);
  assert.deepEqual(monthly.topExamples.map(({ example: e }) => e.task),
    ['Top verified example', 'Timed estimate', 'Smaller verified example']);
  assert.equal(monthly.saved, 22);
  assert.equal(monthly.timedTotal, 4);
  assert.deepEqual(monthly.timedCounts, { verified: 2, recorded: 1, estimated: 1 });
  assert.deepEqual(monthly.usedFor[1], { category: 'Bug fixes', count: 2, projects: ['alpha', 'beta'] });
  assert.match(defaultBody({ monthly }), /Estimated time saved: 22\.0 h[\s\S]*Top verified example[\s\S]*AI estimate/);
});

test('monthly fields can be edited when an older report has no overview and private scan evidence stays out of exports', () => {
  const privateText = 'A distinct fictional assistant reply for export verification';
  const project = { name: 'Alpha', totalTokens: 0, exchanges: [{ agent: privateText }], prompts: [] };
  const report = { usedFor: [], examples: [], didntWork: ['Old note'], nextMonth: [] };
  const data = buildData({ month: '2026-11', scan: { projects: [project] }, reports: { Alpha: report } });
  assert.doesNotMatch(renderDocument(data), new RegExp(privateText));
  const draft = toDraft(data);
  assert.deepEqual(draft.monthly.didntWork, ['Old note']);
  draft.monthly.didntWork = [];
  draft.monthly.nextMonth = ['Record the retry timing.'];
  draft.monthly.interaction = 'I asked for the test output after each change.';
  assert.deepEqual(validateDraft(draft), []);
  const updated = applyDraft({ data }, draft);
  assert.equal(updated.changed, true);
  assert.deepEqual(updated.data.overview, draft.monthly);
  assert.equal(toDraft(updated.data).overview, null);
});

test('month comparison uses the latest eligible previous calendar-month report', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-month-trend-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(previousMonthSavings(home, '2027-01'), undefined);
  const data = { month: '2026-12', through: 31, label: 'December 2026',
    projects: [{ name: 'Alpha', report: { examples: [example('Sample timed work')] } }] };
  const full = saveRun(home, data, {}, '<p>synthetic</p>', new Date(2026, 11, 31));
  saveRun(home, { ...data, dateRange: { from: '2026-12-01', to: '2026-12-12' } }, {}, '<p>synthetic</p>', new Date(2027, 0, 1));
  assert.deepEqual(previousMonthSavings(home, '2027-01'), { label: 'December 2026', saved: 4 });
  setReportArchived(home, data.month, full, true);
  assert.equal(previousMonthSavings(home, '2027-01'), undefined);
});
