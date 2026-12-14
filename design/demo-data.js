'use strict';

// Invented data for the screenshots in the README and the Marketplace page. No real project, session,
// person or prompt appears here, so the pictures can be published. A seeded generator keeps them stable.
const { dayList, dayKey } = require('../src/scan');

function rng(seed) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PROJECTS = [
  { name: 'web-storefront', total: 182e6, prompts: 48, share: 0.3 },
  { name: 'payments-api', total: 121e6, prompts: 36, share: 0.22 },
  { name: 'mobile-app', total: 71e6, prompts: 22, share: 0.18 },
  { name: 'docs-site', total: 31e6, prompts: 12, share: 0.1 },
  { name: 'data-pipeline', total: 22e6, prompts: 9, share: 0.08 },
  { name: 'design-system', total: 9e6, prompts: 6, share: 0.05 }
];

const TOOLS = [['Bash', 0.34, 0.03], ['Read', 0.26, 0.01], ['Edit', 0.17, 0.05], ['Grep', 0.1, 0.01], ['Write', 0.06, 0.02], ['Agent', 0.04, 0.0], ['WebSearch', 0.03, 0.0]];
const MODELS = [['sonnet-5-5', 0.62], ['opus-5-5', 0.28], ['haiku-5-5', 0.1]];
const HOURS = [0, 0, 0, 0, 0, 0, 1, 3, 8, 14, 18, 15, 9, 11, 16, 17, 13, 8, 4, 3, 2, 1, 0, 0];

// Per-day model split for the stacked day bars: each day's tokens are shared across the models with a
// day-dependent mix (so stacks differ day to day) and always add up to that day's total.
function splitDays(daily, models, salt) {
  const out = {};
  Object.entries(daily).forEach(([day, total], i) => {
    const w = models.map(([, share], j) => Math.max(0.02, share * (0.55 + 0.9 * Math.abs(Math.sin((i + 1) * (j + 2) + salt)))));
    const sum = w.reduce((a, b) => a + b, 0);
    let left = total;
    out[day] = {};
    models.forEach(([name], j) => {
      const n = j === models.length - 1 ? left : Math.round(total * w[j] / sum);
      out[day][name] = n;
      left -= n;
    });
  });
  return out;
}

function projectsAndDays(now) {
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const from = new Date(to.getFullYear(), to.getMonth(), to.getDate() - 30);
  const days = dayList(from, to);
  const rand = rng(7);
  const weights = days.map((k, i) => {
    const d = new Date(k + 'T12:00:00');
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    return (weekend ? 0.25 : 1) * (0.4 + rand() * 1.2) * (i > 24 ? 1.3 : 1);
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  const projects = PROJECTS.map((p, pi) => {
    const r = rng(100 + pi);
    const daily = {};
    const dailyTurns = {};
    days.forEach((k, i) => {
      const v = Math.round(p.total * (weights[i] / sum) * (0.5 + r()));
      if (v > 0 && (r() > 0.2 || i > 22)) { daily[k] = v; dailyTurns[k] = Math.max(1, Math.round(v / 90000)); }
    });
    const totalTokens = Object.values(daily).reduce((a, b) => a + b, 0);
    const cacheRead = Math.round(totalTokens * 0.935);
    const cacheCreate = Math.round(totalTokens * 0.052);
    const output = Math.round(totalTokens * 0.011);
    const input = totalTokens - cacheRead - cacheCreate - output;
    const turns = Object.values(dailyTurns).reduce((a, b) => a + b, 0);
    const tools = {};
    TOOLS.forEach(([n, share, fail]) => { const calls = Math.round(turns * 1.4 * share); tools[n] = { calls, fails: Math.round(calls * fail) }; });
    const models = {};
    MODELS.forEach(([n, share]) => { models[n] = Math.round(totalTokens * share); });
    return {
      name: p.name,
      totalTokens,
      tokens: { input, output, cacheRead, cacheCreate, turns },
      sessions: Math.max(2, Math.round(p.prompts / 4)),
      promptCount: p.prompts,
      daily,
      dailyTurns,
      dailyModels: splitDays(daily, MODELS, pi),
      tools,
      models,
      hours: HOURS.map((h) => Math.round(h * p.prompts / 20)),
      cache: { cold: Math.round(turns / 300), rebuilt: Math.round(totalTokens * 0.004), afterIdle: Math.round(turns / 330), starts: Math.round(p.prompts / 5) },
      sessionSpanHours: +(p.prompts * 1.6).toFixed(1),
      prompts: []
    };
  });
  return { projects, days };
}

// Per-source project lists for the Metrics digest card: Claude is the demo projects above, Codex a smaller
// invented share of the same projects, Antigravity and Cursor one small project each. `merged` sums
// Claude and Codex per project, the way the real scan combines sources.
function scaleProject(p, f, models, span) {
  const sc = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * f)]));
  const tokens = Object.fromEntries(Object.entries(p.tokens).map(([k, v]) => [k, Math.round(v * f)]));
  const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheCreate;
  return {
    ...p, totalTokens: total, tokens, daily: sc(p.daily), dailyTurns: sc(p.dailyTurns),
    dailyModels: splitDays(sc(p.daily), models, models.length),
    sessions: Math.max(1, Math.round(p.sessions * f)), promptCount: Math.max(1, Math.round(p.promptCount * f)),
    tools: Object.fromEntries(Object.entries(p.tools).map(([k, v]) => [k, { calls: Math.round(v.calls * f), fails: Math.round(v.fails * f) }])),
    models: Object.fromEntries(models.map(([n, share]) => [n, Math.round(total * share)])),
    hours: p.hours.map((h) => Math.round(h * f)), sessionSpanHours: +(p.sessionSpanHours * f * span).toFixed(1)
  };
}

