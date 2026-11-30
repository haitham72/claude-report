'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  DURATION,
  rawExample,
  durationError,
  normaliseDuration,
  defaultTitle,
  defaultPeriodLabel,
  toDraft,
  validateDraft,
  findMentions,
  replaceMentionsInData,
  applyDraft,
  applyOverviewOverrides
} = require('../src/report-editor');

function makeRecord(overrides = {}) {
  const data = {
    schemaVersion: 1,
    month: '2026-10',
    label: 'October 2026',
    range: '1 Oct to 31 Oct',
    user: 'Ada',
    overview: {
      summary: 'Shipped Alpha and 2026-folder.',
      goal: 'Stabilize 2026-folder workflows.',
      achievement: 'Cut review time on Alpha.',
      promptingSummary: 'Clear prompts in 2026-folder.',
      advice: {
        strength: { text: 'Named files in 2026-folder.', evidence: 'Used Alpha paths.', topic: 'clarity' },
        watch: { text: 'Watch long 2026-folder loops.', evidence: 'Saw retries in 2026-folder.', topic: 'scope' },
        habit: { text: 'Check 2026-folder tests first.', evidence: 'Helped Alpha.', topic: 'verify' }
      }
    },
    promptingReview: {
      summary: 'Strong framing across Alpha and 2026-folder.',
      effort: 'medium',
      scope: '2 projects'
    },
    projects: [
      {
        id: 'id-folder',
        name: '2026-folder',
        baseName: '2026-folder',
        tokens: 1000,
        report: {
          project: '2026-folder',
          summary: 'Built 2026-folder core and 2026-folder-backup scripts.',
          usedFor: ['Refactored 2026-folder.'],
          didntWork: ['C:/work/2026-folder/tmp failed.'],
          nextMonth: ["Expand 2026-folder's tests."],
          promptNote: 'Short prompts in 2026-folder.',
          examples: [
            {
              task: '2026-folder parser',
              detail: 'Updated 2026-folder schema.',
              basis: 'Verified 2026-folder output.',
              a: 3,
              b: 0.5,
              status: 'verified',
              timeSource: 'estimated',
              extra: 'keep-me'
            },
            {
              task: 'Second task',
              detail: 'Plain detail',
              basis: 'Plain basis',
              withoutAI: '2 h',
              withAI: '1 h',
              a: 2,
              b: 1,
              status: 'recorded'
            }
          ]
        },
        promptReview: {
          summary: 'Good scoping in 2026-folder.',
          strengths: ['P1: Clear 2026-folder steps.'],
          opportunities: ['P2: Split 2026-folder tasks.'],
          strengthItems: [{ id: 'P1', quote: '2026-folder exact quote', text: 'Clear 2026-folder steps.' }],
          opportunityItems: [{ id: 'P2', quote: '2026-folder opportunity quote', text: 'Split 2026-folder tasks.' }],
          items: [{ id: 'P3', quote: '2026-folder item quote', text: 'Verify 2026-folder diff.' }],
          rewrite: 'Rewrite 2026-folder prompt directly.',
          references: [{ id: 'P1', quote: '2026-folder ref quote', source: 'claude', at: '2026-10-05T10:00:00Z' }]
        }
      },
      {
        id: 'id-alpha',
        name: 'Alpha',
        baseName: 'Alpha',
        tokens: 800,
        report: {
          project: 'Alpha',
          summary: 'Integrated Alpha with 2026-folder.',
          usedFor: ['Connected Alpha to 2026-folder.'],
          didntWork: [],
          nextMonth: [],
          examples: [{ task: 'Bridge Alpha', detail: '', basis: 'Tests pass', withoutAI: '4 h', withAI: '1 h', a: 4, b: 1, status: 'recorded' }]
        }
      }
    ],
    failures: [{ id: 'id-folder', project: '2026-folder', error: 'Partial timeout' }],
    reviewFailures: [{ id: 'id-folder', project: '2026-folder', error: 'Review skipped' }],
    ...overrides.data
  };
  return { data, metadata: overrides.metadata || { overrides: {} } };
}

