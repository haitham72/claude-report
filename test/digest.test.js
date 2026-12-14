'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { buildDigest, isEditTool } = require('../src/digest');

const DAYS = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'];
const LABELS = { claude: 'Claude', codex: 'Codex' };

function proj(name, o = {}) {
  return {
    name,
    totalTokens: o.tokens ?? 0,
    sessions: o.sessions ?? 0,
    promptCount: o.prompts ?? 0,
    tokens: { input: o.in ?? 0, output: o.out ?? 0, cacheRead: o.cache ?? 0, cacheCreate: 0, turns: o.turns ?? 0 },
    daily: o.daily || {},
    dailyTurns: o.turnDays || {},
    prompts: o.promptList || [],
    tools: o.tools || {},
    models: {}
  };
}

const scan = {
  projects: [
    proj('Alpha', { tokens: 1000, sessions: 2, prompts: 3, in: 400, out: 100, cache: 500, turns: 4,
      daily: { '2026-12-07': 700, '2026-12-08': 300 }, turnDays: { '2026-12-07': 3, '2026-12-08': 1 },
      promptList: [{ at: '2026-12-07T10:00:00.000Z', text: 'first' }, { at: '2026-12-08T10:00:00.000Z', text: 'second' }],
      tools: { Edit: { calls: 5, fails: 0 }, Bash: { calls: 9, fails: 0 } } }),
    proj('Beta', { tokens: 100, sessions: 1, prompts: 1, in: 60, out: 40, turns: 1,
      daily: { '2026-12-07': 100 }, turnDays: { '2026-12-07': 1 },
      promptList: [{ at: '2026-12-07T11:00:00.000Z', text: 'third' }],
      tools: { Write: { calls: 2, fails: 0 } } })
  ],
  sources: {
    claude: [
      proj('Alpha', { tokens: 1000, sessions: 2, prompts: 3, in: 400, out: 100, cache: 500, turns: 4, tools: { Edit: { calls: 5, fails: 0 } } })
    ],
    codex: [
      proj('Beta', { tokens: 100, sessions: 1, prompts: 1, in: 60, out: 40, turns: 1 })
    ]
  }
};

test('digest totals count sessions, messages, tokens and edits', () => {
  const d = buildDigest(scan, { days: DAYS, labels: LABELS });
  assert.strictEqual(d.sessions, 3);
  assert.strictEqual(d.prompts, 4);
  assert.strictEqual(d.turns, 5);
  assert.strictEqual(d.messages, 9);
  assert.deepStrictEqual(d.tokens, { input: 460, output: 140, cacheRead: 500, cacheCreate: 0, total: 1100 });
  assert.strictEqual(d.edits, 7);
});

test('digest finds active days and the heaviest day', () => {
  const d = buildDigest(scan, { days: DAYS, labels: LABELS });
  assert.strictEqual(d.activeDays, 2);
  assert.deepStrictEqual(d.heaviestDay, { day: '2026-12-07', tokens: 800 });
  assert.strictEqual(d.daily.length, 7);
  assert.deepStrictEqual(d.daily[5], { day: '2026-12-07', tokens: 800, prompts: 2, turns: 4, models: { '': 800 } });
  assert.deepStrictEqual(d.daily[0], { day: '2026-12-02', tokens: 0, prompts: 0, turns: 0, models: {} });
});

test('digest ranks sources and projects by tokens', () => {
  const d = buildDigest(scan, { days: DAYS, labels: LABELS });
  assert.deepStrictEqual(d.bySource, [
    { id: 'claude', label: 'Claude', tokens: 1000, sessions: 2 },
    { id: 'codex', label: 'Codex', tokens: 100, sessions: 1 }
  ]);
  assert.deepStrictEqual(d.projects.map((p) => p.name), ['Alpha', 'Beta']);
});

test('empty scan yields a zeroed digest', () => {
  const d = buildDigest({ projects: [], sources: {} }, { days: DAYS, labels: LABELS });
  assert.strictEqual(d.sessions, 0);
  assert.strictEqual(d.messages, 0);
  assert.strictEqual(d.activeDays, 0);
  assert.strictEqual(d.heaviestDay, null);
  assert.strictEqual(d.daily.length, 7);
});

test('edit matcher covers file-write tools only', () => {
  for (const name of ['Edit', 'Write', 'NotebookEdit', 'apply_patch']) assert.ok(isEditTool(name), name);
  for (const name of ['Bash', 'Read', 'Grep', 'mcp__srv__search']) assert.ok(!isEditTool(name), name);
});