function addDays(x, y) {
  const o = {};
  for (const src of [x, y]) for (const [day, row] of Object.entries(src || {})) for (const [m, n] of Object.entries(row)) (o[day] = o[day] || {})[m] = (o[day][m] || 0) + n;
  return o;
}

function mergeProjects(a, b) {
  const add = (x, y) => { const o = { ...x }; for (const [k, v] of Object.entries(y)) o[k] = (o[k] || 0) + v; return o; };
  return a.map((p, i) => {
    const q = b[i];
    return {
      ...p, totalTokens: p.totalTokens + q.totalTokens, tokens: add(p.tokens, q.tokens), daily: add(p.daily, q.daily),
      dailyTurns: add(p.dailyTurns, q.dailyTurns), dailyModels: addDays(p.dailyModels, q.dailyModels), sessions: p.sessions + q.sessions, promptCount: p.promptCount + q.promptCount,
      tools: Object.fromEntries(Object.keys(p.tools).map((k) => [k, { calls: p.tools[k].calls + q.tools[k].calls, fails: p.tools[k].fails + q.tools[k].fails }])),
      models: add(p.models, q.models), hours: p.hours.map((h, j) => h + q.hours[j]), sessionSpanHours: +(p.sessionSpanHours + q.sessionSpanHours).toFixed(1)
    };
  });
}

function withGoogle(list, extra) {
  list[3] = mergeProjects([list[3]], [extra])[0];
  return list;
}

function sourceProjects(projects) {
  // Google's Gemini (Antigravity) is folded into the fourth project of the merged list, so the All view has three companies.
  const codex = projects.slice(0, 4).map((p, i) => scaleProject(p, [0.34, 0.3, 0.26, 0.2][i], [['gpt-5-5', 0.8], ['gpt-5-5-mini', 0.2]], 0.9));
  return {
    claude: projects, codex,
    antigravity: [scaleProject(projects[3], 0.6, [['gemini-3-pro', 0.7], ['gemini-3-flash', 0.3]], 0.5)],
    cursor: [scaleProject(projects[2], 0.05, [['sonnet-5-5', 1]], 0.5)],
    merged: withGoogle(mergeProjects(projects.slice(0, 4), codex), scaleProject(projects[3], 0.6, [['gemini-3-pro', 0.7], ['gemini-3-flash', 0.3]], 0.5)).concat(projects.slice(4))
  };
}

const SESSIONS = [
  ['Fix checkout total rounding', 'web-storefront', 'Active', 'now', true, 'busy'],
  ['Add retry to payments webhook', 'payments-api', 'Today', '2h', false, ''],
  ['Dark mode for the settings screen', 'mobile-app', 'Today', '3h', false, ''],
  ['Write the migration guide', 'docs-site', 'Today', '5h', false, ''],
  ['Speed up the nightly import', 'data-pipeline', 'Yesterday', '26h', false, ''],
  ['Token naming cleanup', 'design-system', 'Yesterday', '28h', false, ''],
  ['Why do refunds double count?', 'payments-api', 'Yesterday', '31h', false, ''],
  ['Product page image gallery', 'web-storefront', 'Earlier', '3d', false, ''],
  ['Push notification permissions', 'mobile-app', 'Earlier', '4d', false, ''],
  ['Search results ranking', 'web-storefront', 'Earlier', '5d', false, ''],
  ['Add a changelog page', 'docs-site', 'Earlier', '6d', false, '']
];

