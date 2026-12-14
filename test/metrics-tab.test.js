'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const win = {};
new Function('window', fs.readFileSync(path.join(__dirname, '..', 'template', 'panel', 'metrics.js'), 'utf8'))(win);
const M = win.ClaudeReportMetrics;

const days = [];
for (let i = 1; i <= 30; i++) days.push('2026-11-' + String(i).padStart(2, '0'));
function proj(name, k) {
  const hours = new Array(24).fill(0); hours[10] = 5 * k;
  return {
    name, tokens: 1000 * k, sessions: 2, prompts: 9,
    t: { input: 100 * k, output: 777 * k, cacheRead: 5000 * k, cacheCreate: 300 * k, turns: 40 * k },
    daily: { '2026-11-02': 1234 * k }, dailyTurns: { '2026-11-02': 3 * k },
    tools: { Bash: { calls: 50 * k, fails: 10 * k }, mcp__srv__search: { calls: 7 * k, fails: 0 } },
    models: { 'claude-opus-x': 4000 * k }, hours,
    cache: { cold: 2 * k, rebuilt: 900 * k, afterIdle: k, starts: 3 },
  };
}
const hist = [];
for (let i = 0; i < 10; i++) hist.push({ t: 1e12 + i * 600000, s: 10 + i, w: 20 + i / 2 });
const D = { openProject: 'alpha', days, windowDays: 30, live: null, history: hist, now: hist.at(-1).t, projects: [proj('alpha', 1), proj('beta', 2)] };

test('renders every section label and the footnote', () => {
  const html = M.render(D, { openOnly: false });
  ['Plan usage', 'Burn rate', 'Trend', '5-hour limit', 'Tokens', 'Only the open project', 'Cache efficiency', 'Tools',
    'When you work', 'By model', 'By project', 'Counted locally'].forEach((s) =>
    assert.ok(html.includes(s), s));
  assert.ok(html.includes('busiest at 10h'));
  assert.ok(html.includes('var(--c'));
  assert.ok(html.includes('>search<') && !html.includes('mcp__'));
});

test('renderPlan draws the plan section alone, the same as at the top of the full page', () => {
  const plan = M.renderPlan({ live: null, history: hist, now: hist.at(-1).t });
  ['Plan usage', 'Burn rate', 'Trend', '5-hour limit'].forEach((s) => assert.ok(plan.includes(s), s));
  assert.ok(!plan.includes('Tokens'));
  assert.ok(M.render(D, { openOnly: false }).startsWith(plan));
  assert.ok(!M.render({ ...D, showUsageTrend: false }).includes('Plan usage'));
});

test('openOnly drops the other project', () => {
  const all = M.render(D, { openOnly: false });
  const one = M.render(D, { openOnly: true });
  assert.ok(all.includes('>beta<'));
  assert.ok(!one.includes('>beta<'));
  assert.ok(one.includes('>alpha<'));
  assert.ok(all.includes('>18.5k<') && !one.includes('>18.5k<'));
  assert.ok(one.includes('>ON<'));
  const none = M.render(Object.assign({}, D, { openProject: null }), { openOnly: true });
  assert.ok(none.includes('>beta<') && none.includes('data-off') && none.includes('>OFF<'));
  assert.match(one, /1 other project hidden/);
});

test('plan usage shows the current percentage and reset countdown without extrapolating from seconds of data', () => {
  const hour = 3600000, now = 1e12, reset = (now + 2 * hour) / 1000;
  const live = { fiveHour: { pct: 1, resetsAt: reset, seenAt: now } };
  const short = [{ t: now - 5315, s: 0, sr: reset }];
  const html = M.render({ now, live, history: short });
  assert.match(html, />1%<.*Resets in 2h 0m · /);
  assert.match(html, /Available after a short period of activity/);
  assert.doesNotMatch(html, /%\/h|Full in/);
  const enough = [{ t: now - hour / 2, s: 0, sSource: 'control' }, ...short];
  const forecast = M.render({ now, live, history: enough });
  assert.match(forecast, /\+2\.0%\/h/);
  assert.match(forecast, /Resets before full/);
  assert.match(forecast, /Includes Claude Control/);
});

test('gauges and bar rows stack: label and figure on one line, the bar below, details last', () => {
  const now = new Date(2026, 10, 24, 9, 0).getTime();
  const live = {
    fiveHour: { pct: 68, resetsAt: (now + 90 * 60000) / 1000, seenAt: now },
    sevenDay: { pct: 12, resetsAt: (now + 3 * 86400e3) / 1000, seenAt: now },
  };
  const html = M.render({ ...D, now, live, history: [] });
  assert.match(html, /<div class="plan-head"><span>5-hour session<\/span><strong[^>]*>68%<\/strong><\/div><span class="plan-track"/);
  assert.match(html, /Resets in 1h 30m · \d/, 'a reset later today shows only the time');
  const weekday = new Date(now + 3 * 86400e3).toLocaleDateString([], { weekday: 'short' });
  assert.ok(html.includes('Resets in 3d 0h · ' + weekday + ' '), 'a later reset names the day, kept on one line with its time');
  assert.match(html, /<span class="hlbl" title="Bash">Bash<\/span><span class="hval">\d+<\/span><span class="herr bad">20% failed<\/span><\/div><span class="hbar">/);
  assert.match(M.render({ ...D, now, live: {}, history: [] }), /<span>Weekly<\/span><\/div><div class="plan-sub">Waiting for reading/);
});

