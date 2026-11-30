'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildData, renderDocument } = require('../src/render');
const { findBrowser, htmlToPdf } = require('../src/export');
const { onePageDemo } = require('./demo-data');

const output = path.join(__dirname, 'samples');
const variants = { A: 'A-onepage-appendix', B: 'B-strict-onepage', C: 'C-full-tighter' };
const categories = ['Features', 'Bug fixes', 'Code review', 'Tests', 'Documentation', 'Research', 'Other'];
const statusLabels = { verified: 'Verified', recorded: 'Recorded', estimated: 'AI estimate' };
const title = 'Monthly AI achievement report';
const css = fs.readFileSync(path.join(__dirname, 'one-page-samples.css'), 'utf8');
const escape = (value) => String(value).replace(/[&<>"']/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const duration = (minutes) => [minutes >= 60 ? Math.floor(minutes / 60) + ' h' : '', minutes % 60 ? minutes % 60 + ' m' : '']
  .filter(Boolean).join(' ') || '0 m';
const timed = (example) => Number.isFinite(example.without) && Number.isFinite(example.withAI);
const saved = (example) => example.without - example.withAI;
const status = (example) => `<span class="status ${escape(example.status)}">${escape(statusLabels[example.status])}</span>`;
const projectKey = (name) => name.toLowerCase().replaceAll(' ', '-');
const projectTag = (name) => `<span class="project-tag" data-project="${escape(projectKey(name))}">${escape(name)}</span>`;
const heading = (label, mark, numbered = false) =>
  `<h2><span class="${numbered ? 'number' : 'icon'}" aria-hidden="true">${escape(mark)}</span>${escape(label)}</h2>`;
const list = (items) => `<ul class="short-list">${items.map((item) => `<li>${escape(item)}</li>`).join('')}</ul>`;

function monthlyData() {
  const { now, projects, user } = onePageDemo();
  const reports = Object.fromEntries(projects.map(({ name, report }) => [name, report]));
  return buildData({
    month: '2026-11', scan: { projects }, reports, user, now,
    overview: {
      summary: 'Most work focused on reliable payments, mobile checkout and faster nightly imports.',
      goal: 'Improve delivery reliability while finishing the mobile settings and upgrade guide.',
      achievement: 'Shipped replay-safe retries, corrected discount rounding and reduced import run time.'
    }
  });
}

function front(data, includeCoachingLine) {
  const { projects } = data;
  const examples = projects.flatMap(({ name, report }) => report.examples.map((example) => ({ ...example, project: name })));
  const timedExamples = examples.filter(timed);
  const statusOrder = ['verified', 'recorded', 'estimated'];
  const ranked = [...timedExamples].sort((a, b) =>
    statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status) || saved(b) - saved(a));
  const top = [];
  for (const example of ranked) {
    if (top.some((item) => item.project === example.project)) continue;
    top.push(example);
    if (top.length === 3) break;
  }
  const tiles = [
    ['Estimated time saved', duration(timedExamples.reduce((total, example) => total + saved(example), 0))],
    ['Timed examples', timedExamples.length],
    ['Projects', projects.length],
    ['Active days', data.days.filter((day) => projects.some((project) => project.daily[day] > 0)).length]
  ];
  const chips = categories.map((name) => {
    const matching = examples.filter((example) => example.category === name);
    const names = [...new Set(matching.map((example) => example.project))];
    return `<li><b>${escape(name)} <strong>${matching.length}</strong></b><div class="project-tags">${names.map(projectTag).join('')}</div></li>`;
  }).join('');
  const rows = top.map((e) => `<tr>
    <td><strong>${escape(e.task)}</strong><small>${projectTag(e.project)} ${escape(e.basis)}</small></td>
    <td>${duration(e.without)}</td><td>${duration(e.withAI)}</td><td class="saved">${duration(saved(e))}</td><td>${status(e)}</td>
  </tr>`).join('');
  return `<section class="front" id="monthly" aria-label="Monthly summary">
    <dl class="tiles">${tiles.map(([label, value]) => `<div class="tile"><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>
    <section class="card">${heading('What AI was used for', '1', true)}<ul class="categories">${chips}</ul></section>
    <section class="card">${heading('Top 3 timed examples', '2', true)}
      <table class="wins"><thead><tr><th scope="col">Task and evidence</th><th scope="col">Without AI (est.)</th><th scope="col">With AI</th><th scope="col">Saved</th><th scope="col">Status</th></tr></thead>
      <tbody>${rows}</tbody></table>
    </section>
    <div class="split">
      <section class="card">${heading('What didn’t work', '3', true)}${list(projects.flatMap((p) => p.report.didntWork).slice(0, 3))}</section>
      <section class="card">${heading('Next month', '4', true)}${list(projects.flatMap((p) => p.report.nextMonth).slice(0, 3))}</section>
    </div>
    ${includeCoachingLine ? '<aside class="note"><strong>How I work with AI</strong><span>I give a failing case first, then ask AI to rerun the check when its answer misses an edge case.</span></aside>' : ''}
  </section>`;
}

function overviewAndUsage(data) {
  const bars = data.days.map((day) => data.projects.map(({ name, daily }) => ({ name, tokens: daily[day] || 0 })));
  const max = Math.max(...bars.map((bar) => bar.reduce((sum, { tokens }) => sum + tokens, 0)), 1);
  return `<div class="split" id="overview">
    <section class="card overview">${heading('Overview', '≡')}
      <dl>${Object.entries(data.overview).map(([label, text]) =>
        `<div><dt>${escape(label[0].toUpperCase() + label.slice(1))}</dt><dd>${escape(text)}</dd></div>`).join('')}</dl>
    </section>
    <section class="card" id="usage">${heading('Usage by day', '▥')}
      <p class="muted">Tokens by project</p>
      <div class="chart" role="img" aria-label="Daily token usage by project, highest for Storefront and Payments API">
        ${bars.map((bar) => `<span class="day">${bar.filter(({ tokens }) => tokens > 0).map(({ name, tokens }) =>
          `<span data-project="${escape(projectKey(name))}" style="--height:${tokens / max * 100}%"></span>`).join('')}</span>`).join('')}
      </div><div class="chart-labels"><span>1 Nov</span><span>15 Nov</span><span>30 Nov</span></div>
      <div class="project-tags">${data.projects.map(({ name }) => projectTag(name)).join('')}</div>
    </section>
  </div>`;
}

function projectCard(project) {
  const { report } = project;
  const examples = report.examples.slice(0, 3).map((example) => `<li>
    <div class="example-title"><strong>${escape(example.task)}</strong>
      <span>${timed(example) ? `<span class="saved">${duration(example.without)} → ${duration(example.withAI)}</span> ` : ''}${status(example)}</span></div>
    <p>${escape(example.detail)}</p>
  </li>`).join('');
  const tags = [...new Set(report.examples.map((example) => example.category))].join(' · ');
  return `<article class="project" data-project="${escape(projectKey(project.name))}"><h3>${escape(project.name)}</h3><p>${escape(report.summary)}</p>
    <h4>Used for</h4><p>${escape(tags)}</p><h4>Examples</h4><ul class="examples">${examples}</ul>
    ${report.didntWork.length ? `<h4>Friction</h4><p>${escape(report.didntWork[0])}</p>` : ''}
    <h4>Next month</h4><p>${escape(report.nextMonth[0])}</p></article>`;
}

function details(data) {
  const repositoryCards = data.projects.flatMap((project) => project.git.repositories.map((repo) => `
    <article class="repo" data-project="${escape(projectKey(project.name))}"><h3>${escape(repo.name)} <small class="muted">· ${repo.commits.length} commits</small></h3>
      <ul>${repo.commits.slice(0, 5).map(({ date, subject }) => `<li><time datetime="2026-11-${String(date).padStart(2, '0')}">${date} Nov</time><span>${escape(subject)}</span></li>`).join('')}</ul>
    </article>`)).join('');
  return `<div class="expanded">
    ${overviewAndUsage(data)}
    <section id="projects"><div class="projects-heading">${heading('Projects', '▦')}</div><div class="project-grid">${data.projects.map(projectCard).join('')}</div></section>
    <section class="card coaching" id="coaching">${heading('How I work with AI', '↗')}${list([
      'Keep giving the failing case and expected result up front, as in checkout rounding.',
      'State replay and device constraints early to avoid a second pass on retries or mobile changes.',
      'End each request with the check that would settle whether the change works.'
    ])}</section>
    <section id="evidence">${heading('Commit evidence', '⌁')}<div class="evidence-grid">${repositoryCards}</div></section>
    <footer class="methods">Timing compares the estimated manual effort with the logged AI-assisted effort. Both times in the queue comparison are AI estimates. All projects, timings and evidence are fictional.</footer>
  </div>`;
}

function renderSample(variant, { includeDetails = false } = {}) {
  const data = monthlyData();
  const content = variant === 'B' ? '' : variant === 'A' ? `
    <details class="card disclosure"><summary>Details <small>Projects, coaching and evidence</small></summary>
      <div class="details-body">${details(data)}</div>
    </details>
    <div class="export-options"><label><input type="checkbox" id="include-details"${includeDetails ? ' checked' : ''}> Include details when printing</label></div>` : details(data);
  const navigation = variant === 'C' ? `<nav class="toc" aria-label="Report sections">
    <a href="#monthly">Monthly summary</a><a href="#overview">Overview</a><a href="#usage">Usage</a><a href="#projects">Projects</a><a href="#coaching">Coaching</a><a href="#evidence">Evidence</a>
  </nav>` : '';
  return renderDocument(data, `<title>${title} · Design ${variant}</title><style>${css}</style></head><body>
  <header class="masthead"><div class="wrap">
    <div class="masthead-top"><p class="eyebrow">${escape(data.label)} · Fictional sample</p>
      <label class="theme">Theme <select id="theme"><option value="light">Light</option><option value="dark">Dark</option></select></label>
    </div>
    <h1>${title}</h1><p class="byline">${escape(data.user)} · ${escape(data.range)} 2026</p>
  </div></header>
  <main class="wrap">${navigation}${front(data, variant !== 'C')}${content}</main>
  <script>
    const root = document.documentElement;
    const theme = document.getElementById('theme');
    const requestedTheme = new URLSearchParams(location.search).get('theme');
    theme.value = requestedTheme === 'dark' ? 'dark' : 'light';
    root.dataset.theme = theme.value;
    theme.addEventListener('change', () => { root.dataset.theme = theme.value; });
    const details = document.querySelector('.disclosure');
    const include = document.getElementById('include-details');
    let wasOpen;
    function preparePrint() {
      root.dataset.theme = 'light';
      if (include?.checked) {
        wasOpen ??= details.open;
        details.open = true;
        root.dataset.printDetails = '';
      }
    }
    window.addEventListener('beforeprint', preparePrint);
    window.addEventListener('afterprint', () => {
      root.dataset.theme = theme.value;
      delete root.dataset.printDetails;
      if (wasOpen !== undefined) {
        details.open = wasOpen;
        wasOpen = undefined;
      }
    });
    if (location.hash === '#print') preparePrint();
  </script></body>`);
}

async function buildSamples({ pdf = false } = {}) {
  fs.mkdirSync(output, { recursive: true });
  const browser = pdf ? findBrowser() : undefined;
  for (const [variant, name] of Object.entries(variants)) {
    const htmlPath = path.join(output, name + '.html');
    fs.writeFileSync(htmlPath, renderSample(variant));
    if (pdf) await print(htmlPath, path.join(output, name + '.pdf'), browser);
  }
  if (!pdf) return;
  const staging = fs.mkdtempSync(path.join(output, 'appendix-print-'));
  const htmlPath = path.join(staging, variants.A + '.html');
  try {
    fs.writeFileSync(htmlPath, renderSample('A', { includeDetails: true }));
    await print(htmlPath, path.join(output, variants.A + '-with-details.pdf'), browser);
  } finally {
    fs.unlinkSync(htmlPath);
    fs.rmdirSync(staging);
  }
}

async function print(htmlPath, pdfPath, browser) {
  const result = await htmlToPdf({ htmlPath, pdfPath, browser });
  if (!result.ok) throw new Error(path.basename(pdfPath) + ': ' + result.error);
}

if (require.main === module) {
  buildSamples({ pdf: process.argv.includes('--pdf') }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