function sessions() {
  return SESSIONS.map(([title, project, group, age, active, status], i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, title, cwd: `C:/work/${project}`, project, active, status, age, group
  }));
}

function local() {
  const m = (id, quantization, sizeBytes, state, maxOnGpuLabel) => ({ id, quantization, sizeBytes, state, maxContextLabel: '262k', maxOnGpuLabel, estimated: true });
  return {
    engine: 'lmstudio', model: '', enabled: false,
    gpu: { name: 'NVIDIA GeForce RTX 4080', totalMiB: 16376, usedMiB: 4900, freeMiB: 11476 },
    engines: [{ engine: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', running: true }, { engine: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434', running: false }],
    models: [
      m('qwen/qwen3-4b-2507', 'Q4_K_M', 2.5e9, 'loaded', '90k'),
      m('qwen/qwen3.5-9b', 'Q8_0', 10.4e9, 'idle', '41k'),
      m('google/gemma-4-12b-qat', 'Q4_0', 7.2e9, 'idle', '10k'),
      m('meta/llama-3.3-70b', 'Q4_K_M', 42e9, 'idle', 'too big')
    ]
  };
}

const { parseAdvice } = require('../src/advice');
const ex = (task, a, b, basis) => ({ task, withoutAI: a, withAI: b, basis });
const REPORTS = {
  'web-storefront': {
    summary: 'Checkout and product pages: fixed rounding in order totals, rebuilt the image gallery and tuned search ranking.',
    usedFor: ['bug fixes', 'features'],
    examples: [ex('Find and fix the rounding bug in order totals', '~3 h', '~25 min', 'Traced through three services.'), ex('Rebuild the product image gallery', '~1 day', '~2 h', 'New component with lazy loading.'), ex('Tune search result ranking', '~4 h', '~50 min', 'Compared old and new orderings.')],
    didntWork: ['The first gallery attempt broke on small screens and was redone.'],
    nextMonth: ['Add tests around totals', 'Try Claude for the accessibility pass'],
    promptNote: 'Clear goals, with the failing order number and expected total given up front.'
  },
  'payments-api': {
    summary: 'Hardened the webhook handler with retries and explained a refund double count that turned out to be a reporting bug.',
    usedFor: ['bug fixes', 'code review'],
    examples: [ex('Add retries with backoff to the webhook handler', '~5 h', '~1 h', 'Wrote the handler and its tests.'), ex('Explain why refunds were counted twice', '~2 h', '~20 min', 'Read the ledger code.'), ex('Review the idempotency key change', '~90 min', '~15 min', 'Checked edge cases.')],
    didntWork: [],
    nextMonth: ['Load test the retry path', 'Document the webhook contract'],
    promptNote: 'Short follow-ups; the same refund question was asked three times with new wording.'
  },
  'mobile-app': {
    summary: 'Dark mode for settings and a fix for the notification permission prompt on first launch.',
    usedFor: ['features'],
    examples: [ex('Dark mode for the settings screen', '~1 day', '~3 h', 'Tokens plus screen audit.'), ex('Fix the permission prompt timing', '~2 h', '~30 min', 'Moved the request after onboarding.'), ex('Write release notes', '~45 min', '~8 min', 'From the merged pull requests.')],
    didntWork: ['Snapshot tests needed manual updates.'],
    nextMonth: ['Dark mode for the remaining screens', 'Automate release notes']
  },
  'docs-site': {
    summary: 'Wrote the migration guide and added a changelog page.',
    usedFor: ['documentation'],
    examples: [ex('Draft the migration guide', '~1 day', '~2 h', 'From the code diff.'), ex('Add a changelog page', '~2 h', '~25 min', 'Generated from tags.'), ex('Fix broken links', '~1 h', '~10 min', 'Link checker output.')],
    didntWork: [],
    nextMonth: ['Add a search box', 'Review the guide with users']
  },
  'data-pipeline': {
    summary: 'Cut the nightly import time by batching writes and fixed two failing jobs.',
    usedFor: ['bug fixes', 'research'],
    examples: [ex('Batch the nightly import writes', '~1 day', '~3 h', 'Profiled first.'), ex('Fix the failing schema job', '~2 h', '~20 min', 'Found a renamed column.'), ex('Compare queue options', '~3 h', '~40 min', 'Summarised trade-offs.')],
    didntWork: ['The first batching size was too large for the database.'],
    nextMonth: ['Add an alert for slow imports']
  },
  'design-system': {
    summary: 'Renamed design tokens and updated the components that used the old names.',
    usedFor: ['features'],
    examples: [ex('Rename tokens across the library', '~6 h', '~1 h', 'Codemod plus review.'), ex('Update component docs', '~2 h', '~30 min', 'Regenerated examples.'), ex('Check contrast of new colours', '~1 h', '~10 min', 'Scripted the check.')],
    didntWork: [],
    nextMonth: ['Publish the token package']
  }
};