test('project names are escaped', () => {
  const html = M.render({ projects: [proj('<script>alert(1)</script>', 1)] }, {});
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('does not throw on empty or sparse data', () => {
  assert.strictEqual(typeof M.render({}, {}), 'string');
  assert.strictEqual(typeof M.render(undefined, undefined), 'string');
  assert.strictEqual(typeof M.render({ days, projects: [{ name: 'x' }, {}, null] }, { openOnly: true }), 'string');
});

test('plan trends use wall-clock ranges and break at provider resets', () => {
  const hour = 3600000, now = 1e12;
  const history = [
    { t: now - 30 * hour, s: 99, w: 23 },
    { t: now - 5 * hour, s: 61, sr: (now - 4 * hour) / 1000 },
    { t: now - 3 * hour, s: 14, sr: (now + hour) / 1000 }
  ];
  const html = M.render({ now, history });
  assert.match(html, /5-hour limit · last 24 hours/);
  assert.match(html, /Weekly limit · last 7 days/);
  assert.match(html, /class="spark-reset"/);
  assert.match(html, /d="M197\.2 17\.3M217\.5 33\.2"/);
  assert.match(html, />14%<.*>23%<.*7 days ago/);
  assert.doesNotMatch(M.render({ now, history, showUsageTrend: false }), /Claude plan/);
});

test('bind reports the toggled value', () => {
  const clicks = [];
  const root = { addEventListener: (t, f) => { if (t === 'click') clicks.push(f); } };
  let got; M.bind(root, { openOnly: false }, (s) => { got = s; });
  clicks[0]({ target: { closest: () => ({ disabled: false }) } });
  assert.deepStrictEqual(got, { openOnly: true });
});

test('the item lists cap and fold the rest behind a tiny arrow in a scrollable body', () => {
  const many = [];
  for (let i = 0; i < 8; i++) many.push(proj('big' + i, i + 1));
  const html = M.render({ ...D, projects: many, days: [] }, { openOnly: false });
  assert.match(html, /class="hmore-t"/);
  assert.ok(html.includes('hmore-body'));
  assert.ok((html.match(/class="hrow"/g) || []).length >= 5);
});

test('the more arrow toggles the section class and the arrow direction', () => {
  const toggles = [];
  const clicks = [];
  const root = { addEventListener: (t, f) => { if (t === 'click') clicks.push(f); } };
  M.bind(root, { openOnly: false });
  const arrow = { textContent: '▾' }, label = { textContent: '51 more' };
  const section = { classList: { toggle: (c) => { toggles.push(c); }, contains: () => false } };
  const button = {
    closest: (sel) => (sel === '[data-hmore]' ? button : sel === '.hrows' ? section : null),
    querySelector: (sel) => (sel === '.hmore-arrow' ? arrow : sel === '.hmore-n' ? label : null),
    getAttribute: (name) => (name === 'data-hmore' ? '51 more' : null),
  };
  clicks[clicks.length - 1]({ target: button });
  assert.deepStrictEqual(toggles, ['hrows-expanded']);
  assert.strictEqual(arrow.textContent, '▾');
  assert.strictEqual(label.textContent, '51 more');
  section.classList.contains = () => true;
  clicks[clicks.length - 1]({ target: button });
  assert.strictEqual(arrow.textContent, '▴');
  assert.strictEqual(label.textContent, 'Show less');
});

test('each folded list sits in its own .hrows wrapper with the arrow and the body inside it', () => {
  const html = M.render({ ...D, projects: Array.from({ length: 8 }, (_, i) => proj('p' + i, i + 1)), days: [] }, {});
  const folded = (html.match(/<div class="hrows" data-list="m-[a-z]+"><div class="hrows-list">(?:(?!<div class="scope)[\s\S])*?class="hmore-body"(?:(?!<div class="scope)[\s\S])*?data-hmore/g) || []);
  assert.ok(folded.length >= 1, 'the arrow and its body share one .hrows wrapper');
  assert.doesNotMatch(html, /class="scope hrows"/);
  const open = M.render({ ...D, projects: Array.from({ length: 8 }, (_, i) => proj('p' + i, i + 1)), days: [] }, { more: { 'm-projects': true } });
  assert.match(open, /<div class="hrows hrows-expanded" data-list="m-projects">/, 'a remembered open list is drawn open');
  assert.match(open, /data-key="m-projects" aria-expanded="true"><span class="hmore-arrow">▴<\/span> <span class="hmore-n">Show less/);
  assert.match(html, /<div class="hmore-body">(?:(?!hmore-t)[\s\S])*?title="p0"[\s\S]*?<span class="hmore-n">3 more<\/span>/, 'By project keeps every project, folding past five');
});

test('the trend line is colored by height, and the latest dot is valid SVG', () => {
  const html = M.renderPlan({ history: hist, now: hist.at(-1).t });
  assert.match(html, /<linearGradient id="spark-g-s" gradientUnits="userSpaceOnUse" x1="0" y1="38\.0" x2="0" y2="4\.0">/);
  assert.match(html, /<circle cx="[\d.]+" cy="[\d.]+" r="2\.3"/);
});

test('an early refill is marked like a reset, and both windows refilling adds the refresh note', () => {
  const hour = 3600000, now = 1e12, later = (now + 3 * hour) / 1000;
  const history = [
    { t: now - 3 * hour, s: 100, sr: later, w: 60, wr: later + 86400 },
    { t: now - 2 * hour, s: 0, sr: later, w: 10, wr: later + 86400 },
    { t: now - hour, s: 90, sr: later, w: 14, wr: later + 86400 },
  ];
  const html = M.renderPlan({ now, history });
  assert.strictEqual((html.match(/class="spark-reset spark-refill"/g) || []).length, 2);
  assert.match(html, /Refilled without a scheduled reset/);
  assert.match(html, /the weekly was probably refreshed/);
  const onlySession = history.map((p) => ({ ...p, w: 20 }));
  assert.doesNotMatch(M.renderPlan({ now, history: onlySession }), /probably refreshed/);
  const scheduled = [{ t: now - 3 * hour, s: 95, sr: (now - 2.5 * hour) / 1000 }, { t: now - 2 * hour, s: 3, sr: later }];
  assert.doesNotMatch(M.renderPlan({ now, history: scheduled }), /spark-refill/, 'a drop after the scheduled reset is a normal reset');
});

test('a source with turns but no tokens shows turns, not zero token views', () => {
  const p = { ...proj('cursor', 1), t: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, turns: 12 }, daily: {}, models: {}, cache: {} };
  const html = M.render({ ...D, projects: [p] }, { openOnly: false });
  assert.ok(!html.includes('Cache efficiency') && !html.includes('generated') && !html.includes('By model'));
  assert.ok(html.includes('· turns') && html.includes('By project') && html.includes('>12<'));
});

test('cache ratio ignores projects without cache data', () => {
  const noCache = { ...proj('cur', 1), t: { input: 100000, output: 0, cacheRead: 0, cacheCreate: 0, turns: 5 } };
  const withCache = { ...proj('cc', 1), t: { input: 0, output: 0, cacheRead: 900, cacheCreate: 100, turns: 5 } };
  assert.ok(M.render({ ...D, projects: [noCache, withCache] }, {}).includes('90%'));
});

test('the open-project switch works from the keyboard', () => {
  const l = {}; let got = null, prevented = false;
  M.bind({ addEventListener: (t, f) => { l[t] = f; } }, { openOnly: false }, (s) => { got = s; });
  const target = { closest: () => ({ getAttribute: () => null }) };
  l.keydown({ key: ' ', target, preventDefault: () => { prevented = true; } });
  assert.deepStrictEqual(got, { openOnly: true });
  assert.ok(prevented);
});

test('Plan usage card renders 2 providers, current session, folded earlier windows, weekly summary, and hides when empty', () => {
  const emptyBase = { live: null, history: hist, now: hist.at(-1).t };
  assert.doesNotMatch(M.renderPlan(emptyBase), /5-hour limit · what used it/);
  assert.doesNotMatch(M.renderPlan({ ...emptyBase, planUsage: { providers: [] } }), /5-hour limit · what used it/);
  assert.doesNotMatch(M.renderPlan({
    ...emptyBase,
    planUsage: { providers: [{ provider: 'claude', label: 'Claude', current: null, earlier: [], week: null }] }
  }), /5-hour limit · what used it/);

  const now = new Date(2026, 10, 30, 12, 0).getTime(); // Mon 30 Nov 2026
  const sec = (y, m, d, h, min) => Math.floor(new Date(y, m, d, h, min).getTime() / 1000);
  const olderStart = new Date(2026, 10, 26, 10, 0);
  const expectedOlderDay = olderStart.toLocaleDateString([], { weekday: 'short' }) + ' 26 ' + olderStart.toLocaleDateString([], { month: 'short' });
  const weekReset = sec(2026, 11, 3, 9, 0);
  const expectedWeekDay = new Date(weekReset * 1000).toLocaleDateString([], { weekday: 'short' });

  const planUsage = {
    providers: [
      {
        provider: 'claude',
        label: 'Claude',
        current: {
          start: sec(2026, 10, 30, 9, 0),
          resetsAt: sec(2026, 10, 30, 14, 0),
          startPct: 12,
          endPct: 47,
          deltaPct: 35,
          projects: [
            { name: 'Alpha', chats: 3, attributed: 21, estimated: [18, 24] },
            { name: '<Beta>', chats: 1, attributed: 0, estimated: [2, 4] },
            { name: 'Other', chats: 2, attributed: 2, estimated: [1, 3] }
          ],
          reportRuns: 4,
          notSeen: 8
        },
        earlier: [
          {
            start: sec(2026, 10, 30, 4, 0),
            resetsAt: sec(2026, 10, 30, 9, 0),
            startPct: 0,
            endPct: 15,
            deltaPct: 15,
            projects: [{ name: '2026-folder', chats: 2, attributed: 15, estimated: [12, 18] }],
            reportRuns: 0,
            notSeen: 0
          },
          {
            start: sec(2026, 10, 29, 18, 0),
            resetsAt: sec(2026, 10, 29, 23, 0),
            startPct: 5,
            endPct: 20,
            deltaPct: 15,
            projects: [{ name: 'Alpha', chats: 1, attributed: 15, estimated: [12, 18] }],
            reportRuns: null,
            notSeen: null
          },
          {
            start: sec(2026, 10, 26, 10, 0),
            resetsAt: sec(2026, 10, 26, 15, 0),
            startPct: 10,
            endPct: 30,
            deltaPct: 20,
            projects: [{ name: 'Alpha', chats: 2, attributed: 20, estimated: [16, 22] }],
            reportRuns: 0,
            notSeen: 0
          }
        ],
        week: { startPct: 23, endPct: 41, deltaPct: 18, resetsAt: weekReset }
      },
      {
        provider: 'codex',
        label: 'Codex',
        current: {
          start: sec(2026, 10, 30, 10, 0),
          resetsAt: sec(2026, 10, 30, 15, 0),
          startPct: 5,
          endPct: 18,
          deltaPct: 13,
          projects: [{ name: '2026-folder', chats: 1, attributed: 13, estimated: [10, 15] }],
          reportRuns: 0,
          notSeen: 0
        },
        earlier: [],
        week: null
      }
    ]
  };

  const html = M.render({ ...D, now, planUsage }, { openOnly: false });
  assert.match(html, /<div class="scope" title="Claude and Codex limit usage in 5-hour windows \(claude\.ai calls this your current session\)\. Chats are listed in the Sessions tab\."><span class="dot"><\/span>5-hour limit · what used it<\/div>/);
  assert.doesNotMatch(html, /12 recent/);
  assert.match(html, /class="plan-panel plan-usage"/);
  assert.match(html, /<div class="pw-provider">Claude<\/div>/);
  assert.match(html, /<div class="pw-provider">Codex<\/div>/);
  assert.match(html, /Current session · resets 14:00<\/span><strong>12% → 47%<\/strong>/);
  assert.match(html, /class="pw-session" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="47" aria-label="Current session usage 47%"><span style="width:47%"><\/span><\/div>/);
  assert.match(html, /class="pw-bar"[\s\S]*class="pw-seg"[^>]*title="Alpha: 21%"/);
  assert.match(html, /background:var\(--other\)/);
  assert.match(html, /class="pw-seg pw-report"[^>]*title="Report runs: 4%"/);
  assert.match(html, /class="pw-seg pw-unexplained"[^>]*title="Not seen on this computer: 8%"/);
  assert.match(html, /class="pw-legend"[\s\S]*Alpha 21% \(3 chats\)[\s\S]*&lt;Beta&gt; ≈2–4% \(1 chat\)[\s\S]*Other 2% \(2 chats\)[\s\S]*Report runs 4%[\s\S]*Not seen on this computer 8%/);
  assert.match(html, /<details class="pw-earlier"><summary>Earlier \(3\)<\/summary>/);
  assert.match(html, /Today 04:00–09:00/);
  assert.match(html, /Yesterday 18:00–23:00/);
  assert.ok(html.includes(expectedOlderDay + ' 10:00–15:00'));
  assert.ok(html.includes('This week · 23% → 41% · resets ' + expectedWeekDay + ' 09:00'));
  assert.match(html, /Plan % counts all use of your account, including claude\.ai and other devices\./);
  assert.ok(!html.includes('<Beta>'), 'project names in Plan usage are escaped');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no inline event handlers');
  assert.doesNotMatch(html, /sess-1|sess-2/);
});

test('Plan usage no measured change shows explicit empty attribution without inventing progress', () => {
  const now = new Date(2026, 10, 30, 12, 0).getTime();
  const html = M.renderPlan({
    live: null,
    history: [],
    now,
    planUsage: {
      providers: [{
        provider: 'claude',
        label: 'Claude',
        current: {
          startPct: 68,
          endPct: 68,
          deltaPct: 0,
          projects: [{ name: 'Alpha', chats: 1, attributed: 0, estimated: [61, 131] }],
          reportRuns: null,
          notSeen: null
        },
        earlier: [],
        week: null
      }]
    }
  });
  assert.match(html, /68% → 68%/);
  assert.match(html, /class="pw-bar pw-empty"/);
  assert.match(html, /No measured change/);
  assert.doesNotMatch(html, /class="pw-seg"/);
  assert.match(html, /Alpha ≈61–131% \(1 chat\)/);
});

test('Plan usage card hides provider heading when only one provider has data and never shows bare session ids', () => {
  const now = new Date(2026, 10, 30, 12, 0).getTime();
  const sec = (y, m, d, h, min) => Math.floor(new Date(y, m, d, h, min).getTime() / 1000);
  const single = {
    providers: [
      {
        provider: 'claude',
        label: 'Claude',
        current: {
          start: sec(2026, 10, 30, 9, 0),
          resetsAt: sec(2026, 10, 30, 14, 0),
          startPct: 2,
          endPct: 10,
          deltaPct: 8,
          projects: [{ id: 'bare-session-id-999', name: 'Alpha', chats: 2, attributed: 8, estimated: [6, 10] }],
          reportRuns: 0,
          notSeen: 0
        },
        earlier: [],
        week: null
      },
      { provider: 'codex', label: 'Codex', current: null, earlier: [], week: null }
    ]
  };
  const html = M.renderPlan({ live: null, history: hist, now, planUsage: single });
  assert.match(html, /5-hour limit · what used it/);
  assert.doesNotMatch(html, /class="pw-provider"/);
  assert.doesNotMatch(html, /bare-session-id-999/);
  assert.match(html, /Alpha 8% \(2 chats\)/);
});

const digestDays = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'];
const digestHours = new Array(24).fill(0); digestHours[10] = 12; digestHours[14] = 5;
const digest = {
  days: digestDays,
  sessions: 61, prompts: 400, turns: 500, messages: 900,
  tokens: { input: 9400000, output: 2500000, cacheRead: 558000000, cacheCreate: 0, total: 570000000 },
  edits: 5502, activeDays: 4, spanHours: 45.2,
  daily: digestDays.map((day) => ({ day, tokens: day === '2026-12-03' ? 570000000 : 0, prompts: day === '2026-12-03' ? 400 : 0, turns: day === '2026-12-03' ? 500 : 0 })),
  hours: digestHours,
  models: [{ model: 'sonnet-4-5', tokens: 500000000, source: 'claude' }, { model: 'gpt-5', tokens: 70000000, source: 'codex' }, { model: 'mystery', tokens: 1000, source: null }],
  apiValue: { value: 375.4, coverage: 0.9 },
  bySource: [{ id: 'claude', label: 'Claude', tokens: 500000000, sessions: 10 }, { id: 'codex', label: 'Codex', tokens: 70000000, sessions: 45 }],
  projects: [{ name: 'Alpha', tokens: 500000000, sessions: 10, prompts: 300 }, { name: 'Beta', tokens: 70000000, sessions: 45, prompts: 100 }]
};

test('digest card renders hero, tiles, models, share bar, and footer', () => {
  const html = M.renderDigest({ week: digest }, {});
  for (const s of ['My last 7 days of AI coding', '570M', 'tokens', '$375', 'at API prices', 'Projects worked on',
    'Sessions', 'Messages sent', 'File edits', 'Active days', 'Time spent', 'Models', 'sonnet-4-5',
    'Claude 88%', 'Codex 12%', 'Claude Report', 'Tracked locally']) {
    assert.ok(html.includes(s), s);
  }
  assert.ok(html.includes('>61<') && html.includes('>900<') && html.includes('>5.5k<') && html.includes('>4/7<') && html.includes('>45h<'));
  assert.match(html, /peak 570M/);
  assert.match(html, /Claude file writes/);
});

test('model names map to their company, case-insensitively; unknown names stay neutral', () => {
  const rows = {
    anthropic: ['claude-opus-5-5', 'opus-5-5', 'Sonnet-5-5', 'haiku-5-5', 'claude-3-haiku'],
    openai: ['gpt-6.3-astra', 'GPT-5-5-mini', 'codex-mini', 'o3', 'o4-mini', 'o1-preview'],
    google: ['gemini-3-pro', 'Gemini-3-flash'],
    cursor: ['cursor-small', 'composer-1'],
    meta: ['muse-spark', 'llama-3.3-70b'],
    deepseek: ['deepseek-v4'],
    xai: ['grok-5']
  };
  for (const [vendor, names] of Object.entries(rows)) for (const n of names) assert.strictEqual(M.vendorOf(n), vendor, n);
  for (const n of ['qwen3-4b', 'mistral-large', 'gemma-4-12b', 'o', 'phi-4', '', null]) assert.strictEqual(M.vendorOf(n), null, String(n));
});

test('digest chips are coloured by company, the bar and labels by tool company', () => {
  const html = M.renderDigest({ week: digest }, {});
  assert.match(html, /class="dchip" style="--sc:var\(--v-anthropic\)" title="Anthropic · via Claude Code · 500M tokens"><i class="sdot"><\/i>sonnet-4-5/);
  assert.match(html, /style="--sc:var\(--v-openai\)" title="OpenAI · via Codex · 70M tokens"><i class="sdot"><\/i>gpt-5/);
  assert.match(html, /class="dchip" style="--sc:var\(--mute2\)" title="1k tokens"><i class="sdot"><\/i>mystery/);
  assert.match(html, /background:var\(--v-anthropic\)/);
  assert.match(html, /<span style="--sc:var\(--v-anthropic\)"><i class="sdot"><\/i>Claude 88%/);
  assert.match(html, /<span style="--sc:var\(--v-openai\)"><i class="sdot"><\/i>Codex 12%/);
  assert.match(html, /aria-label="Share of tokens by tool"/);
  const one = M.renderDigest({ week: { ...digest, bySource: [digest.bySource[0]] } }, {});
  assert.match(one, /Claude 100%/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'template', 'panel', 'metrics.css'), 'utf8');
  for (const hex of ['#E07A4F', '#C2410C', '#4C8DFF', '#2563EB', '#A78BFA', '#7C3AED', '#B8C0CC', '#64748B', '#22D3EE', '#0891B2', '#34D399', '#059669', '#F472B6', '#DB2777']) assert.ok(css.includes(hex), hex);
});