test('durationError, normaliseDuration, and DURATION regex validate and normalise durations', () => {
  assert.ok(DURATION instanceof RegExp);
  for (const valid of ['', '   ', '2', '2.5', '45 min', '45 mins', '45 minutes', '2–3 h', '2-3 hours', '1.5 hrs', '1 day', '~2 h', '0']) {
    assert.equal(durationError(valid), undefined, `expected valid: ${valid}`);
  }
  for (const invalid of ['-1 h', 'abc', '2 weeks', 'min', '1-2-3 h']) {
    assert.equal(durationError(invalid), 'Enter hours or a duration such as 45 min or 2–3 h.', `expected invalid: ${invalid}`);
  }
  assert.equal(normaliseDuration(''), '');
  assert.equal(normaliseDuration('  2.5  '), '2.5 h');
  assert.equal(normaliseDuration(' 45 min '), '45 min');
  assert.equal(normaliseDuration('2–3'), '2–3 h');
});

test('defaultTitle and defaultPeriodLabel mirror report template defaults', () => {
  assert.equal(defaultTitle([]), 'AI report');
  assert.equal(defaultTitle([{ name: 'Alpha' }, { name: 'Beta' }]), 'AI report · Alpha, Beta');
  assert.equal(defaultTitle([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]), 'AI report');
  assert.equal(defaultPeriodLabel({ label: 'October 2026', range: '1 Oct to 31 Oct' }), 'October 2026 · 1 Oct to 31 Oct');
  assert.equal(defaultPeriodLabel({ label: '30 Oct – 2 Nov 2026', range: '30 Oct – 2 Nov 2026', dateRange: { from: '2026-10-30', to: '2026-11-02' } }), '30 Oct – 2 Nov 2026');
});

test('toDraft -> applyDraft with no edits returns changed: false and preserves data', () => {
  const record = makeRecord();
  const draft = toDraft(record.data, { metadata: record.metadata });
  const result = applyDraft(record, draft);
  assert.equal(result.changed, false);
  assert.deepEqual(result.renames, []);
  assert.deepEqual(result.edit, { renamed: [], replacedMentions: 0 });
  assert.deepEqual(result.data, record.data);
  assert.equal(result.overviewOverrides, undefined);
});

test('validateDraft enforces uniqueness, required fields, durations, remaining project, and keeps word limits soft', () => {
  const record = makeRecord();
  const draft = toDraft(record.data);

  // Soft word limits never block.
  draft.projects[0].report.summary = new Array(80).fill('word').join(' ');
  draft.overview.summary = new Array(80).fill('word').join(' ');
  assert.deepEqual(validateDraft(draft), []);

  // Duplicate names (case-insensitive).
  const dup = toDraft(record.data);
  dup.projects[0].name = 'alpha';
  assert.deepEqual(validateDraft(dup), [{ path: 'projects.id-alpha.name', message: 'Another project already uses that name.' }]);

  // Empty name (revert to folder) is allowed.
  const emptyName = toDraft(record.data);
  emptyName.projects[0].name = '   ';
  assert.deepEqual(validateDraft(emptyName), []);

  // Missing overview card, empty example task, bad duration.
  const bad = toDraft(record.data);
  bad.overview.goal = '  ';
  bad.projects[0].report.examples[0].task = '';
  bad.projects[0].report.examples[0].withAI = '-3 h';
  bad.projects[0].report.examples[1].withoutAI = 'nope';
  const errs = validateDraft(bad);
  assert.ok(errs.some((e) => e.path === 'overview.goal'));
  assert.ok(errs.some((e) => e.path === 'projects.id-folder.report.examples.0.task'));
  assert.ok(errs.some((e) => e.path === 'projects.id-folder.report.examples.0.withAI'));
  assert.ok(errs.some((e) => e.path === 'projects.id-folder.report.examples.1.withoutAI'));

  // All projects removed.
  const none = toDraft(record.data);
  none.projects.forEach((p) => { p.removed = true; });
  assert.ok(validateDraft(none).some((e) => e.path === 'projects'));
});