const OVERVIEW = {
  summary: 'Most effort went to the storefront and payments API: checkout fixes, webhook retries and a faster nightly import.',
  goal: 'Make checkout and payments reliable while moving the mobile app and docs forward.',
  achievement: 'Shipped the rounding fix, webhook retries, dark mode and the migration guide, saving about 50 h (estimate).',
  advice: parseAdvice({
    strength: { text: 'You state the goal and the failing case first, so the first answer is usually usable.', evidence: 'web-storefront: the order number and expected total came before the request.' },
    watch: { text: 'Some requests are very short and get repeated with new wording until the answer fits.', evidence: 'payments-api: the same refund question was asked three times.', topic: 'context' },
    habit: { text: 'Add one line on what you already tried and what the answer is for before the question.', topic: 'context' }
  }, { prompts: 133 })
};

// A week of invented plan readings for the Metrics trend: weekday work blocks, each inside its own five-hour
// window, and a weekly window that resets 3 d 11 h from `t`. The last reading matches the live gauges in
// build-preview.js (16% and 28%), so the burn rate and the trend agree with them.
function planHistory(t) {
  const H = 3600e3, STEP = 5 * 60e3, rand = rng(11);
  const weekReset = Math.floor(t / 1000) + 300000;
  const weekStart = weekReset - 168 * 3600;
  // [hours ago the block began, hours worked, five-hour peak in %]
  const blocks = [[156, 3.5, 48], [147, 3.5, 36], [132, 3.5, 62], [123, 3.5, 41], [60, 3.5, 55], [51, 3, 38], [36, 3.5, 66], [27, 3, 44], [12, 3.5, 58], [3, 3, 16]];
  const out = [];
  for (const [ago, hours, peak] of blocks) {
    const start = t - ago * H;
    const end = Math.min(start + hours * H, t - 90000);
    const sr = Math.floor((start + 5 * H) / 1000);
    let s = 0, ts = start;
    for (; ts < end; ts += STEP) {
      const p = (ts - start) / (end - start);
      s = Math.max(s, Math.round(peak * (1 - Math.pow(1 - p, 1.7)) + (rand() - 0.5) * 2));
      out.push({ t: Math.round(ts), s: Math.min(peak, s), sr });
    }
    out.push({ t: Math.round(end), s: peak, sr });
  }
  // The weekly gauge only grows inside its window: sum the five-hour gains, then scale each window to its end value.
  const windows = new Map();
  let prevS = 0, prevWindow = null, acc = 0;
  for (const pt of out) {
    pt.wr = pt.t / 1000 < weekStart ? weekStart : weekReset;
    if (pt.wr !== prevWindow) { prevWindow = pt.wr; acc = 0; prevS = 0; }
    acc += pt.s >= prevS ? pt.s - prevS : pt.s;
    prevS = pt.s;
    pt.raw = acc;
    windows.set(pt.wr, Math.max(windows.get(pt.wr) || 0, acc));
  }
  const ends = new Map([[weekStart, { base: 22, end: 58 }], [weekReset, { base: 0, end: 28 }]]);
  for (const pt of out) {
    const { base, end } = ends.get(pt.wr);
    pt.w = Math.round(base + pt.raw * (end - base) / windows.get(pt.wr));
    delete pt.raw;
  }
  return out;
}

function demo(now = new Date()) {
  const { projects, days } = projectsAndDays(now);
  return { projects, days, sessions: sessions(), local: local(), reports: REPORTS, overview: OVERVIEW, user: 'alex.m', dayKey };
}