test('day bars stack by company, largest company at the bottom, with a per-company tooltip', () => {
  const daily = [
    { day: '2026-12-02', tokens: 100, prompts: 0, turns: 0, models: { 'opus-5-5': 60, 'gpt-5': 30, 'qwen3': 10 } },
    { day: '2026-12-03', tokens: 50, prompts: 0, turns: 0, models: { 'sonnet-5-5': 50 } },
    { day: '2026-12-04', tokens: 0, prompts: 0, turns: 0, models: {} },
    { day: '2026-12-05', tokens: 20, prompts: 0, turns: 0 }
  ];
  const html = M.renderDigest({ week: { ...digest, days: daily.map((d) => d.day), daily } }, {});
  const bars = html.match(/<div class="dbar[^"]*"[^>]*>.*?<\/i>/g);
  assert.match(bars[0], /dbar peak stacked/);
  assert.match(bars[0], /title="2026-12-02\nAnthropic · 60\nOpenAI · 30\nOther · 10"/);
  assert.ok(bars[0].indexOf('--v-anthropic') < bars[0].indexOf('--v-openai') && bars[0].indexOf('--v-openai') < bars[0].indexOf('--mute2'));
  assert.match(bars[0], /flex:60/);
  assert.match(bars[1], /stacked/);
  assert.match(bars[1], /<b style="flex:50;background:var\(--v-anthropic\)">/);
  assert.doesNotMatch(bars[2], /stacked/);
  assert.doesNotMatch(bars[3], /stacked/, 'days without a model split stay plain bars');
});