test('findMentions and replaceMentionsInData skip quotes, rewrite, -backup names, and paths', () => {
  const nonMatches = {
    overview: { summary: 'Skip 2026-folder-backup, C:/x/2026-folder/y, my_2026-folder, and 2026-FOLDER.' },
    projects: [{
      id: 'id-folder',
      name: '2026-folder',
      report: { project: '2026-folder', summary: 'No mention here.', usedFor: [], didntWork: [], nextMonth: [], examples: [] },
      promptReview: {
        summary: 'No mention.',
        strengthItems: [{ id: 'P1', quote: '2026-folder exact quote', text: 'Clear steps.' }],
        opportunityItems: [{ id: 'P2', quote: '2026-folder opp quote', text: 'Split tasks.' }],
        items: [{ id: 'P3', quote: '2026-folder item quote', text: 'Verify diff.' }],
        rewrite: 'Rewrite 2026-folder prompt directly.',
        references: [{ id: 'P1', quote: '2026-folder ref quote', source: 'claude', at: '2026-10-05T10:00:00Z' }]
      }
    }]
  };
  assert.deepEqual(findMentions(nonMatches, '2026-folder'), []);
  assert.deepEqual(replaceMentionsInData(nonMatches, '2026-folder', 'Beta'), { data: nonMatches, count: 0 });

  const record = makeRecord({ data: { title: '2026-folder report', periodLabel: 'Oct for 2026-folder' } });
  const mentions = findMentions(record.data, '2026-folder');
  assert.ok(mentions.some((m) => m.path === 'title'));
  assert.ok(mentions.some((m) => m.path === 'periodLabel'));
  assert.ok(mentions.some((m) => m.path === 'overview.advice.watch.text'));
  assert.ok(mentions.some((m) => m.path === 'promptingReview.summary'));
  assert.ok(mentions.some((m) => m.path === 'projects.id-alpha.report.summary'));
  assert.ok(!mentions.some((m) => /didntWork/.test(m.path)), 'must skip path C:/work/2026-folder/tmp');
  assert.ok(!mentions.some((m) => m.snippet.includes('quote')), 'must never include quote fields');
  assert.ok(!mentions.some((m) => m.snippet.includes('Rewrite')), 'must never include rewrite field');

  const { data: replaced, count } = replaceMentionsInData(record.data, '2026-folder', 'Beta');
  assert.equal(count, mentions.length);
  assert.equal(replaced.title, 'Beta report');
  assert.equal(replaced.periodLabel, 'Oct for Beta');
  assert.equal(replaced.overview.summary, 'Shipped Alpha and Beta.');
  assert.equal(replaced.overview.advice.watch.text, 'Watch long Beta loops.');
  assert.equal(replaced.promptingReview.summary, 'Strong framing across Alpha and Beta.');
  assert.equal(replaced.projects[0].report.summary, 'Built Beta core and 2026-folder-backup scripts.');
  assert.equal(replaced.projects[0].report.didntWork[0], 'C:/work/2026-folder/tmp failed.');
  assert.equal(replaced.projects[0].report.nextMonth[0], "Expand Beta's tests.");
  assert.equal(replaced.projects[0].promptReview.strengthItems[0].quote, '2026-folder exact quote');
  assert.equal(replaced.projects[0].promptReview.strengthItems[0].text, 'Clear Beta steps.');
  assert.equal(replaced.projects[0].promptReview.items[0].quote, '2026-folder item quote');
  assert.equal(replaced.projects[0].promptReview.items[0].text, 'Verify Beta diff.');
  assert.equal(replaced.projects[0].promptReview.rewrite, 'Rewrite 2026-folder prompt directly.');
  assert.equal(replaced.projects[0].promptReview.references[0].quote, '2026-folder ref quote');
  assert.equal(replaced.projects[1].report.summary, 'Integrated Alpha with Beta.');
  // Input data must not be mutated.
  assert.equal(record.data.overview.summary, 'Shipped Alpha and 2026-folder.');
});

