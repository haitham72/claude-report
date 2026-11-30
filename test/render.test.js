'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');
const { buildData, renderHtml, renderDocument, hours } = require('../src/render');
const { toDocument, toFragment } = require('../src/report-document');
const { wrapForWebview } = require('../src/webview');
const { localDay, readDateRange, reportBounds } = require('../src/report-window');
const { collectGit } = require('../src/git-evidence');

const tokens = { input: 10, output: 5, cacheRead: 80, cacheCreate: 10, turns: 3 };
const scan = { projects: [{ name: 'a</script>b', totalTokens: 105, sessions: 1, promptCount: 5, daily: { '03': 105 }, cache: { cold: 0, rebuilt: 0, afterIdle: 0, starts: 1 }, tokens }] };

// A small stand-in for the page: just the elements the report script looks up.
function mount(data, { hash = '', details = [], edit = false } = {}) {
  const [dataScript, script] = [...renderHtml(data).matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const svg = { clientWidth: 380, parentNode: {}, setAttribute() {}, addEventListener() {} };
  const legend = { innerHTML: '', children: [], addEventListener() {} };
  const table = { innerHTML: '' };
  const picker = { value: '', addEventListener(_event, listener) { this.change = listener; } };
  const appListeners = {};
  const app = {
    innerHTML: '',
    addEventListener(event, listener) { appListeners[event] = listener; },
    querySelectorAll: (selector) => selector === 'details' ? details : []
  };
  const appendix = { open: false, addEventListener() {}, setAttribute(name) { this[name] = true; }, removeAttribute(name) { delete this[name]; } };
  const elements = { 'report-data': { textContent: dataScript }, 'chart-project': picker, chart: svg, legend, 'chart-table': table, app, appendix };
  const windowListeners = {};
  const scrollCalls = [];
  const win = {
    ...(edit ? { CLAUDE_REPORT_EDIT: true } : {}),
    scrollY: 0,
    scrollTo(x, y) { scrollCalls.push([x, y]); },
    addEventListener(event, listener) { (windowListeners[event] ||= []).push(listener); }
  };
  const sandbox = { document: { getElementById: (id) => elements[id] }, window: win, location: { hash } };
  runInNewContext(script, sandbox);
  return { app, svg, legend, table, picker, elements, sandbox, script, appListeners, windowListeners, scrollCalls };
}

const example = (overrides) => ({ task: 'Task', basis: 'Prompt 2026-11-05 09:12Z', withoutAI: '4 h', withAI: '1 h', a: 4, b: 1, ...overrides });
const report = (examples, extra) => ({ summary: 'Did the work.', usedFor: [], examples, didntWork: [], nextMonth: [], ...extra });

test('hours reads minutes, hours, days and ranges', () => {
  assert.strictEqual(hours('~45 min'), 0.75);
  assert.strictEqual(hours('~2-4 h'), 3);
  assert.strictEqual(hours('~1 day'), 8);
  assert.strictEqual(hours('soon'), null);
});

test('buildData limits the range to today and keeps the token breakdown', () => {
  const d = buildData({ month: '2026-11', scan, user: 'sam', now: new Date(2026, 10, 18) });
  assert.strictEqual(d.through, 18);
  assert.strictEqual(d.days.length, 18);
  assert.strictEqual(d.projects[0].report, undefined);
  assert.deepEqual(d.projects[0].tokenParts, { input: 10, output: 5, cacheRead: 80, cacheCreate: 10 });
});

test('custom dates are inclusive and may cross month boundaries', () => {
  const dateRange = { from: '2026-10-31', to: '2026-11-02' };
  const now = new Date(2026, 10, 18);
  const result = buildData({ month: '2026-11', scan, now, dateRange });
  assert.deepEqual(result.days, ['2026-10-31', '2026-11-01', '2026-11-02']);
  assert.deepEqual(result.dateRange, dateRange);
  assert.equal(reportBounds(result.month, dateRange, now).to.getDate(), 3);
  assert.equal(localDay('2026-11-31'), null);
  assert.equal(readDateRange({ from: dateRange.to, to: dateRange.from }), null);
});

test('a project name cannot close the data script', () => {
  const html = renderHtml(buildData({ month: '2026-11', scan, now: new Date(2026, 10, 18) }));
  const data = html.split('id="report-data">')[1].split('</script>')[0];
  assert.ok(!data.includes('</script'));
  assert.strictEqual(JSON.parse(data).projects[0].name, 'a</script>b');
});

test('the webview wrapper puts a nonce on executable scripts only', () => {
  const out = wrapForWebview('<script type="application/json" id="x">{}</script><script>1</script>', 'N0NCE');
  assert.ok(out.includes('<script nonce="N0NCE">1</script>'));
  assert.ok(out.includes('<script type="application/json" id="x">'));
  assert.ok(out.includes("script-src 'nonce-N0NCE'"));
});

test('saved and exported files are complete documents, and the editor panel still wraps one document', () => {
  const data = buildData({ month: '2026-11', scan, now: new Date(2026, 10, 18) });
  const doc = renderDocument(data);
  assert.match(doc, /^<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport"/);
  assert.equal(toDocument(doc), doc);
  assert.equal(toFragment(doc), renderHtml(data));
  assert.equal(toFragment('<title>old</title>'), '<title>old</title>');
  const wrapped = wrapForWebview(doc, 'N');
  assert.equal(wrapped.match(/<!doctype/gi).length, 1);
  assert.equal(wrapped.match(/<html/gi).length, 1);
});

test('daily token chart groups small projects, scales to the stacked peak and refits to one project', () => {
  const days = ['2026-11-01', '2026-11-02'];
  const many = Array.from({ length: 10 }, (_, i) => ({ name: 'Proj ' + i, tokens: 1_000_000 - i, daily: { [days[0]]: 1_000_000 - i } }));
  const big = mount({ days, projects: many });
  assert.match(big.legend.innerHTML, /Other \(2 projects\)/);
  assert.doesNotMatch(big.legend.innerHTML, /Proj 9/);
  assert.match(big.table.innerHTML, /<th scope="col">Other \(2 projects\)<\/th>/);

  const data = {
    days,
    overviewStale: true,
    projects: [
      { name: 'Larger', tokens: 249_000_000, daily: { [days[0]]: 249_000_000 } },
      { name: 'Smaller', tokens: 13_020_000, daily: { [days[0]]: 13_000_000, [days[1]]: 20_000 }, report: report([
        example({ task: 'Checked slow jobs', detail: 'Compared two <benchmarks>', basis: 'Profile comparison', withoutAI: '2 h', withAI: '1 h', a: 2, b: 1 }),
        { task: 'Compared job timings', withAI: '10 min', b: 1 / 6, timeSource: 'reported' },
        example({ task: 'Documented animations', withoutAI: '~2 days', withAI: '~2 h', a: 16, b: 2, timeSource: 'estimated' })
      ], { usedFor: ['Measured <latency>'] }) },
      { name: 'Inactive', tokens: 0, daily: {} }
    ]
  };
  const page = mount(data);
  const { app, svg, legend, picker } = page;
  assert.match(app.innerHTML, /<option value="">All projects<\/option>/);
  assert.match(app.innerHTML, /Overview needs review after project changes/);
  assert.match(app.innerHTML, /<li>Measured &lt;latency&gt;<\/li>/);
  assert.match(app.innerHTML, /Compared two &lt;benchmarks&gt;/);
  assert.match(app.innerHTML, /Without AI · 2\.0 h \(estimate\)/);
  assert.match(app.innerHTML, /Time spent · 0\.2 h \(self-reported\)/);
  assert.match(app.innerHTML, /Without AI · 16\.0 h \(AI estimate\)/);
  assert.match(app.innerHTML, /saves 14\.0 h/);
  assert.match(svg.innerHTML, />300M<\/text>/);
  assert.doesNotMatch(svg.innerHTML, />500M<\/text>/);
  assert.match(svg.innerHTML, /data-v="20000"/);

  picker.value = '1';
  picker.change();
  assert.match(svg.innerHTML, />15M<\/text>/);
  assert.match(legend.innerHTML, /Smaller/);
  assert.doesNotMatch(legend.innerHTML, /Larger/);

  picker.value = '2';
  picker.change();
  assert.match(svg.innerHTML, />No token activity<\/text>/);
  assert.match(page.table.innerHTML, /No token activity/);

  picker.value = '';
  picker.change();
  assert.match(svg.innerHTML, />300M<\/text>/);
  assert.match(legend.innerHTML, /Larger/);

  page.elements['report-data'].textContent = JSON.stringify({ ...data, days: [] });
  runInNewContext(page.script, page.sandbox);
  assert.match(svg.innerHTML, />No token activity<\/text>/);
  assert.doesNotMatch(svg.innerHTML, /NaN|Infinity/);
});

test('requests, recorded changes and verified outcomes are labelled and only recorded work counts as saved time', () => {
  const data = { days: ['2026-11-01'], overview: { summary: 'S', goal: 'G', achievement: 'A' }, projects: [{ name: 'Alpha', tokens: 10, prompts: 3, daily: { '2026-11-01': 10 }, report: report([
    example({ task: 'Asked for retries', status: 'requested' }),
    example({ task: 'Changed the cache', status: 'recorded', a: 3, b: 1 }),
    example({ task: 'Fixed the parser', status: 'verified', a: 2, b: 1 })
  ]) }] };
  const { app } = mount(data);
  assert.match(app.innerHTML, /chip requested">Requested</);
  assert.match(app.innerHTML, /chip recorded">Recorded</);
  assert.match(app.innerHTML, /chip verified">Verified ✓</);
  assert.match(app.innerHTML, /1 verified · 1 recorded · 1 requested only/);
  assert.match(app.innerHTML, /about 3\.0 h across 2 examples, excluding requests with no result/);
  assert.doesNotMatch(app.innerHTML, /saves 3\.0 h<\/b><\/span><\/div><\/article><article class="ex"><h5>Asked/);
});

test('older reports without status stay readable and only clear no-result wording is read as a request', () => {
  const data = { days: ['2026-11-01'], projects: [{ name: 'Old', tokens: 10, daily: { '2026-11-01': 10 }, report: report([
    example({ task: 'Usage audit', detail: 'No root cause or fix is recorded.', a: 3, b: 1 }),
    example({ task: 'Fresh feature', detail: 'Added a status bar.', a: 2, b: 1 })
  ]) }] };
  const { app } = mount(data);
  assert.match(app.innerHTML, /Requested \(inferred\)/);
  assert.match(app.innerHTML, /1 requested/);
  assert.match(mount({ days: [], projects: [{ name: 'N', tokens: 1, report: report([example({})]) }] }).app.innerHTML, /Outcome status was not recorded for this report/);
  assert.match(app.innerHTML, /about 1\.0 h across 1 example/);
  const bare = mount({ projects: [{ name: 'x', tokens: 1 }] });
  assert.match(bare.app.innerHTML, /no report written/);
  assert.match(bare.app.innerHTML, /<b>1<\/b><span>project[ <]/);
  assert.doesNotMatch(bare.app.innerHTML, /1 projects/);
});

test('prompting findings show the checked excerpt and a UTC reference, and keep older reviews readable', () => {
  const references = [{ id: 'P2', at: '2026-11-19T03:39:24.117Z', session: 'S1', source: 'codex' }, { id: 'P5', at: '2026-11-19T05:21:00Z', session: 'S1', source: 'claude' }];
  const review = { summary: 'Clear goals.', strengths: ['P2: Names the check.'], opportunities: ['P5: Undefined term.'], prompts: 4, sessions: 1, split: 'single batch', references,
    strengthItems: [{ id: 'P2', quote: 'verify the output first', text: 'Names the check.' }], opportunityItems: [], rewrite: 'Do X.', contextNote: 'README routes this.' };
  const data = { days: [], promptingReview: { effort: 'high', scope: 'user messages', summary: 'Across projects, checks are named.' }, projects: [
    { name: 'New', tokens: 2, promptReview: review },
    { name: 'Legacy', tokens: 1, promptReview: { ...review, strengthItems: undefined, opportunityItems: undefined } }
  ] };
  const { app } = mount(data);
  assert.match(app.innerHTML, /<q>verify the output first<\/q> Names the check\./);
  assert.match(app.innerHTML, /P2 · Codex · 2026-11-19 03:39Z/);
  assert.match(app.innerHTML, /<li>Undefined term\.<span class="ref">P5 · Claude Code · 2026-11-19 05:21Z<\/span><\/li>/);
  assert.match(app.innerHTML, /Written by the model as an illustration/);
  assert.match(app.innerHTML, /Across projects, checks are named\./);
});

test('git evidence is capped per project, shown in UTC and flags an unknown author', () => {
  const commits = Array.from({ length: 25 }, (_, i) => ({ hash: String(i).padStart(40, 'a'), at: '2026-11-18T16:15:02+04:00', subject: 'Change ' + i }));
  const git = { count: 25, first: '2026-11-18T16:15:02+04:00', last: '2026-11-18T16:15:02+04:00', repositories: [{ name: 'repo', commits, authorUnknown: true }, { name: 'gone', commits: [], unavailable: true }] };
  const { app } = mount({ days: [], projects: [{ name: 'G', tokens: 1, git }] });
  assert.match(app.innerHTML, /2026-11-18 12:15Z/);
  assert.match(app.innerHTML, /Showing 5 of 25 commits/);
  assert.match(app.innerHTML, /Change 4<\/li>/);
  assert.doesNotMatch(app.innerHTML, /Change 5<\/li>/);
  assert.match(app.innerHTML, /author email not set/);
  assert.match(app.innerHTML, /gone · Git history unavailable/);
  assert.match(app.innerHTML, /25 commits/);
});

test('duplicate repository paths produce one commit in the KPI and evidence', () => {
  const root = path.resolve('SampleRepo');
  const duplicate = process.platform === 'win32' ? root.toLowerCase() : root;
  const at = '2026-11-18T12:00:00Z';
  const spawn = (_git, args) => ({ status: 0, stdout: args.includes('config') ? 'alex@example.test' :
    ['a'.repeat(40), at, at, 'alex@example.test', 'Add fixture'].join('\t') });
  const projects = [{ name: 'Sample', repositories: [root, duplicate] }];
  const evidence = collectGit(projects, '2026-11', new Date('2026-11-20T12:00:00Z'), spawn);
  const { app } = mount({ days: [], projects: [{ name: 'Sample', tokens: 1, git: evidence.Sample }] });
  assert.match(app.innerHTML, /<b>1<\/b><span>recorded commit<\/span>/);
  assert.strictEqual(app.innerHTML.match(/Add fixture/g)?.length, 1);
});

test('the appendix starts closed, stays closed for default PDF, and opens for the detailed PDF', () => {
  const projects = Array.from({ length: 9 }, (_, i) => ({ name: 'P' + i, tokens: 100 - i, report: report([example({ status: 'recorded' })]) }));
  const opened = [{ open: false }, { open: false }];
  const { app } = mount({ days: [], projects }, { hash: '#print', details: opened });
  assert.doesNotMatch(app.innerHTML, /Show \d+ more projects/);
  assert.match(app.innerHTML, /id="p-P8"/);
  assert.match(app.innerHTML, /id="tgl"/);
  assert.match(app.innerHTML, /id="appendix" class="card appendix">/);
  assert.deepEqual(opened.map((item) => item.open), [false, false]);
  const detail = mount({ days: [], projects }, { hash: '#print-details', details: opened });
  assert.equal(detail.elements.appendix['data-print-details'], true);
  assert.deepEqual(opened.map((item) => item.open), [true, true]);
  detail.windowListeners.afterprint[0]();
  assert.deepEqual(opened.map((item) => item.open), [false, false]);
  assert.equal(mount({ days: [], projects: [projects[0]] }).app.innerHTML.includes('id="tgl"'), false);
  // Project cards start collapsed, even when the report has a single project.
  assert.match(mount({ days: [], projects: [projects[0]] }).app.innerHTML, /class="card proj" id="p-P0" style="--pc:var\(--c0\)">/);
});

test('the monthly page shows hours, time sources, active days, and an optional prior-month comparison', () => {
  const data = { days: ['2026-11-01', '2026-11-02'], projects: [{
    name: 'Alpha', daily: { '2026-11-01': 1 }, report: report([
      example({ a: 1.5, b: 0.5, withoutAI: '90 min', withAI: '30 min', status: 'verified', timeSource: 'reported' }),
      example({ a: 2, b: 1, status: 'recorded', timeSource: 'estimated' })
    ], { usedFor: ['Bug fixes'] })
  }] };
  const summary = (input) => mount(input).app.innerHTML.split('<details id="appendix"')[0];
  assert.match(summary(data), /1 of 2 days/);
  assert.match(summary(data), /<td>1\.5 h<\/td><td>0\.5 h<\/td>/);
  assert.match(summary(data), /<th scope="col">Without AI<\/th>/);
  assert.doesNotMatch(summary(data), /Without AI \(est\.\)/);
  assert.match(summary(data), /Self-reported/);
  assert.match(summary(data), /AI estimate/);
  assert.match(summary(data), /class="speed-bars"/);
  assert.match(summary(data), /3× faster/);
  assert.match(summary(data), /class="projects-strip".*href="#p-Alpha"/);
  assert.match(summary(data), /class="status-legend"/);
  assert.doesNotMatch(summary(data), /Previous month/);
  assert.match(summary({ ...data, previousMonth: { label: 'October 2026', saved: 1.5 } }),
    /Previous month \(October 2026\).*\+0\.5 h change/);
  // The change also sits on the time-saved tile, green when up and amber when down.
  assert.doesNotMatch(summary(data), /kpi-delta/);
  assert.match(summary({ ...data, previousMonth: { label: 'October 2026', saved: 1.5 } }),
    /<em class="kpi-delta up">▲ 0\.5 h vs Oct<\/em>/);
  assert.match(summary({ ...data, previousMonth: { label: 'October 2026', saved: 9 } }),
    /<em class="kpi-delta down">▼ 7\.0 h vs Oct<\/em>/);
});

test('the synthetic one-pager rounds hours and the Marketplace Watch card shows a prompting habit', () => {
  const demo = require('../design/demo-data').marketplaceReport();
  const markup = mount(demo).app.innerHTML;
  assert.match(markup, /<b>35\.2 h<\/b>/);
  assert.match(markup, /<td>1\.8 h<\/td><td class="saved"><b>4\.2 h<\/b>/);
  const { watch } = demo.overview.advice;
  assert.match(watch.text, /ask for a fix before naming the check/);
  assert.ok(!demo.overview.didntWork.includes(watch.text));
  const artwork = fs.readFileSync(path.join(__dirname, '..', 'design', 'marketplace-ads.html'), 'utf8');
  assert.ok(artwork.includes('<span>Watch</span><p>' + watch.text + '</p>'));
  assert.match(require('../src/advice').ADVICE_REQUEST, /Watch card must describe a prompting or follow-up habit/);
});

test('report text colours meet WCAG AA contrast in light and dark', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'template', 'report.html'), 'utf8');
  const vars = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):(#[0-9a-f]{6})/gi)].map((match) => [match[1], match[2]]));
  const light = vars(css.slice(css.indexOf(':root{'), css.indexOf('@media screen and (prefers-color-scheme:dark)')));
  const dark = vars(css.slice(css.indexOf(':root[data-theme="dark"]'), css.indexOf('*{box-sizing')));
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
      .map((value) => value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const [name, set] of [['light', light], ['dark', dark]]) {
    for (const text of ['fg', 'sec', 'accent', 'ok', 'warn']) {
      for (const surface of ['card', 'bg']) {
        assert.ok(ratio(set[text], set[surface]) >= 4.5, name + ' ' + text + ' on ' + surface + ' is ' + ratio(set[text], set[surface]).toFixed(2));
      }
    }
  }
});

test('the coaching section contains advice with official links and project rows carry an icon', () => {
  const advice = { strength: { text: 'Goals first.', evidence: 'a: stated up front.' }, watch: { text: 'Very short asks.', evidence: 'a: repeated.', topic: 'context' },
    habit: { text: 'Say what you tried.', topic: 'context' }, firstLook: true, prompts: 4,
    links: [{ title: 'Prompting best practices', url: 'https://platform.claude.com/docs/x' }, { title: 'Bad', url: 'https://evil.example/x' }] };
  const data = buildData({ month: '2026-11', scan, reports: { 'a</script>b': report([example()]) }, overview: { summary: 's', goal: 'g', achievement: 'a', advice }, now: new Date(2026, 10, 18) });
  const html = mount(data).app.innerHTML;
  assert.ok(html.includes('id="advice"') && html.includes('href="#coaching"') && html.includes('First look · 4 prompts'));
  assert.ok(html.indexOf('id="advice"') > html.indexOf('id="projects"') && !html.slice(html.indexOf('id="overview"'), html.indexOf('id="usage"')).includes('Strength'));
  assert.ok(html.includes('href="https://platform.claude.com/docs/x"') && !html.includes('evil.example'));
  assert.ok(/class="pico"[^>]*><svg/.test(html));
  assert.ok(!mount(buildData({ month: '2026-11', scan, reports: { 'a</script>b': report([example()]) }, overview: { summary: 's', goal: 'g', achievement: 'a' }, now: new Date(2026, 10, 18) })).app.innerHTML.includes('id="advice"'));
});

test('buildData keeps dailyTurns for turn-only sources', () => {
  const d = buildData({ month: '2026-11', scan: { projects: [{ name: 'x', totalTokens: 0, sessions: 1, promptCount: 2, dailyTurns: { '2026-11-02': 2 } }] }, now: new Date(2026, 10, 18) });
  assert.deepStrictEqual(d.projects[0].dailyTurns, { '2026-11-02': 2 });
});

test('custom title and periodLabel are escaped in the header and update document.title', () => {
  const base = {
    days: ['2026-11-01'],
    label: 'November 2026',
    range: '1 Nov to 18 Nov',
    user: 'sam',
    projects: [{ name: 'Alpha', tokens: 10 }, { name: 'Beta', tokens: 5 }],
    title: 'Alpha </script><b>Report</b>',
    periodLabel: 'Sprint <b>1</b> </script>'
  };
  const rawHtml = renderHtml(base);
  const dataBlock = rawHtml.split('id="report-data">')[1].split('</script>')[0];
  assert.ok(!dataBlock.includes('</script'));

  const withUser = mount(base);
  assert.ok(withUser.app.innerHTML.includes('<h1>Alpha &lt;/script&gt;&lt;b&gt;Report&lt;/b&gt;</h1>'));
  assert.ok(withUser.app.innerHTML.includes('<p class="sub"><b>sam</b> · Sprint &lt;b&gt;1&lt;/b&gt; &lt;/script&gt;</p>'));
  assert.strictEqual(withUser.sandbox.document.title, 'Alpha </script><b>Report</b>');

  const withoutUser = mount({ ...base, user: '' });
  assert.ok(withoutUser.app.innerHTML.includes('<p class="sub">Sprint &lt;b&gt;1&lt;/b&gt; &lt;/script&gt;</p>'));
});

test('header falls back to the default title and subtitle when title and periodLabel are absent', () => {
  const legacy = {
    days: ['2026-11-01'],
    label: 'November 2026',
    range: '1 Nov to 18 Nov',
    user: 'sam',
    projects: [{ name: 'Alpha', tokens: 10 }, { name: 'Beta', tokens: 5 }]
  };
  const page = mount(legacy);
  assert.ok(page.app.innerHTML.includes('<h1>Monthly AI achievement report</h1>'));
  assert.ok(page.app.innerHTML.includes('<p class="sub"><b>sam</b> · November 2026 · 1 Nov to 18 Nov</p>'));
  assert.strictEqual(page.sandbox.document.title, undefined);

  const customRangeNoUser = mount({
    ...legacy,
    user: '',
    dateRange: { from: '2026-10-31', to: '2026-11-02' },
    label: '31 Oct to 2 Nov 2026',
    range: '31 Oct to 2 Nov 2026',
    projects: [
      { name: 'Alpha', tokens: 10 },
      { name: 'Beta', tokens: 5 },
      { name: '2026-folder', tokens: 4 },
      { name: 'Delta', tokens: 3 }
    ]
  });
  assert.ok(customRangeNoUser.app.innerHTML.includes('<h1>Monthly AI achievement report</h1>'));
  assert.ok(customRangeNoUser.app.innerHTML.includes('<p class="sub">31 Oct to 2 Nov 2026</p>'));
});

function k1Fixture() {
  return {
    days: ['2026-11-01', '2026-11-02'],
    label: 'November 2026',
    range: '1 Nov to 2 Nov',
    user: 'sam',
    overview: {
      summary: 'Built Alpha and Beta.',
      goal: 'Ship milestones.',
      achievement: 'Cut turnaround.',
      advice: {
        strength: { text: 'Clear checks.', evidence: 'Alpha: stated tests.' },
        watch: { text: 'Short prompts.', evidence: 'Beta: terse asks.', topic: 'context' },
        habit: { text: 'State constraints.', topic: 'context' },
        links: [{ title: 'Prompting best practices', url: 'https://platform.claude.com/docs/x' }]
      }
    },
    promptingReview: { effort: 'high', scope: 'user messages', summary: 'Clear goals across projects.' },
    projects: [
      {
        id: 'proj-alpha',
        name: 'Alpha',
        tokens: 1000,
        prompts: 4,
        daily: { '2026-11-01': 1000 },
        report: {
          source: 'local',
          summary: 'Shipped core.',
          usedFor: ['Drafted tests'],
          didntWork: ['Flaky stub'],
          nextMonth: ['Add docs'],
          examples: [
            { task: 'Built "parser" <v1>', detail: 'Added parser.', basis: 'Prompt 2026-11-01 09:00Z', withoutAI: '4 h', withAI: '1 h', a: 4, b: 1, status: 'verified' },
            { task: 'Empty fields check', detail: '', basis: '', status: 'recorded' },
            { task: 'Requested item', status: 'requested' }
          ]
        },
        promptReview: {
          summary: 'Focused asks.',
          strengths: ['P1: Clear test.'],
          opportunities: ['P2: Add file path.'],
          prompts: 4,
          sessions: 1,
          split: 'single batch',
          references: [{ id: 'P1', at: '2026-11-01T09:00:00Z', source: 'claude' }],
          strengthItems: [{ id: 'P1', quote: 'run node --test', text: 'Clear test.' }],
          opportunityItems: [],
          contextFiles: ['CLAUDE.md']
        }
      },
      {
        name: 'Beta "1" <tag>',
        tokens: 800,
        prompts: 2,
        daily: { '2026-11-02': 800 },
        report: report([], { summary: 'Empty lists.' })
      },
      { name: '2026-folder', tokens: 600, prompts: 1, daily: { '2026-11-01': 600 } },
      { name: 'Gamma', tokens: 500, prompts: 1, daily: { '2026-11-01': 500 }, report: report([example({ status: 'recorded' })]) },
      { name: 'Delta', tokens: 400, prompts: 1, daily: { '2026-11-01': 400 }, report: report([example({ status: 'recorded' })]) },
      { name: 'Epsilon', tokens: 300, prompts: 1, daily: { '2026-11-01': 300 }, report: report([example({ status: 'recorded' })]) }
    ]
  };
}

test('without CLAUDE_REPORT_EDIT, rendered HTML contains zero edit hooks and matches baseline structure', () => {
  const data = k1Fixture();
  const fullHtml = renderHtml(data);
  const { app, sandbox } = mount(data);
  assert.strictEqual(sandbox.window.ClaudeReport, undefined);
  const staticPart = fullHtml.split('<script>')[0];
  for (const needle of ['data-edit', 'data-anchor', 'data-add', 'edit-add']) {
    assert.ok(!app.innerHTML.includes(needle), `unexpected ${needle} in app.innerHTML`);
    assert.ok(!staticPart.includes(needle), `unexpected ${needle} in static HTML`);
  }
  assert.ok(app.innerHTML.includes('<h1>Monthly AI achievement report</h1>'));
  assert.ok(app.innerHTML.includes('<p class="sub"><b>sam</b> · November 2026 · 1 Nov to 2 Nov</p>'));
  assert.ok(app.innerHTML.includes('<div class="ov-row ov-achievement"><dt>Achievement</dt><dd>Cut turnaround.<p class="outcome">Across 6 examples: 1 verified · 4 recorded · 1 requested only</p></dd></div>'));
  assert.ok(!app.innerHTML.includes('more projects'));
  assert.ok(app.innerHTML.includes('<section class="block" id="coaching">'));
  assert.ok(app.innerHTML.includes('<div id="advice">') && app.innerHTML.includes('<div id="prompting"'));
  assert.ok(!app.innerHTML.includes('id="p-proj-alpha" style="--pc:var(--c0)" open'));
});

test('with CLAUDE_REPORT_EDIT, emits all Contract K1 hooks, escapes values, and supports ClaudeReport.render', () => {
  const data = k1Fixture();
  const page = mount(data, { edit: true });
  const { app, svg, sandbox, appListeners, windowListeners, scrollCalls } = page;
  const html = app.innerHTML;

  // All 15 data-edit fields
  const fields = [
    'title', 'periodLabel',
    'overview.summary', 'overview.goal', 'overview.achievement',
    'project.name', 'project.summary',
    'example.task', 'example.detail', 'example.basis', 'example.withAI', 'example.withoutAI',
    'usedFor', 'didntWork', 'nextMonth'
  ];
  for (const f of fields) {
    assert.ok(html.includes(`data-edit="${f}"`), `missing data-edit="${f}"`);
  }

  // All 12 data-anchor kinds
  const anchors = [
    'header', 'overview', 'overview.summary', 'overview.goal', 'overview.achievement',
    'project', 'example', 'usedFor', 'didntWork', 'nextMonth', 'advice', 'prompting'
  ];
  for (const a of anchors) {
    assert.ok(html.includes(`data-anchor="${a}"`), `missing data-anchor="${a}"`);
  }

  // data-add placeholders (present on both populated and empty projects)
  for (const kind of ['example', 'usedFor', 'didntWork', 'nextMonth']) {
    assert.ok(html.includes(`data-add="${kind}" data-k="proj-alpha"`), `missing data-add="${kind}" on proj-alpha`);
    assert.ok(html.includes(`data-add="${kind}" data-k="Beta &quot;1&quot; &lt;tag&gt;"`), `missing data-add="${kind}" on Beta`);
  }

  // Project cards start collapsed in edit mode too
  assert.ok(html.includes('<details class="card proj" id="p-proj-alpha" style="--pc:var(--c0)" data-anchor="project" data-k="proj-alpha">'));
  assert.ok(!html.includes('more projects'), 'every project is listed');
  assert.ok(html.includes('<div class="card plain" style="--pc:var(--c2)" data-anchor="project" data-k="2026-folder">'));

  // Non-editable labels stay outside editSpan
  assert.ok(html.includes('<p class="sub"><b>sam</b> · <span data-edit="periodLabel">November 2026 · 1 Nov to 2 Nov</span></p>'));
  assert.ok(html.includes('<span data-edit="overview.achievement">Cut turnaround.</span><p class="outcome">Across 6 examples:'));
  assert.ok(html.includes('<span class="pname"><span data-edit="project.name" data-k="proj-alpha">Alpha</span><span class="tag">local draft</span></span>'));
  assert.ok(html.includes('<h5><span data-edit="example.task" data-k="proj-alpha" data-i="0">Built &quot;parser&quot; &lt;v1&gt;</span><span class="chip verified">Verified ✓</span></h5>'));
  assert.ok(html.includes('<span>Without AI · <span data-edit="example.withoutAI" data-k="proj-alpha" data-i="0">4.0 h</span> (estimate)</span>'));
  assert.ok(html.includes('<span>With AI · <span data-edit="example.withAI" data-k="proj-alpha" data-i="0">1.0 h</span> (estimate)</span>'));
  assert.ok(html.includes('<span><b>saves 3.0 h</b></span>'));

  // Empty detail, basis, and time chip placeholders on recorded examples, and no time block on requested
  assert.ok(html.includes('<p><span data-edit="example.detail" data-k="proj-alpha" data-i="1"></span></p>'));
  assert.ok(html.includes('<p class="evid"><span class="lbl">Evidence</span><span data-edit="example.basis" data-k="proj-alpha" data-i="1"></span></p>'));
  assert.ok(html.includes('<span>Without AI · <span data-edit="example.withoutAI" data-k="proj-alpha" data-i="1"></span></span>'));
  assert.ok(html.includes('<span>With AI · <span data-edit="example.withAI" data-k="proj-alpha" data-i="1"></span></span>'));
  assert.match(html, /<article class="ex" data-anchor="example" data-k="proj-alpha" data-i="2"><h5><span data-edit="example\.task" data-k="proj-alpha" data-i="2">Requested item<\/span><span class="chip requested">Requested<\/span><\/h5><p><span data-edit="example\.detail" data-k="proj-alpha" data-i="2"><\/span><\/p><p class="evid"><span class="lbl">Evidence<\/span><span data-edit="example\.basis" data-k="proj-alpha" data-i="2"><\/span><\/p><\/article>/);

  // Escaping in data-k and text; contextFiles in promptingReview remain non-editable
  assert.ok(html.includes('<span data-edit="project.name" data-k="Beta &quot;1&quot; &lt;tag&gt;">Beta &quot;1&quot; &lt;tag&gt;</span>'));
  assert.ok(html.includes('<h4>Context files</h4><ul><li>CLAUDE.md</li></ul>'));

  // Click inside [data-edit] inside <summary> prevents <details> toggle
  let prevented = false;
  appListeners.click({ target: { closest: (sel) => (sel === '[data-edit]' || sel === 'summary') ? {} : null }, preventDefault() { prevented = true; } });
  assert.strictEqual(prevented, true);
  let nonEditPrevented = false;
  appListeners.click({ target: { closest: (sel) => sel === 'summary' ? {} : null }, preventDefault() { nonEditPrevented = true; } });
  assert.strictEqual(nonEditPrevented, false);

  // Missing overview still renders overview anchor card in EDIT mode
  const noOverview = mount({ days: ['2026-11-01'], projects: [{ name: 'Alpha', tokens: 10 }] }, { edit: true });
  assert.ok(noOverview.app.innerHTML.includes('<section class="block" id="overview" data-anchor="overview"><div class="title"><h2>Overview</h2></div><div class="card"></div></section>'));

  // ClaudeReport.render(D2) replaces content, preserves scroll, re-binds chart, and does not duplicate window listeners
  assert.strictEqual(windowListeners.resize.length, 1);
  sandbox.window.scrollY = 240;
  const d2 = {
    ...data,
    title: 'Updated Title',
    projects: [{ id: 'proj-alpha', name: 'Alpha', tokens: 5000000, prompts: 4, daily: { '2026-11-01': 5000000 }, report: { ...data.projects[0].report, summary: 'Updated summary.' } }]
  };
  sandbox.window.ClaudeReport.render(d2);
  assert.deepStrictEqual(scrollCalls, [[0, 240]]);
  assert.strictEqual(windowListeners.resize.length, 1);
  assert.ok(app.innerHTML.includes('<span data-edit="title">Updated Title</span>'));
  assert.ok(app.innerHTML.includes('<span data-edit="project.summary" data-k="proj-alpha">Updated summary.</span>'));
  assert.match(svg.innerHTML, /data-v="5000000"/);
  svg.innerHTML = '';
  windowListeners.resize[0]();
  assert.match(svg.innerHTML, /data-v="5000000"/);
});