test('time spent shows a dash, not 0h, when no source measures it, and <1h for short spans', () => {
  const tile = (spanHours) => M.renderDigest({ week: { ...digest, spanHours } }, {}).match(/<div class="dtile"[^>]*><b>([^<]*)<\/b><span>Time spent/);
  assert.strictEqual(tile(null)[1], '\u2014');
  assert.strictEqual(tile(0)[1], '\u2014');
  assert.strictEqual(tile(undefined)[1], '\u2014');
  assert.strictEqual(tile(0.3)[1], '&lt;1h');
  assert.strictEqual(tile(45.2)[1], '45h');
  assert.match(M.renderDigest({ week: { ...digest, spanHours: null } }, {}), /title="Time is measured from Claude session spans only; this range has none"/);
});

test('digest range tabs switch datasets and hide missing ones', () => {
  const today = { ...digest, days: ['2026-12-08'], daily: [{ day: '2026-12-08', tokens: 10, prompts: 1, turns: 1 }] };
  const html = M.renderDigest({ today, week: digest }, { range: 'today' });
  assert.match(html, /My day of AI coding/);
  assert.match(html, /Hour by hour/);
  assert.match(html, /data-drange="today" aria-selected="true"/);
  assert.doesNotMatch(html, /data-drange="project"/);
  const month = M.renderDigest({ week: digest, month: digest }, { range: 'month' });
  assert.match(month, /My last 30 days of AI coding/);
  const project = M.renderDigest({ week: digest, project: { ...digest, project: 'Alpha' } }, { range: 'project' });
  assert.match(project, /Alpha · last 7 days/);
  // Unknown ranges fall back to the week.
  assert.match(M.renderDigest({ week: digest }, { range: 'nope' }), /My last 7 days/);
});