const sampleProjects = [
  ['Storefront', 'Corrected checkout totals for mixed discounts and rebuilt the image gallery for mobile.',
    ['The first gallery patch passed desktop checks and broke swipe navigation on mobile.'], ['Capture mobile viewport expectations before asking for UI changes.'],
    [
      ['Bug fixes', 'Correct checkout rounding', 'Added fixtures for mixed discounts and compared receipt totals with the ledger.', 240, 55, 'verified', 'Receipt fixtures and ledger comparison passed.'],
      ['Features', 'Rebuild the product gallery', 'Reused existing image loading and kept keyboard focus on the selected thumbnail.', 360, 110, 'verified', 'Keyboard and mobile swipe checks passed.'],
      ['Tests', 'Cover stacked discounts', 'Added cases for free shipping, percentage discounts and a zero balance.', 75, 25, 'recorded', 'Work log records three new cases.']
    ], ['Correct rounding for mixed discounts', 'Keep thumbnail focus when navigating', 'Add stacked discount fixtures', 'Preserve mobile gallery swipe', 'Handle missing product thumbnails', 'Update checkout copy']],
  ['Payments API', 'Added bounded retry behavior and traced a refund mismatch to the report query.',
    ['The first retry proposal ignored duplicate events, which added a review pass.'], ['Provide replay and idempotency constraints in the first request.'],
    [
      ['Features', 'Add bounded webhook retries', 'Implemented backoff for transient errors and preserved the existing idempotency keys.', 360, 90, 'verified', 'Replay and duplicate-event tests passed.'],
      ['Bug fixes', 'Correct duplicate refund totals', 'Traced the reporting join and checked it against two synthetic ledger entries.', 140, 40, 'recorded', 'Work log records the corrected query.'],
      ['Code review', 'Review idempotency keys', 'Walked through delayed and repeated events and added a review note for each.', null, null, 'recorded', 'Review notes list the edge cases.']
    ], ['Bound webhook retry attempts', 'Retain idempotency keys across retries', 'Correct refund query join', 'Add duplicate event replay test', 'Document transient error codes', 'Add retry counters']],
  ['Mobile App', 'Released dark settings screens and moved permission requests until after onboarding.',
    ['Generated snapshots missed the first-launch state and needed another device run.'], ['Pair a first-launch recording with each permission change.'],
    [
      ['Features', 'Ship dark mode for settings', 'Applied semantic tokens across settings and corrected three low-contrast controls.', 300, 105, 'recorded', 'Work log records the settings release.'],
      ['Bug fixes', 'Move the permission request', 'Delayed the notification request until the user completed onboarding.', 95, 30, 'verified', 'First-launch smoke test passed.'],
      ['Documentation', 'Draft mobile release notes', 'Grouped merged changes into short descriptions for the release checklist.', null, null, 'recorded', 'Release checklist contains the draft.']
    ], ['Apply settings theme tokens', 'Defer notifications until onboarding', 'Keep permission state on restart', 'Add first-launch smoke test', 'Update mobile release notes', 'Fix settings divider contrast']],
  ['Docs Site', 'Wrote an upgrade guide and added a changelog page with links to prior releases.',
    [], ['Ask a teammate to follow the guide on a clean install.'],
    [
      ['Documentation', 'Write the migration guide', 'Turned breaking changes into steps and tried them on a fresh sample workspace.', 240, 75, 'verified', 'Fresh-workspace migration check passed.'],
      ['Documentation', 'Draft the changelog page', 'Summarized release notes and linked changes to the matching version.', 100, 30, 'recorded', 'Work log records the changelog draft.'],
      ['Tests', 'Check guide links', 'Ran link checks across the guide and corrected moved reference pages.', null, null, 'verified', 'Link check passed.']
    ], ['Write version upgrade steps', 'Add changelog archive', 'Fix guide reference links', 'Add clean-install example', 'Group archived release notes', 'Update docs table of contents']],
  ['Data Pipeline', 'Reduced nightly import time by batching writes and added a guard for missing columns.',
    ['The first batch size exceeded the staging memory budget and had to be reduced.'], ['Set memory and run-time limits before asking for import changes.'],
    [
      ['Features', 'Batch nightly import writes', 'Used staging profiles to choose a batch size below the memory limit.', 480, 150, 'verified', 'Staging import met run-time and memory targets.'],
      ['Bug fixes', 'Handle a renamed source column', 'Returned a clear error when the import schema could not map a renamed field.', 100, 35, 'recorded', 'Work log notes the new schema check.'],
      ['Research', 'Compare queue options', 'Compared retry and ordering guarantees for two job queues before choosing a prototype.', 150, 65, 'estimated', 'Comparison notes recorded. Both times are AI estimates.']
    ], ['Batch writes for nightly imports', 'Add schema mismatch diagnostics', 'Track staging import duration', 'Pin fixture memory ceiling', 'Compare job queue behavior', 'Refresh import test data']],
  ['Design System', 'Migrated components to semantic color tokens and checked the updated palette.',
    [], ['Run the contrast check before opening component reviews.'],
    [
      ['Features', 'Migrate semantic color tokens', 'Replaced color aliases with semantic tokens and kept a temporary compatibility map.', 300, 90, 'verified', 'Component and contrast checks passed.'],
      ['Code review', 'Audit palette contrast', 'Checked text, controls and status labels against light and dark surfaces.', 100, 30, 'recorded', 'Review notes list the checked pairs.'],
      ['Other', 'Sort component feedback', 'Grouped test feedback into follow-up issues for each affected component.', null, null, 'recorded', 'Issue tracker contains the grouped feedback.']
    ], ['Replace legacy color aliases', 'Keep compatibility token map', 'Check status label contrast', 'Group component feedback', 'Update button examples', 'Document token lifecycle']]
];