test('digest carries hours, spans, models, and API value', () => {
  const hours = new Array(24).fill(0); hours[9] = 2;
  const d = buildDigest({
    projects: [{
      name: 'Alpha', totalTokens: 1000, sessions: 2, promptCount: 1, sessionSpanHours: 3.5,
      tokens: { input: 600, output: 400, cacheRead: 0, cacheCreate: 0, turns: 2 },
      daily: {}, dailyTurns: {}, prompts: [], tools: {}, hours,
      models: { 'sonnet-5-5': 800, 'gpt-5': 200 }
    }],
    sources: {}
  }, { days: ['2026-12-08'], labels: {} });
  assert.strictEqual(d.hours[9], 2);
  assert.strictEqual(d.hours.length, 24);
  assert.strictEqual(d.spanHours, 3.5);
  assert.deepStrictEqual(d.models.map((m) => m.model), ['sonnet-5-5', 'gpt-5']);
  assert.ok(d.apiValue.value > 0);
  assert.strictEqual(d.apiValue.coverage, 1);
});

test('digest tags each model with its dominant source', () => {
  const p = (models) => ({ name: 'P', totalTokens: 0, sessions: 0, promptCount: 0, tokens: {}, daily: {}, dailyTurns: {}, prompts: [], tools: {}, hours: [], models });
  const d = buildDigest({
    projects: [p({ opus: 600, shared: 500, tie: 100, orphan: 50 })],
    sources: {
      codex: [p({ shared: 300, tie: 50 })],
      claude: [p({ opus: 600, shared: 200, tie: 50 })]
    }
  }, { days: [] });
  const by = Object.fromEntries(d.models.map((m) => [m.model, m.source]));
  assert.strictEqual(by.opus, 'claude');
  assert.strictEqual(by.shared, 'codex');
  assert.strictEqual(by.tie, 'claude', 'ties go to the alphabetically first source');
  assert.strictEqual(by.orphan, null, 'models no source reports stay neutral');
});

test('daily model breakdown sums to the day total, with an unknown bucket and one-company days', () => {
  const p = (dailyModels, daily) => ({ name: 'P', totalTokens: 0, sessions: 0, promptCount: 0, tokens: {}, daily, dailyTurns: {}, prompts: [], tools: {}, hours: [], models: {}, dailyModels });
  const d = buildDigest({
    projects: [
      p({ '2026-12-07': { 'opus-5-5': 600, 'gpt-5': 100 }, '2026-12-08': { 'gemini-3-pro': 40 } }, { '2026-12-07': 800, '2026-12-08': 40 }),
      p({ '2026-12-07': { 'opus-5-5': 50 } }, { '2026-12-07': 50 })
    ],
    sources: {}
  }, { days: ['2026-12-07', '2026-12-08', '2026-12-09'] });
  const [a, b, c] = d.daily;
  assert.deepStrictEqual(a.models, { 'opus-5-5': 650, 'gpt-5': 100, '': 100 }, 'tokens no model claims land in the unknown bucket');
  assert.strictEqual(Object.values(a.models).reduce((x, y) => x + y, 0), a.tokens);
  assert.deepStrictEqual(b.models, { 'gemini-3-pro': 40 }, 'a one-company day has one entry');
  assert.deepStrictEqual(c.models, {});
  assert.strictEqual(a.tokens, 850, 'tokens stays the plain day total');
});

test('daily models survive a Claude plus Codex merge, and time spent is not lost by it', () => {
  const { mergeProjects, emptyProject } = require('../src/codex-activity');
  // Shaped like real scan output: a Claude project carries sessionSpanHours, a Codex project (emptyProject) does not.
  const claude = { ...emptyProject('Alpha'), totalTokens: 100, sessions: 2, sessionSpanHours: 3.5, daily: { '2026-12-07': 100 }, dailyModels: { '2026-12-07': { 'opus-5-5': 100 } } };
  const codex = { ...emptyProject('Alpha'), totalTokens: 40, sessions: 1, daily: { '2026-12-07': 40 }, dailyModels: { '2026-12-07': { 'gpt-5': 40 } } };
  const merged = mergeProjects(claude ? [claude] : [], [codex]);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].sessionSpanHours, 3.5, 'the merge used to drop the span, so the All card showed 0h');
  assert.deepStrictEqual(merged[0].dailyModels, { '2026-12-07': { 'opus-5-5': 100, 'gpt-5': 40 } });
  const d = buildDigest({ projects: merged, sources: {} }, { days: ['2026-12-07'] });
  assert.strictEqual(d.spanHours, 3.5);
  const codexOnly = buildDigest({ projects: mergeProjects([codex]), sources: {} }, { days: ['2026-12-07'] });
  assert.strictEqual(codexOnly.spanHours, null, 'no source measured time: null, not 0');
  assert.strictEqual(buildDigest({ projects: [], sources: {} }, { days: [] }).spanHours, null);
});