test('digest hides the dollar line when prices cannot cover the tokens', () => {
  assert.doesNotMatch(M.renderDigest({ week: { ...digest, apiValue: { value: 375, coverage: 0.2 } } }, {}), /\$375/);
  assert.doesNotMatch(M.renderDigest({ week: { ...digest, apiValue: { value: 0, coverage: 1 } } }, {}), /at API prices/);
});

test('digest marks weekly resets with a dashed line on day charts only', () => {
  const wr = Math.floor(new Date(2026, 11, 7, 5, 0).getTime() / 1000);
  const html = M.renderDigest({ week: digest }, { history: [{ t: 1, w: 40, wr }] });
  assert.match(html, /dbar reset/);
  assert.match(html, /weekly reset/);
  assert.match(html, /Dashed marks the weekly reset/);
  assert.doesNotMatch(M.renderDigest({ week: digest }, {}), /dbar [a-z ]*reset/);
  const today = { ...digest, days: ['2026-12-08'], daily: [{ day: '2026-12-08', tokens: 10, prompts: 1, turns: 1 }] };
  assert.doesNotMatch(M.renderDigest({ today }, { range: 'today', history: [{ t: 1, w: 40, wr }] }), /reset/);
});

test('digest renders nothing without datasets', () => {
  assert.strictEqual(M.renderDigest(null, {}), '');
  assert.strictEqual(M.renderDigest({}, {}), '');
  assert.strictEqual(M.renderDigest({ week: {} }, {}), '');
});