test('rename replaces mentions across data and stored overrides without creating new overrides', () => {
  const record = makeRecord({
    metadata: {
      overrides: {
        'id-alpha': {
          summary: 'Integrated Alpha with 2026-folder.',
          usedFor: ['2026-folder sync'],
          examples: [{ task: '2026-folder hook', detail: 'Calls 2026-folder', basis: '2026-folder tests' }]
        }
      }
    }
  });
  const draft = toDraft(record.data);
  draft.projects[0].name = 'Beta';
  const result = applyDraft(record, draft);

  assert.equal(result.changed, true);
  assert.equal(result.data.projects[0].name, 'Beta');
  assert.equal(result.data.projects[0].baseName, '2026-folder');
  assert.equal(result.data.projects[0].report.project, 'Beta');
  assert.equal(result.data.failures[0].project, 'Beta');
  assert.equal(result.data.reviewFailures[0].project, 'Beta');
  assert.equal(result.data.overviewStale, undefined, 'rename alone never sets overviewStale');
  assert.deepEqual(result.renames, [{ key: 'id-folder', id: 'id-folder', from: '2026-folder', to: 'Beta', remember: true, reverted: false }]);
  assert.equal(result.edit.renamed.length, 1);
  assert.ok(result.edit.replacedMentions > 0);
  // Mention replacement creates NO override for id-folder.
  assert.equal(result.overrides['id-folder'], undefined);
  // Existing overrides for id-alpha have old name replaced.
  assert.deepEqual(result.overrides['id-alpha'], {
    summary: 'Integrated Alpha with Beta.',
    usedFor: ['Beta sync'],
    examples: [{ task: 'Beta hook', detail: 'Calls Beta', basis: 'Beta tests' }]
  });
});

test('rename with replaceMentions rewrites stored and newly edited overviewOverrides without mutating prior metadata', () => {
  const priorOverviewOverrides = {
    summary: 'Custom overview for 2026-folder and 2026-folder-backup.',
    achievement: 'Hardened 2026-folder.'
  };
  const record = makeRecord({
    metadata: {
      overrides: {},
      overviewOverrides: priorOverviewOverrides
    }
  });
  const draft = toDraft(record.data, { metadata: record.metadata });
  draft.projects[0].name = 'Beta';
  draft.overview.goal = 'Scale 2026-folder workflows.';
  const result = applyDraft(record, draft);

  assert.deepEqual(result.overviewOverrides, {
    summary: 'Custom overview for Beta and 2026-folder-backup.',
    goal: 'Scale Beta workflows.',
    achievement: 'Hardened Beta.'
  });
  assert.deepEqual(priorOverviewOverrides, {
    summary: 'Custom overview for 2026-folder and 2026-folder-backup.',
    achievement: 'Hardened 2026-folder.'
  });
  assert.deepEqual(applyOverviewOverrides({ summary: 'X', goal: 'Y', achievement: 'Z' }, result.overviewOverrides), {
    summary: 'Custom overview for Beta and 2026-folder-backup.',
    goal: 'Scale Beta workflows.',
    achievement: 'Hardened Beta.'
  });
});

test('examples match by id, preserve status/unknown fields, update timeSource on time edit, and clear when empty', () => {
  const record = makeRecord();
  const draft = toDraft(record.data);
  // Edit task of e0 without touching times -> keeps timeSource: 'estimated', status, extra.
  draft.projects[0].report.examples[0].task = 'Renamed parser';
  // Edit withAI of e1 -> sets timeSource: 'reported' and recomputes hours.
  draft.projects[0].report.examples[1].withAI = '45 min';
  const r1 = applyDraft(record, draft);

  const ex0 = r1.data.projects[0].report.examples[0];
  assert.equal(ex0.task, 'Renamed parser');
  assert.equal(ex0.status, 'verified');
  assert.equal(ex0.timeSource, 'estimated');
  assert.equal(ex0.extra, 'keep-me');
  assert.equal(ex0.a, 3);
  assert.equal(ex0.b, 0.5);

  const ex1 = r1.data.projects[0].report.examples[1];
  assert.equal(ex1.withAI, '45 min');
  assert.equal(ex1.timeSource, 'reported');
  assert.equal(ex1.b, 0.75);
  assert.equal(r1.overrides['id-folder'].examples[0].a, undefined, 'overrides stay in rawExample shape');

  // Clear both times on e0 -> deletes timeSource.
  const draft2 = toDraft(record.data);
  draft2.projects[0].report.examples[0].withAI = '';
  draft2.projects[0].report.examples[0].withoutAI = '';
  const r2 = applyDraft(record, draft2);
  assert.equal('timeSource' in r2.data.projects[0].report.examples[0], false);
  assert.equal(r2.data.projects[0].report.examples[0].a, null);
  assert.equal(r2.data.projects[0].report.examples[0].b, null);
});