function onePageDemo() {
  const now = new Date(2026, 10, 30, 12);
  const data = demo(now);
  return {
    now,
    user: 'Alex Morgan',
    projects: sampleProjects.map(([name, summary, didntWork, nextMonth, examples, commits], index) => ({
      ...data.projects[index],
      name,
      daily: Object.fromEntries(Object.entries(data.projects[index].daily).filter(([day]) => {
        const weekday = new Date(day + 'T12:00:00').getDay();
        return weekday > 0 && weekday < 6;
      })),
      report: {
        summary, didntWork, nextMonth,
        examples: examples.map(([category, task, detail, without, withAI, status, basis]) =>
          ({ category, task, detail, without, withAI, status, basis }))
      },
      git: {
        count: commits.length,
        repositories: [{ name, commits: commits.map((subject, i) => ({ subject, date: 27 - i * 3 })) }]
      }
    }))
  };
}

function marketplaceReport() {
  const { buildData } = require('../src/render');
  const { now, projects, user } = onePageDemo();
  const duration = (minutes) => minutes === null ? '' : Number((minutes / 60).toFixed(2)) + ' h';
  const reports = Object.fromEntries(projects.map(({ name, report }) => [name, {
    ...report,
    usedFor: report.examples.map(({ category }) => category),
    examples: report.examples.map(({ category, task, detail, without, withAI, status, basis }) => ({
      task, detail, basis, status: status === 'estimated' ? 'recorded' : status,
      withoutAI: duration(without), withAI: duration(withAI),
      ...(without !== null && { timeSource: status === 'estimated' || category === 'Features' && name === 'Payments API' ? 'estimated' : 'reported' })
    }))
  }]));
  const data = buildData({
    month: '2026-11', now, user, reports,
    scan: { projects: projects.map(({ git, ...project }) => ({
      ...project, git: { ...git, repositories: git.repositories.map((repo) => ({
        ...repo,
        commits: repo.commits.map(({ subject, date }, i) => ({
          subject, at: '2026-11-' + date + 'T12:00:00Z', hash: i.toString(16).padStart(40, 'a')
        }))
      })) }
    })) },
    overview: {
      ...OVERVIEW,
      summary: 'Improved checkout, webhook retries, and the nightly import.',
      goal: 'Make recurring delivery paths more reliable.',
      achievement: 'Shipped checkout, retry, and import changes with repeatable checks.',
      didntWork: ['The first gallery patch broke mobile swipe.', 'The first retry proposal missed duplicate events.'],
      nextMonth: ['Add mobile acceptance checks up front.', 'Test retries against replayed events.'],
      interaction: 'I start with a failing case and ask for a rerun when the result misses an edge case.',
      advice: parseAdvice({
        strength: { text: 'You give the failing case and the expected result up front.', evidence: 'Storefront prompts specify the expected receipt total.' },
        watch: { text: 'You sometimes ask for a fix before naming the check it must pass.', evidence: 'In Payments API, the replay check appears in a follow-up prompt.', topic: 'verification' },
        habit: { text: 'Name the replay check before asking for a change.', topic: 'verification' }
      }, { prompts: 133 })
    }
  });
  return { ...data, previousMonth: { label: 'October 2026', saved: 29 } };
}

module.exports = { sourceProjects, demo, planHistory, onePageDemo, marketplaceReport };