test('tokenless sources lead the card with turns, not a zero', () => {
  const agy = {
    days: digestDays, sessions: 5, prompts: 3, turns: 120, messages: 123,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, total: 0 },
    edits: 0, activeDays: 2, spanHours: 0,
    daily: digestDays.map((day) => ({ day, tokens: 0, prompts: 0, turns: day === '2026-12-07' ? 120 : 0 })),
    hours: new Array(24).fill(0),
    models: [{ model: 'antigravity', tokens: 0 }],
    apiValue: { value: 0, coverage: 0 },
    bySource: [], projects: [{ name: 'Alpha', tokens: 0, sessions: 5, prompts: 3 }]
  };
  const html = M.renderDigest({ week: agy }, {});
  assert.match(html, /dbig">120 <span>turns<\/span>/);
  assert.match(html, /Day by day · turns/);
  assert.match(html, /peak 120 turns/);
  assert.doesNotMatch(html, /dchip/);
  assert.doesNotMatch(html, /at API prices/);
});

test('history block counts caps, median time to cap, and weekly peak', () => {
  const H = 3600000, t0 = 1e12;
  const sr1 = Math.floor((t0 + 5 * H) / 1000), sr2 = Math.floor((t0 + 10 * H) / 1000);
  const wr = Math.floor((t0 + 7 * 24 * H) / 1000);
  const h = [
    { t: t0, s: 10, sr: sr1, w: 10, wr },
    { t: t0 + 2 * H, s: 100, sr: sr1, w: 30, wr },
    { t: t0 + 6 * H, s: 20, sr: sr2, w: 40, wr },
    { t: t0 + 9 * H, s: 100, sr: sr2, w: 60, wr }
  ];
  const html = M.renderPlan({ live: null, history: h, now: t0 + 10 * H });
  assert.match(html, /History/);
  assert.match(html, />2<.*5h caps/s);
  assert.match(html, /3h 0m/);
  assert.match(html, />60%</);
});