test('removing a project filters failures, reviewFailures, and overrides, and marks overviewStale', () => {
  const record = makeRecord({
    metadata: { overrides: { 'id-folder': { summary: 'Custom' }, 'id-alpha': { summary: 'Keep' } } }
  });
  const draft = toDraft(record.data);
  draft.projects[0].removed = true;
  const result = applyDraft(record, draft);

  assert.equal(result.changed, true);
  assert.deepEqual(result.data.projects.map((p) => p.name), ['Alpha']);
  assert.deepEqual(result.data.failures, []);
  assert.deepEqual(result.data.reviewFailures, []);
  assert.deepEqual(result.overrides, { 'id-alpha': { summary: 'Keep' } });
  assert.equal(result.data.overviewStale, true);
});

test('overview edits go to overviewOverrides with stale false; project-only edit sets stale true; overviewReviewed clears stale', () => {
  const record = makeRecord();

  // Project-only edit keeps overview text and sets overviewStale: true.
  const d1 = toDraft(record.data);
  d1.projects[0].report.summary = 'Edited project summary';
  const r1 = applyDraft(record, d1);
  assert.equal(r1.data.overview.summary, record.data.overview.summary);
  assert.equal(r1.data.overviewStale, true);
  assert.equal(r1.overviewOverrides, undefined);

  // Editing both project and overview sets overviewOverrides and overviewStale: false while preserving advice.
  const d2 = toDraft(record.data);
  d2.projects[0].report.summary = 'Edited project summary';
  d2.overview.summary = 'Updated overview';
  const r2 = applyDraft(record, d2);
  assert.equal(r2.data.overview.summary, 'Updated overview');
  assert.deepEqual(r2.data.overview.advice, record.data.overview.advice);
  assert.deepEqual(r2.overviewOverrides, { summary: 'Updated overview' });
  assert.equal(r2.data.overviewStale, false);

  // overviewReviewed clears an existing overviewStale flag.
  const staleRecord = makeRecord({ data: { overviewStale: true } });
  const d3 = toDraft(staleRecord.data);
  d3.overviewReviewed = true;
  const r3 = applyDraft(staleRecord, d3);
  assert.equal(r3.changed, true);
  assert.equal(r3.data.overviewStale, false);

  // applyOverviewOverrides helper.
  assert.equal(applyOverviewOverrides(null, { summary: 'X' }), null);
  assert.deepEqual(
    applyOverviewOverrides({ summary: 'A', goal: 'B', achievement: 'C', advice: { ok: true } }, { goal: 'New B' }),
    { summary: 'A', goal: 'New B', achievement: 'C', advice: { ok: true } }
  );
});

test('empty name reverts to folder, headline title/periodLabel omit defaults, and user text is scrubbed', () => {
  const record = makeRecord({
    data: {
      projects: [{ id: 'id-folder', name: 'Product X', baseName: 'Product X', tokens: 10, report: { project: 'Product X', summary: 'S', usedFor: [], didntWork: [], nextMonth: [], examples: [] } }]
    }
  });
  const profiles = { 'id-folder': { name: 'Product X', folder: '2026-folder' } };
  const draft = toDraft(record.data, { profiles });
  draft.projects[0].name = '';
  draft.title = 'Review .env and sk-1234567890abcdef123456';
  draft.periodLabel = 'Custom period';
  const result = applyDraft(record, draft, { profiles });

  assert.equal(result.data.projects[0].name, '2026-folder');
  assert.deepEqual(result.renames, [{ key: 'id-folder', id: 'id-folder', from: 'Product X', to: '2026-folder', remember: true, reverted: true }]);
  assert.equal(result.data.title, 'Review [redacted] and [redacted]');
  assert.equal(result.data.periodLabel, 'Custom period');
  assert.equal(result.data.label, 'October 2026');

  // Setting title/periodLabel equal to default omits them.
  const dDefault = toDraft(result.data);
  dDefault.title = defaultTitle(result.data.projects);
  dDefault.periodLabel = defaultPeriodLabel(result.data);
  const rDefault = applyDraft({ data: result.data, metadata: {} }, dDefault);
  assert.equal('title' in rDefault.data, false);
  assert.equal('periodLabel' in rDefault.data, false);
});

test('rawExample converts numeric legacy hours without mutating input', () => {
  const ex = { task: 'Legacy', a: 2.5, b: 0.5, status: 'recorded' };
  assert.deepEqual(rawExample(ex), { task: 'Legacy', withoutAI: '2.5 h', withAI: '0.5 h', status: 'recorded' });
  assert.equal('withoutAI' in ex, false);
});