test('gauges carry an even-pace tick and stale readings get a banner', () => {
  const now = 1e12, reset = (now + 2 * 3600000) / 1000;
  const fresh = { fiveHour: { pct: 40, resetsAt: reset, seenAt: now - 60000 }, sevenDay: null };
  const html = M.renderPlan({ live: fresh, history: [], now });
  assert.match(html, /class="pace"/);
  assert.doesNotMatch(html, /may be stale/);
  const stale = { fiveHour: { pct: 40, resetsAt: reset, seenAt: now - 3600000 }, sevenDay: null };
  assert.match(M.renderPlan({ live: stale, history: [], now }), /may be stale/);
});

test('current windows rank top sessions with dollars', () => {
  const now = new Date(2026, 10, 30, 12, 0).getTime();
  const sec = (y, m, d, h, min) => Math.floor(new Date(y, m, d, h, min).getTime() / 1000);
  const planUsage = {
    providers: [{
      provider: 'claude', label: 'Claude',
      current: { start: sec(2026, 10, 30, 9, 0), resetsAt: sec(2026, 10, 30, 14, 0), startPct: 2, endPct: 10, deltaPct: 8, projects: [], reportRuns: 0, notSeen: 0 },
      earlier: [], week: null
    }]
  };
  const extra = {
    sessions: [{ id: 'a', title: 'Alpha work' }, { id: 'b', title: 'Beta work' }],
    sessionUsage: {
      a: { provider: 'claude', tokens: 1000, usd: 1.5, fiveHour: { attributed: 6, estimated: null }, models: [] },
      b: { provider: 'claude', tokens: 500, usd: null, fiveHour: { attributed: 2, estimated: null }, models: [] }
    }
  };
  const html = M.renderPlan({ live: null, history: [], now, planUsage, sessions: extra.sessions, sessionUsage: extra.sessionUsage });
  assert.match(html, /Top sessions/);
  assert.ok(html.indexOf('Alpha work') < html.indexOf('Beta work'));
  assert.match(html, /6% · 1k · \$1\.5/);
});

test('codex gauges render share and reset without a trend', () => {
  const now = 1e12;
  const html = M.renderCodexGauges({ live: { fiveHour: { pct: 55, resetsAt: now / 1000 + 3600 }, sevenDay: null }, now });
  assert.match(html, /5-hour session/);
  assert.match(html, /55%/);
  assert.match(html, /From Codex session logs/);
  assert.doesNotMatch(html, /Trend/);
});

const agyLive = {
  state: 'ok', planTier: 'Google AI Pro',
  pools: [
    { id: 'gemini', label: 'Gemini', usedPct: 20, resetsAtMs: 1e12 + 5 * 3600000, weekly: { usedPct: 40, resetsAtMs: 1e12 + 4 * 86400000 }, fromWeekly: false },
    { id: '3p', label: 'Claude & GPT', usedPct: 90, resetsAtMs: 1e12 + 86400000, weekly: { usedPct: 95, resetsAtMs: 1e12 + 5 * 86400000 }, fromWeekly: true }
  ],
  history: { gemini: [{ t: 1e12 - 3600000, used: 10 }, { t: 1e12, used: 20 }] },
  credits: { promptAvailable: 250, promptMonthly: 1000, subscription: 75, flow: null },
  caches: { app: 'antigravity', brain: 4500000, conversations: 74200000 }
};

test('antigravity gauges show pools, weekly bars, trend, credits, and cache', () => {
  const html = M.renderAntigravityGauges(agyLive, 1e12);
  for (const s of ['Live quota', 'Gemini', 'Claude &amp; GPT', '20%', '90%', 'Weekly 40%',
    'Prompt credits', '250 of 1k', 'Subscription', 'Cache: Brain 4.3 MB', 'Unofficial']) {
    assert.ok(html.includes(s), s);
  }
  assert.match(html, /class="pace"/);
  assert.match(html, /weekly/);
  assert.doesNotMatch(html, /Flow credits/);
  // The weekly-fallback pool shows its reading once, in the gauge head.
  assert.match(html, /Claude &amp; GPT · weekly/);
  assert.doesNotMatch(html, /Weekly 95%/);
  assert.match(html, /Weekly 40%/);
});

test('antigravity states explain themselves and never show stale numbers', () => {
  assert.strictEqual(M.renderAntigravityGauges(null, 1e12), '');
  assert.match(M.renderAntigravityGauges({ state: 'not-found' }, 1e12), /not found/);
  assert.match(M.renderAntigravityGauges({ state: 'auth' }, 1e12), /refused/);
  assert.match(M.renderAntigravityGauges({ state: 'error' }, 1e12), /unavailable/);
  assert.match(M.renderAntigravityGauges({ state: 'ok', pools: [] }, 1e12), /unavailable/);
});

test('antigravity trend plots only the gauge window across toggles', () => {
  const t = 1e12;
  const mixed = [
    { t: t - 3600000, used: 20, w: '5h' }, { t: t - 1800000, used: 20, w: '5h' },
    { t: t - 900000, used: 80, w: 'weekly' }, { t, used: 82, w: 'weekly' }
  ];
  const base = { state: 'ok', caches: null, credits: null };
  const five = M.renderAntigravityGauges({ ...base, pools: [{ id: 'g', label: 'G', usedPct: 20, resetsAtMs: null, weekly: null, fromWeekly: false }], history: { g: mixed } }, t);
  assert.match(five, /Stable/);
  assert.doesNotMatch(five, /<svg class="spark"/);
  const weekly = M.renderAntigravityGauges({ ...base, pools: [{ id: 'g', label: 'G', usedPct: 82, resetsAtMs: null, weekly: { usedPct: 82, resetsAtMs: null }, fromWeekly: true }], history: { g: mixed } }, t);
  assert.match(weekly, /<svg class="spark"/);
  assert.doesNotMatch(weekly, /Stable/);
});
