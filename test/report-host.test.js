'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { listReports, loadRun, saveRun } = require('../src/report-store');

// Report tabs open for reading or editing in place; a reading tab has no edit layer.
const viewPanels = (panels) => panels.filter((p) => /id="cr-edit"/.test(p.webview.html || ''));
const { readProjectProfiles } = require('../src/project-profiles');

function loadHost(vscode, home, runModel, workerResult = () => ({ projects: [] }), overrides = {}) {
  // The Antigravity quota poll scans processes and posts on its own schedule; tests that count
  // sidebar posts must not race it, so it is off here unless a test sets the key itself.
  const workspace = vscode && vscode.workspace;
  if (workspace && typeof workspace.getConfiguration === 'function') {
    const getConfiguration = workspace.getConfiguration;
    workspace.getConfiguration = (...args) => {
      const cfg = getConfiguration(...args) || {};
      const get = typeof cfg.get === 'function' ? cfg.get.bind(cfg) : () => undefined;
      return { ...cfg, get: (key, ...rest) => {
        const value = get(key, ...rest);
        return key === 'antigravityQuota.enabled' && value === undefined ? false : value;
      } };
    };
  }
  const file = require.resolve('../extension');
  delete require.cache[file];
  const load = Module._load;
  const previousHome = process.env.CLAUDE_REPORT_HOME;
  const previousConfig = process.env.CLAUDE_CONFIG_DIR;
  const realCloud = require('../src/cloud-providers');
  const { cloudScanResult, ...moduleOverrides } = overrides;
  const defaultCloudScan = {
    providers: [{ id: 'claude', label: 'Claude Code', installed: true, connected: true, status: 'connected', planLabel: 'Pro', reason: '', supportsEffort: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }],
    modelsByProvider: { claude: [{ id: 'haiku', label: 'Haiku', tier: 'fast' }, { id: 'sonnet', label: 'Sonnet', tier: 'balanced' }, { id: 'opus', label: 'Opus', tier: 'strong' }] },
    calibrations: {},
    liveQuotas: {}
  };
  const inputs = {
    vscode,
    os: { ...os, homedir: () => home },
    worker_threads: { Worker: class extends EventEmitter {
      constructor(workerFile, { workerData }) {
        super();
        const result = path.basename(workerFile) === 'cloud-scan-worker.js'
          ? (cloudScanResult ? cloudScanResult(workerData) : defaultCloudScan)
          : workerResult(workerData, workerFile);
        queueMicrotask(() => this.emit('message', result));
      }
    } },
    './src/cloud-providers': {
      ...realCloud,
      detectProvider: () => null,
      detectCloudProviders: () => [],
      discoverProviderModels: () => [],
      runCloudProvider: runModel
    },
    './src/install': { ...require('../src/install'), migrateLegacy() {} },
    './src/live': { readLive: () => null, readHistory: () => [] },
    './src/sessions': { listSessions: () => [] },
    './src/transcript-live': { readTranscriptLive: () => null },
    './src/quota-calibration': { ...require('../src/quota-calibration'), calibrateCodex: () => ({ live: null }), readClaudeTurnEvents: () => [] },
    // The real poll would read this machine's Claude Code login and call Anthropic.
    './src/plan-usage': { getUsage: (cb) => cb(null, 'disabled', { route: 'disabled' }), lastUsageRoute: () => 'disabled' },
    ...moduleOverrides,
  };
  process.env.CLAUDE_REPORT_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  Module._load = function (name, parent, ...rest) {
    return parent?.filename === file && Object.hasOwn(inputs, name) ? inputs[name] : load.call(this, name, parent, ...rest);
  };
  try {
    return require(file);
  } finally {
    Module._load = load;
    if (previousHome === undefined) delete process.env.CLAUDE_REPORT_HOME;
    else process.env.CLAUDE_REPORT_HOME = previousHome;
    if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previousConfig;
  }
}

test('the sidebar Manage action edits, compares, and enhances a selected saved project', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'report-host-'));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const month = '2026-11';
  const date = new Date('2026-11-18T12:00:00Z');
  const report = (project) => ({ project, summary: `Original ${project} summary`, examples: [], usedFor: [], didntWork: [], nextMonth: [] });
  const projects = ['Alpha', 'Beta'].map((name) => ({ id: name.toLowerCase(), name, report: report(name) }));
  const evidence = projects.map(({ id, name }) => ({ id, name, prompts: [{ at: date.toISOString(), text: `Review the implementation for ${name}.` }] }));
  const dateRange = { from: '2026-10-31', to: '2026-11-18' };
  const data = {
    month, dateRange, projects, label: 'November 2026',
    overview: { summary: 'Original overview', goal: 'Original goal', achievement: 'Original achievement' }
  };
  const original = saveRun(home, data, {}, '<p>original</p>', date, { evidence, metadata: { cutoff: date.toISOString() } });

  let provider, receive, disposeView, reviewRange = dateRange;
  let activeReviewWorkers = 0, peakReviewWorkers = 0;
  const commands = [], documents = [], errors = [], requests = [], posts = [], previews = [], editors = [], picks = [];
  const createEditorPanel = (viewType, title, showOptions, options) => {
    const posted = [];
    let messageListener = null;
    let disposeListener = null;
    let reveals = 0;
    let disposed = false;
    const panel = {
      viewType,
      title,
      showOptions,
      options,
      posted,
      get reveals() { return reveals; },
      get disposed() { return disposed; },
      webview: {
        html: '',
        onDidReceiveMessage(fn) { messageListener = fn; },
        postMessage(msg) { posted.push(msg); return Promise.resolve(true); }
      },
      onDidDispose(fn) { disposeListener = fn; },
      reveal() { reveals += 1; },
      dispose() {
        if (disposed) return;
        disposed = true;
        if (disposeListener) disposeListener();
      },
      emitMessage(msg) { return messageListener(msg); }
    };
    editors.push(panel);
    return panel;
  };
  const vscode = {
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {} }),
      registerWebviewViewProvider: (_, value) => { provider = value; },
      createWebviewPanel: (viewType, title, showOptions, options) => {
        if (viewType === 'claudeReportReport') return createEditorPanel(viewType, title, showOptions, options);
        const panel = { viewType, title, webview: {} };
        previews.push(panel);
        return panel;
      },
      async showQuickPick(items) {
        const wanted = picks.shift();
        const find = (label) => {
          const selected = items.find((item) => (item.label || item) === label);
          assert.ok(selected, `Expected ${label} in the menu`);
          return selected;
        };
        return Array.isArray(wanted) ? wanted.map(find) : find(wanted);
      },
      async showInputBox({ title }) {
        throw new Error(`Unexpected showInputBox: ${title}`);
      },
      async showInformationMessage(message, opts, action) {
        const detail = opts && opts.detail;
        if (/^Create the /.test(message)) return action;
        if (message === 'Run a Deep prompting review?') {
          assert.match(detail, /depth · [0-9]+ model requests?./);
          return action;
        }
        assert.equal(message, 'Enhance this saved report?');
        assert.match(detail, /[0-9]+ projects?/);
        assert.match(detail, /through your Claude Code/);
        assert.match(detail, /token/i);
        return action;
      },
      showWarningMessage() {},
      showErrorMessage: (message) => errors.push(message)
    },
    commands: {
      registerCommand() {},
      async executeCommand(...args) { commands.push(args); }
    },
    workspace: {
      getConfiguration: () => ({ get: (key) => ({ reportModel: 'haiku', finalizerModel: 'opus', 'export.save': false })[key] }),
      async openTextDocument({ content }) { documents.push(JSON.parse(content)); return { uri: documents.length }; }
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1 },
    ThemeColor: class {}
  };
  const host = loadHost(vscode, home, async (request) => {
    requests.push(request);
    if (request.kind === 'deep-review') {
      assert.equal(request.model, 'haiku');
      peakReviewWorkers = Math.max(peakReviewWorkers, ++activeReviewWorkers);
      await Promise.resolve();
      activeReviewWorkers--;
      return JSON.stringify({ summary: 'Defines scope clearly.',
        strengths: [{ id: 'P1', quote: 'Review the implementation', text: 'Identifies a specific review target.' }],
        opportunities: [], rewrite: 'Review the implementation and list two test results.' });
    }
    if (request.kind === 'overview') {
      assert.equal(request.model, 'opus');
      assert.equal(activeReviewWorkers, 0);
      assert.match(request.prompt, /"promptingReviews":\[\{"project":"Alpha".*"project":"Beta"/);
      assert.doesNotMatch(request.prompt, /Review the implementation for Alpha|fixture-session/);
      return JSON.stringify({ summary: 'Reviewed both implementations.', goal: 'Improve the current work.',
        achievement: 'Recorded review targets.', promptingSummary: 'Both projects supplied clear scope.' });
    }
    return JSON.stringify({ summary: 'Cloud summary', examples: [{ task: 'Check the new behavior', basis: 'Test results' }] });
  }, (input) => {
    if (input.deepGit || input.git) return {};
    if (!input.deep) return { projects: evidence.map((p) => ({ ...p, promptCount: 1, daily: {}, totalTokens: 25, sessions: 1 })) };
    assert.deepEqual(input.dateRange, reviewRange);
    return { projects: evidence.map((p) => ({ ...p, prompts: p.prompts.map((prompt) =>
      ({ ...prompt, words: 5, source: 'codex', session: 'fixture-session' })) })) };
  });
  host.activate({ subscriptions: [] });
  provider.resolveWebviewView({
    webview: { onDidReceiveMessage(fn) { receive = fn; }, postMessage: (message) => posts.push(message) },
    onDidChangeVisibility() {}, onDidDispose(fn) { disposeView = fn; }
  });
  t.after(() => { disposeView(); host.deactivate(); });

  await receive({ cmd: 'opt', key: 'depth', value: 'deep' });
  await receive({ cmd: 'opt', key: 'estimateTime', value: true });
  await receive({ cmd: 'reportRange', mode: 'custom', from: '2026-10-30', to: '2026-11-02' });
  const configured = posts.filter(({ type }) => type === 'state').at(-1).d.export;
  assert.equal(configured.depth, 'deep');
  assert.equal(configured.estimateTime, true);
  assert.deepEqual(configured.dateRange, { from: '2026-10-30', to: '2026-11-02' });

  await receive({ cmd: 'reportRange', mode: 'custom', from: '2026-10-30', to: '2099-01-01' });
  const badRange = posts.at(-1);
  assert.equal(badRange.type, 'rangeError');
  assert.equal(badRange.text, 'Choose today or an earlier date.');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'prefs.json'), 'utf8'))['report.dateRange'], { from: '2026-10-30', to: '2026-11-02' });

  const manage = async (run, ...menu) => {
    picks.push(...menu);
    await receive({ cmd: 'manage', month, run });
    assert.deepEqual(errors, []);
    assert.deepEqual(picks, []);
  };
  await manage(original, 'Edit report');
  assert.equal(editors.length, 1);
  await manage(original, 'Edit report');
  assert.equal(editors.length, 1, 'opening the same run twice reveals the existing editor');
  assert.equal(editors[0].reveals, 1);

  await editors[0].emitMessage({ cmd: 'ready' });
  const initMsg = editors[0].posted.find((m) => m.type === 'init');
  assert.ok(initMsg);
  const draft = structuredClone(initMsg.draft);
  draft.projects[0].report.summary = 'My edited summary';
  await editors[0].emitMessage({ cmd: 'save', draft });
  assert.deepEqual(editors[0].posted.slice(1).map((m) => m.type).filter((t) => t !== 'askInfo'), ['saving', 'saved', 'init']);

  const edited = listReports(home).find(({ run }) => run !== original).run;
  const editedReport = loadRun(home, month, edited);
  assert.equal(editedReport.metadata.parentRun, original);
  assert.deepEqual(editedReport.metadata.overrides, { alpha: { summary: 'My edited summary' } });
  assert.deepEqual(loadRun(home, month, original).data, data);

  await manage(edited, 'Compare with previous revision');
  assert.equal(documents[0].projects[0].report.summary, 'Original Alpha summary');
  assert.equal(documents[1].projects[0].report.summary, 'My edited summary');
  assert.deepEqual(commands[0].slice(0, 3), ['vscode.diff', 1, 2]);

  await manage(edited, 'Enhance report', 'Selected projects', ['Alpha'], 'Claude Code', 'Sonnet', 'high');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].label, 'Alpha');
  assert.equal(requests[0].model, 'sonnet');
  assert.equal(requests[0].effort, 'high');
  assert.match(requests[0].prompt, /Review the implementation for Alpha/);
  assert.doesNotMatch(requests[0].prompt, /Review the implementation for Beta/);
  const enhanced = listReports(home).find(({ run }) => run !== original && run !== edited).run;
  const enhancedReport = loadRun(home, month, enhanced);
  assert.equal(enhancedReport.metadata.parentRun, edited);
  assert.equal(enhancedReport.metadata.provider, 'cloud');
  assert.ok(enhancedReport.metadata.events.some(({ text }) => text === 'Alpha model request completed'));
  assert.equal(enhancedReport.data.projects[0].report.summary, 'My edited summary');
  assert.equal(enhancedReport.data.projects[0].report.examples[0].task, 'Check the new behavior');
  assert.deepEqual(enhancedReport.data.projects[1], projects[1]);
  assert.equal(enhancedReport.data.overviewStale, true);
  assert.ok(posts.some(({ type }) => type === 'runStart'));
  assert.equal(viewPanels(editors).length, 0);

  await manage(original, 'Run Deep prompting review', 'Medium');
  const deep = listReports(home).find(({ metadata }) => metadata?.kind === 'deep');
  const revision = loadRun(home, month, deep.run);
  assert.equal(revision.metadata.parentRun, original);
  assert.equal(revision.metadata.effort, 'medium');
  assert.equal(revision.metadata.finalizerModel, 'opus');
  assert.equal(revision.data.promptingReview.summary, 'Both projects supplied clear scope.');
  assert.deepEqual(revision.data.dateRange, dateRange);
  assert.equal(revision.data.projects[0].promptReview.references[0].id, 'P1');
  assert.deepEqual(revision.data.projects[0].report, projects[0].report);
  const deepRequests = requests.filter(({ kind }) => kind === 'deep-review');
  assert.equal(deepRequests.length, 2);
  assert.equal(peakReviewWorkers, 2);
  assert.equal(requests.at(-1).model, 'opus');
  assert.match(deepRequests[0].prompt, /Review the implementation for Alpha/);
  assert.doesNotMatch(deepRequests[0].prompt, /Review the implementation for Beta/);
  assert.doesNotMatch(JSON.stringify(revision.data), /fixture-session/);
  assert.equal(viewPanels(editors).length, 0);
  await receive({ cmd: 'open', month, run: deep.run });
  assert.match(viewPanels(editors).at(-1).webview.html, /<h2>Coaching<\/h2>/);
  assert.equal(new Set(deepRequests.map(({ depth }) => depth)).size, 1, 'one Deep run reviews at one depth only');
  reviewRange = configured.dateRange;
  const beforeCreate = requests.length;
  await receive({ cmd: 'create', projects: ['alpha', 'beta'] });
  assert.deepEqual(errors, []);
  assert.deepEqual(requests.slice(beforeCreate).map(({ kind, model }) => [kind, model]), [
    ['project', 'haiku'], ['project', 'haiku'], ['deep-review', 'haiku'], ['deep-review', 'haiku'], ['overview', 'opus']
  ]);
  await receive({ cmd: 'reportRange', mode: 'month' });
  assert.equal(posts.filter(({ type }) => type === 'state').at(-1).d.export.dateRange, null);
});

// Opens the sidebar on a host whose scan workers answer only once openScan() is called.
function openSidebar(t, overrides = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'report-host-side-'));
  t.after(() => fs.rmSync(home, { recursive: true }));
  let openScan;
  const scanHeld = new Promise((resolve) => { openScan = resolve; });
  let provider, receive, disposeView;
  const posts = [];
  const vscode = {
    window: { createStatusBarItem: () => ({ show() {}, hide() {} }), registerWebviewViewProvider: (_, value) => { provider = value; } },
    commands: { registerCommand() {} },
    workspace: { getConfiguration: () => ({ get: () => undefined }) },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor: class {}
  };
  const start = () => {
    const host = loadHost(vscode, home, async () => '', undefined, {
      worker_threads: { Worker: class extends EventEmitter {
        constructor(workerFile) {
          super();
          if (path.basename(workerFile) === 'cloud-scan-worker.js') {
            queueMicrotask(() => this.emit('message', { providers: [], modelsByProvider: {}, calibrations: {}, liveQuotas: {} }));
          } else {
            scanHeld.then(() => this.emit('message', { projects: [] }));
          }
        }
      } },
      ...overrides,
    });
    host.activate({ subscriptions: [] });
    provider.resolveWebviewView({
      webview: { onDidReceiveMessage(fn) { receive = fn; }, postMessage: (message) => posts.push(message) },
      onDidChangeVisibility() {}, onDidDispose(fn) { disposeView = fn; }
    });
    t.after(() => { disposeView(); host.deactivate(); });
  };
  return {
    home, start, openScan,
    receive: (message) => receive(message),
    states: () => posts.filter(({ type }) => type === 'state').map(({ d }) => d),
    tick: () => new Promise(setImmediate),
  };
}

test('the sidebar posts at once and keeps a late plan-usage answer in every later post', async (t) => {
  const reading = (pct) => ({ fiveHour: { pct, resetsAt: null, seenAt: Date.now() }, sevenDay: null, updatedAt: Date.now(), stale: true });
  let live = reading(10);
  const pending = [];
  // The API answers: the files now hold the new reading, and every waiting getUsage caller hears oauth-api.
  const answer = (pct) => { live = reading(pct); pending.splice(0).forEach((cb) => cb(null, 'ok', { route: 'oauth-api' })); };
  const { start, openScan, receive, states, tick } = openSidebar(t, {
    './src/live': { readLive: () => live, readHistory: () => [] },
    './src/plan-usage': { getUsage: (cb) => { pending.push(cb); }, lastUsageRoute: () => 'none' },
  });
  start();

  // The scan is held, so the API answers while this push still waits for it.
  const first = receive({ cmd: 'ready' });
  await tick();
  assert.equal(states().length, 1, 'posted before the scan and the API finish');
  assert.equal(states()[0].live.fiveHour.pct, 10);
  answer(42);
  await tick();
  assert.equal(states().at(-1).live.fiveHour.pct, 42);
  openScan();
  await first;
  assert.equal(states().at(-1).live.fiveHour.pct, 42, 'the final post does not bring back the older reading');
  assert.deepEqual(states().at(-1).reportProjects, []);

  // The scan is cached now, so this push finishes first and the answer is posted on top of it.
  await receive({ cmd: 'ready' });
  const finished = states().length;
  answer(77);
  await tick();
  assert.equal(states().length, finished + 1);
  assert.equal(states().at(-1).live.fiveHour.pct, 77);
  assert.deepEqual(states().at(-1).reportProjects, [], 'the scan results stay');
});

test('after a restart the sidebar shows the last scan at once, then the new one, and saves it once', async (t) => {
  const side = openSidebar(t);
  const file = path.join(side.home, 'scan-cache.json');
  const monthLabel = new Date().toLocaleString('en-GB', { month: 'long', year: 'numeric' });
  const reportProjects = [{ id: 'cached', name: 'from-cache', prompts: 3, tokens: 9, eligible: true }];
  const cached = { monthLabel, metrics: { days: [], projects: [{ name: 'from-cache' }] }, metricSources: [], defaultSource: 'claude', reportProjects };
  fs.writeFileSync(file, JSON.stringify({ version: 1, savedAt: Date.now(), scan: cached }));
  side.start();

  // The scan is held: the first post already carries the saved Metrics and project list.
  const first = side.receive({ cmd: 'ready' });
  await side.tick();
  assert.equal(side.states().length, 1);
  assert.equal(side.states()[0].metrics.projects[0].name, 'from-cache');
  assert.deepEqual(side.states()[0].reportProjects, reportProjects);
  side.openScan();
  await first;
  assert.deepEqual(side.states().at(-1).reportProjects, [], 'the new scan replaces the saved one');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.scan.monthLabel, monthLabel);
  assert.deepEqual(saved.scan.reportProjects, []);
  assert.deepEqual(saved.scan.metrics.projects, []);

  // The next push reuses the same scan, so the file is not written again.
  const written = fs.statSync(file).mtimeMs;
  await side.receive({ cmd: 'ready' });
  assert.equal(fs.statSync(file).mtimeMs, written);
});

test('a scan cache older than two days is ignored', async (t) => {
  const side = openSidebar(t);
  const monthLabel = new Date().toLocaleString('en-GB', { month: 'long', year: 'numeric' });
  fs.writeFileSync(path.join(side.home, 'scan-cache.json'), JSON.stringify({ version: 1, savedAt: Date.now() - 3 * 86400e3,
    scan: { monthLabel, metrics: { days: [], projects: [{ name: 'old' }] }, reportProjects: [] } }));
  side.start();
  const first = side.receive({ cmd: 'ready' });
  await side.tick();
  assert.equal(side.states()[0].metrics, undefined);
  side.openScan();
  await first;
});

test('creating a report with a non-Claude cloud hook (codex) routes through runCloudProvider, shows subscription % without money, and records metadata', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'report-host-codex-'));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const date = new Date().toISOString();
  const projects = [{
    id: 'alpha',
    name: 'Alpha',
    baseName: 'Alpha',
    promptCount: 3,
    totalTokens: 1200,
    sessions: 1,
    daily: {},
    prompts: [
      { at: date, text: 'Refactor the parser module and add unit tests.' },
      { at: date, text: 'Fix edge case when the stream is empty.' },
      { at: date, text: 'Run the full suite to verify all checks pass.' }
    ]
  }];

  let provider, receive, disposeView;
  const posts = [], modals = [], cloudRequests = [], terminals = [], errors = [];
  const vscode = {
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {} }),
      registerWebviewViewProvider: (_, value) => { provider = value; },
      createTerminal: (options) => { terminals.push(options); return { show() {} }; },
      async showInformationMessage(message, opts, action) {
        modals.push({ message, detail: opts?.detail });
        if (/^Create the /.test(message)) return action;
        return action;
      },
      showWarningMessage() {},
      showErrorMessage: (m) => errors.push(m)
    },
    commands: { registerCommand() {}, async executeCommand() {} },
    workspace: { getConfiguration: () => ({ get: (k) => (k === 'export.save' ? false : undefined) }) },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor: class {}
  };

  let codexConnected = true;
  const host = loadHost(vscode, home, async (req) => {
    cloudRequests.push(req);
    if (req.kind === 'overview') {
      return JSON.stringify({ summary: 'Codex overview.', goal: 'Ship clean parser.', achievement: 'Added parser tests.' });
    }
    return JSON.stringify({ summary: 'Codex project summary.', examples: [{ task: 'Refactor parser', basis: 'Unit tests' }] });
  }, (input) => {
    if (input.git) return {};
    return { projects };
  }, {
    cloudScanResult: () => ({
      providers: [
        { id: 'claude', label: 'Claude Code', installed: true, connected: false, status: 'signed-out', planLabel: '', reason: 'Not signed in', supportsEffort: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'codex', label: 'Codex', installed: true, connected: codexConnected, status: codexConnected ? 'connected' : 'signed-out', planLabel: 'ChatGPT Plus', reason: '', supportsEffort: true, efforts: ['low', 'medium', 'high'],
          loginLaunch: { command: 'codex', args: ['login'] } }
      ],
      modelsByProvider: {
        codex: [
          { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini', tier: 'fast' },
          { id: 'gpt-5.4', label: 'gpt-5.4', tier: 'balanced' }
        ]
      },
      calibrations: {
        codex: {
          source: 'calibrated',
          fiveHour: { median: 70000, p25: 40000, p75: 105000, count: 4 },
          sevenDay: { median: 650000, p25: 400000, p75: 1000000, count: 3 }
        }
      },
      liveQuotas: {
        codex: {
          fiveHour: { pct: 10, resetsAt: Date.now() / 1000 + 3600, seenAt: Date.now() },
          sevenDay: { pct: 25, resetsAt: Date.now() / 1000 + 86400, seenAt: Date.now() }
        }
      }
    })
  });

  host.activate({ subscriptions: [] });
  provider.resolveWebviewView({
    webview: { onDidReceiveMessage(fn) { receive = fn; }, postMessage: (m) => posts.push(m) },
    onDidChangeVisibility() {}, onDidDispose(fn) { disposeView = fn; }
  });
  t.after(() => { disposeView(); host.deactivate(); });

  await receive({ cmd: 'ready' });
  await receive({ cmd: 'cloudScan' });
  await receive({ cmd: 'cloudPickProvider', provider: 'codex' });
  await receive({ cmd: 'cloudPickModel', provider: 'codex', role: 'project', model: 'gpt-5.4-mini', changeId: 9 });
  assert.equal(posts.at(-1).changeId, 9);
  await receive({ cmd: 'cloudPickModel', provider: 'codex', role: 'project', model: 'undiscovered', changeId: 10 });
  assert.equal(posts.at(-1).d.models.project.model, 'gpt-5.4-mini');
  await receive({ cmd: 'cloudPickEffort', provider: 'codex', role: 'overview', effort: 'high' });
  await receive({ cmd: 'cloudSignIn', provider: 'codex' });
  assert.equal(terminals.length, 0);

  await receive({ cmd: 'estimateReport', provider: 'codex', projects: ['alpha'], requestId: 11 });
  assert.equal(posts.at(-1).requestId, 11);
  assert.equal(posts.at(-1).d.requests, 2);
  await receive({ cmd: 'estimateReport', provider: 'codex', projects: [], requestId: 12 });
  assert.deepEqual(posts.at(-1), { type: 'estimate', requestId: 12, d: null });

  await receive({ cmd: 'create', projects: ['alpha'] });
  assert.deepEqual(errors, []);
  assert.equal(cloudRequests.length, 2);
  assert.ok(cloudRequests.every((r) => r.provider === 'codex'));
  assert.equal(cloudRequests[0].model, 'gpt-5.4-mini');

  const createModal = modals.find((m) => /^Create the /.test(m.message));
  assert.ok(createModal, 'confirmation modal shown');
  assert.match(createModal.message, /with Codex\?/);
  assert.match(createModal.detail, /through your Codex\./);
  assert.match(createModal.detail, /5-hour/i);
  assert.match(createModal.detail, /%/);
  assert.doesNotMatch(createModal.detail, /\$|USD/i);

  const saved = listReports(home);
  assert.equal(saved.length, 1);
  const run = loadRun(home, saved[0].month, saved[0].run);
  assert.equal(run.metadata.provider, 'cloud');
  assert.equal(run.metadata.cloudProvider, 'codex');
  assert.equal(run.metadata.planLabel, 'ChatGPT Plus');
  assert.ok(run.metadata.estimatedQuota);
  assert.equal(run.metadata.estimatedQuota.confidence, 'calibrated');
  codexConnected = false;
  await receive({ cmd: 'cloudScan' });
  await receive({ cmd: 'cloudSignIn', provider: 'codex' });
  assert.equal(terminals[0].shellPath, 'codex');
  assert.deepEqual(terminals[0].shellArgs, ['login']);
  await receive({ cmd: 'create', projects: ['alpha'] });
  assert.match(errors.at(-1), /Connect Codex/);
  assert.equal(cloudRequests.length, 2, 'a signed-out hook cannot dispatch a request');
});

test('renaming a project with remember updates project.profiles, sidebar hints, future create prompts, and enhance keeps edited overview', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'report-host-alias-'));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const date = new Date(now.getFullYear(), now.getMonth(), Math.min(now.getDate(), 15), 12, 0, 0);
  const report = (project) => ({
    project,
    summary: `Built ${project} core.`,
    examples: [],
    usedFor: [],
    didntWork: [],
    nextMonth: []
  });
  const projects = [
    { id: 'proj-folder', name: '2026-folder', baseName: '2026-folder', report: report('2026-folder') },
    { id: 'proj-beta', name: 'Beta', baseName: 'Beta', report: report('Beta') }
  ];
  const evidence = projects.map(({ id, name, baseName }) => ({
    id, name, baseName, prompts: [{ at: date.toISOString(), text: `Check ${name} behaviour.` }]
  }));
  const data = {
    month,
    projects,
    label: 'Test Period',
    overview: { summary: 'Original overview', goal: 'Original goal', achievement: 'Original achievement' }
  };
  const original = saveRun(home, data, {}, '<p>original</p>', date, { evidence, metadata: { cutoff: date.toISOString() } });

  let provider, receive, disposeView;
  const posts = [], editors = [], previews = [], picks = [], requests = [], errors = [];
  const createEditorPanel = (viewType, title) => {
    const posted = [];
    let messageListener = null;
    let disposeListener = null;
    let disposed = false;
    const panel = {
      viewType,
      title,
      posted,
      webview: {
        html: '',
        onDidReceiveMessage(fn) { messageListener = fn; },
        postMessage(msg) { posted.push(msg); return Promise.resolve(true); }
      },
      onDidDispose(fn) { disposeListener = fn; },
      reveal() {},
      dispose() {
        if (disposed) return;
        disposed = true;
        if (disposeListener) disposeListener();
      },
      emitMessage(msg) { return messageListener(msg); }
    };
    editors.push(panel);
    return panel;
  };
  const vscode = {
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {} }),
      registerWebviewViewProvider: (_, value) => { provider = value; },
      createWebviewPanel: (viewType, title) => {
        if (viewType === 'claudeReportReport') return createEditorPanel(viewType, title);
        const panel = { viewType, title, webview: {} };
        previews.push(panel);
        return panel;
      },
      async showQuickPick(items) {
        const wanted = picks.shift();
        const find = (label) => {
          const selected = items.find((item) => (item.label || item) === label);
          assert.ok(selected, `Expected ${label} in the menu`);
          return selected;
        };
        return Array.isArray(wanted) ? wanted.map(find) : find(wanted);
      },
      async showInformationMessage(message, opts, action) {
        if (/^Create the /.test(message) || message === 'Enhance this saved report?') return action;
        return action;
      },
      showWarningMessage() {},
      showErrorMessage: (m) => errors.push(m)
    },
    commands: { registerCommand() {}, async executeCommand() {} },
    workspace: { getConfiguration: () => ({ get: (k) => (k === 'export.save' ? false : undefined) }) },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1 },
    ThemeColor: class {}
  };

  const scannedProjects = [
    { id: 'proj-folder', name: '2026-folder', baseName: '2026-folder', location: 'C:/work/2026-folder', promptCount: 2, totalTokens: 500, sessions: 1, daily: {}, prompts: [{ at: date.toISOString(), text: 'Update config.' }] },
    { id: 'proj-beta', name: 'Beta', baseName: 'Beta', location: 'C:/work/beta', promptCount: 1, totalTokens: 200, sessions: 1, daily: {}, prompts: [{ at: date.toISOString(), text: 'Verify beta.' }] }
  ];
  const host = loadHost(vscode, home, async (req) => {
    requests.push(req);
    if (req.kind === 'overview') {
      return JSON.stringify({ summary: 'Model overview summary.', goal: 'Model overview goal.', achievement: 'Model overview achievement.' });
    }
    return JSON.stringify({ summary: 'Model project summary.', examples: [{ task: 'Check task', basis: 'Test output' }] });
  }, (input) => {
    if (input.git) return {};
    return { projects: scannedProjects };
  });

  host.activate({ subscriptions: [] });
  provider.resolveWebviewView({
    webview: { onDidReceiveMessage(fn) { receive = fn; }, postMessage: (m) => posts.push(m) },
    onDidChangeVisibility() {}, onDidDispose(fn) { disposeView = fn; }
  });
  t.after(() => { disposeView(); host.deactivate(); });

  // Rename with remember: true and edit overview summary
  picks.push('Edit report');
  await receive({ cmd: 'manage', month, run: original });
  assert.deepEqual(errors, []);
  await editors[0].emitMessage({ cmd: 'ready' });
  const init = editors[0].posted.find((m) => m.type === 'init');
  const draft = structuredClone(init.draft);
  draft.projects[0].name = 'Product Alpha';
  draft.projects[0].remember = true;
  draft.projects[0].replaceMentions = true;
  draft.overview.summary = 'Edited overview summary';
  await editors[0].emitMessage({ cmd: 'save', draft });
  assert.equal(editors[0].posted.filter((m) => m.type !== 'askInfo').at(-2).type, 'saved');

  // project.profiles persisted
  assert.deepEqual(readProjectProfiles(home), {
    'proj-folder': { name: 'Product Alpha', folder: '2026-folder' }
  });

  // Next ready shows the alias and folder hint in reportProjects
  await receive({ cmd: 'ready' });
  const state = posts.filter(({ type }) => type === 'state').map(({ d }) => d).findLast((d) => Array.isArray(d.reportProjects));
  const aliasedRow = state.reportProjects.find((p) => p.id === 'proj-folder');
  assert.equal(aliasedRow.name, 'Product Alpha');
  assert.equal(aliasedRow.hint, '2026-folder · C:/work/2026-folder');

  // Next create prompt uses the alias
  const beforeCreate = requests.length;
  await receive({ cmd: 'create', projects: ['proj-folder'] });
  assert.deepEqual(errors, []);
  assert.match(requests[beforeCreate].prompt, /Product Alpha/);

  // Edited run has overviewOverrides; partial and full enhance keep edited overview
  const editedRun = listReports(home).find(({ metadata }) => metadata?.kind === 'edited').run;
  const editedRec = loadRun(home, month, editedRun);
  assert.deepEqual(editedRec.metadata.overviewOverrides, { summary: 'Edited overview summary' });
  assert.equal(editedRec.data.projects[0].report.summary, 'Built Product Alpha core.');

  // Partial enhance keeps edited overview with overviewStale: true
  picks.push('Enhance report', 'Selected projects', ['Beta'], 'Claude Code', 'Sonnet', 'high');
  await receive({ cmd: 'manage', month, run: editedRun });
  assert.deepEqual(errors, []);
  const partialEnhanced = listReports(home).filter(({ metadata }) => metadata?.kind === 'enhanced').at(-1);
  const partialRec = loadRun(home, month, partialEnhanced.run);
  assert.equal(partialRec.data.overview.summary, 'Edited overview summary');
  assert.equal(partialRec.data.overview.goal, 'Original goal');
  assert.equal(partialRec.data.overviewStale, true);
  assert.deepEqual(partialRec.metadata.overviewOverrides, { summary: 'Edited overview summary' });

  // Full enhance regenerates overview and applies overviewOverrides
  picks.push('Enhance report', 'All projects', 'Claude Code', 'Sonnet', 'high');
  await receive({ cmd: 'manage', month, run: partialEnhanced.run });
  assert.deepEqual(errors, []);
  const fullEnhanced = listReports(home).filter(({ metadata }) => metadata?.kind === 'enhanced' && metadata?.parentRun === partialEnhanced.run).at(-1);
  const fullRec = loadRun(home, month, fullEnhanced.run);
  assert.equal(fullRec.data.overview.summary, 'Edited overview summary');
  assert.equal(fullRec.data.overview.goal, 'Model overview goal.');
  assert.equal(fullRec.data.overviewStale, false);
  assert.deepEqual(fullRec.metadata.overviewOverrides, { summary: 'Edited overview summary' });
});

test('WP-F1 Ask integration: revise uses overview model, comments flow into enhance/create, dispose aborts, local disables ask', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'report-host-ask-'));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const date = new Date(now.getFullYear(), now.getMonth(), Math.min(now.getDate(), 15), 12, 0, 0);
  const report = (project) => ({
    project,
    summary: `Original ${project} summary`,
    examples: [{ task: `Check ${project}`, detail: 'Verified flow', basis: 'Tests pass', status: 'verified' }],
    usedFor: ['Code review'],
    didntWork: [],
    nextMonth: []
  });
  const projects = [
    { id: 'proj-alpha', name: 'Alpha', baseName: 'Alpha', report: report('Alpha') },
    { id: 'proj-beta', name: 'Beta', baseName: 'Beta', report: report('Beta') }
  ];
  const evidence = projects.map(({ id, name, baseName }) => ({
    id, name, baseName, prompts: [{ at: date.toISOString(), text: `Refactor ${name} module and add tests.` }]
  }));
  const data = {
    month,
    projects,
    label: 'Test Period',
    overview: { summary: 'Original overview', goal: 'Original goal', achievement: 'Original achievement' }
  };
  const original = saveRun(home, data, {}, '<p>original</p>', date, { evidence, metadata: { cutoff: date.toISOString() } });

  let provider, receive, disposeView;
  const posts = [], editors = [], picks = [], requests = [], errors = [], modals = [];
  let holdAbort = false;
  let abortedObserved = false;
  let releaseHeldRequest;

  const createEditorPanel = (viewType, title) => {
    const posted = [];
    let messageListener = null;
    let disposeListener = null;
    let disposed = false;
    const panel = {
      viewType,
      title,
      posted,
      webview: {
        html: '',
        onDidReceiveMessage(fn) { messageListener = fn; },
        postMessage(msg) { posted.push(msg); return Promise.resolve(true); }
      },
      onDidDispose(fn) { disposeListener = fn; },
      reveal() {},
      dispose() {
        if (disposed) return;
        disposed = true;
        if (disposeListener) disposeListener();
      },
      emitMessage(msg) { return messageListener(msg); }
    };
    editors.push(panel);
    return panel;
  };
  const vscode = {
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {} }),
      registerWebviewViewProvider: (_, value) => { provider = value; },
      createWebviewPanel: (viewType, title) => {
        if (viewType === 'claudeReportReport') return createEditorPanel(viewType, title);
        return { viewType, title, webview: {} };
      },
      async showQuickPick(items) {
        const wanted = picks.shift();
        const find = (label) => {
          const selected = items.find((item) => (item.label || item) === label);
          assert.ok(selected, `Expected ${label} in the menu`);
          return selected;
        };
        return Array.isArray(wanted) ? wanted.map(find) : find(wanted);
      },
      async showInformationMessage(message, opts, action) {
        modals.push({ message, detail: opts?.detail });
        return action;
      },
      showWarningMessage() {},
      showErrorMessage: (m) => errors.push(m)
    },
    commands: { registerCommand() {}, async executeCommand() {} },
    workspace: { getConfiguration: () => ({ get: (k) => (k === 'export.save' ? false : undefined) }) },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1 },
    ThemeColor: class {}
  };

  const scannedProjects = [
    { id: 'proj-alpha', name: 'Alpha', baseName: 'Alpha', location: 'C:/work/alpha', promptCount: 2, totalTokens: 500, sessions: 1, daily: {}, prompts: [{ at: date.toISOString(), text: 'Update Alpha.' }] },
    { id: 'proj-beta', name: 'Beta', baseName: 'Beta', location: 'C:/work/beta', promptCount: 1, totalTokens: 200, sessions: 1, daily: {}, prompts: [{ at: date.toISOString(), text: 'Verify Beta.' }] }
  ];
  const host = loadHost(vscode, home, async (req) => {
    requests.push(req);
    if (req.kind === 'revise') {
      if (holdAbort) {
        return new Promise((_, reject) => {
          releaseHeldRequest = reject;
          req.signal.addEventListener('abort', () => {
            abortedObserved = true;
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          }, { once: true });
        });
      }
      return JSON.stringify({
        project: 'Alpha',
        summary: 'Ask-revised Alpha summary.',
        usedFor: ['Code review'],
        didntWork: [],
        nextMonth: [],
        examples: [{ id: 'e0', task: 'Check Alpha', detail: 'Verified flow', basis: 'Tests pass', status: 'verified' }],
        promptNote: ''
      });
    }
    if (req.kind === 'overview') {
      return JSON.stringify({ summary: 'Overview summary.', goal: 'Overview goal.', achievement: 'Overview achievement.' });
    }
    return JSON.stringify({ summary: 'Enhanced summary.', examples: [{ task: 'Check Alpha', basis: 'Tests pass' }] });
  }, (input) => {
    if (input.git) return {};
    return { projects: scannedProjects };
  });

  host.activate({ subscriptions: [] });
  provider.resolveWebviewView({
    webview: { onDidReceiveMessage(fn) { receive = fn; }, postMessage: (m) => posts.push(m) },
    onDidChangeVisibility() {}, onDidDispose(fn) { disposeView = fn; }
  });
  t.after(() => { disposeView(); host.deactivate(); });

  await receive({ cmd: 'ready' });
  await new Promise(setImmediate);

  // 1. Open editor, verify askInfo and kind:'revise' uses overview model ('sonnet' by default on Claude).
  picks.push('Edit report');
  await receive({ cmd: 'manage', month, run: original });
  assert.deepEqual(errors, []);
  await editors[0].emitMessage({ cmd: 'ready' });
  await new Promise(setImmediate);

  const askInfo = editors[0].posted.find((m) => m.type === 'askInfo');
  assert.ok(askInfo, 'askInfo posted on ready');
  assert.equal(askInfo.available, true);
  assert.equal(askInfo.modelLabel, 'Sonnet');
  assert.ok(askInfo.estimates?.report?.summaryLine);
  assert.equal(askInfo.estimates?.['proj-alpha']?.hasEvidence, true);

  const init = editors[0].posted.find((m) => m.type === 'init');
  const draft = structuredClone(init.draft);
  draft.projects[0].note = 'Focus on parser stability.';
  draft.projects[0].keepNote = true;

  await editors[0].emitMessage({
    cmd: 'ask',
    requestId: 'ask-1',
    scope: 'project',
    key: 'proj-alpha',
    instruction: draft.projects[0].note,
    draft
  });

  const reviseReq = requests.find((r) => r.kind === 'revise');
  assert.ok(reviseReq);
  assert.equal(reviseReq.model, 'sonnet');
  const askRes = editors[0].posted.find((m) => m.type === 'askResult');
  assert.ok(askRes);
  assert.equal(askRes.requestId, 'ask-1');
  assert.equal(askRes.draft.projects[0].report.summary, 'Ask-revised Alpha summary.');
  assert.ok(askRes.changed.includes('projects.proj-alpha.report.summary'));

  // 2. Save with the comment + appliedAskIds -> persisted in profile + metadata -> appears as userContext in Enhance & Create.
  await editors[0].emitMessage({ cmd: 'save', draft: askRes.draft, appliedAskIds: ['ask-1'] });
  const editedRun = listReports(home).find(({ metadata }) => metadata?.kind === 'edited').run;
  const editedRec = loadRun(home, month, editedRun);
  assert.equal(editedRec.metadata.projectNotes['proj-alpha'], 'Focus on parser stability.');
  assert.equal(editedRec.metadata.revisions.length, 1);
  assert.equal(editedRec.metadata.revisions[0].model, 'sonnet');
  assert.equal(readProjectProfiles(home)['proj-alpha']?.note, 'Focus on parser stability.');
  assert.doesNotMatch(JSON.stringify(editedRec.data), /Focus on parser stability\./);

  // Review comments: all in one project -> project scope with that project's evidence; two places -> report scope.
  const reboundDraft = structuredClone(editors[0].posted.filter((m) => m.type === 'init').at(-1).draft);
  const beforeComments = requests.length;
  await editors[0].emitMessage({ cmd: 'ask', requestId: 'ask-c1', draft: reboundDraft, comments: [
    { id: 'c1', anchor: { kind: 'project', k: 'proj-alpha' }, where: 'Project Alpha', text: 'Lead with the parser work.' },
    { id: 'c2', anchor: { kind: 'example', k: 'proj-alpha', i: '0' }, where: 'Project Alpha › Example 1', text: 'Shorten this.' }
  ] });
  const projectAsk = requests[beforeComments];
  assert.equal(projectAsk.kind, 'revise');
  assert.match(projectAsk.prompt, /Revise the project report card for "Alpha"/);
  assert.match(projectAsk.prompt, /## Reviewer comments[\s\S]*1\. \[Project Alpha\] Lead with the parser work\.[\s\S]*2\. \[Project Alpha › Example 1\] Shorten this\./);
  assert.match(projectAsk.prompt, /Refactor Alpha module and add tests\./);
  await editors[0].emitMessage({ cmd: 'ask', requestId: 'ask-c2', draft: reboundDraft, comments: [
    { id: 'c3', anchor: { kind: 'overview.goal' }, where: 'Overview › Goal', text: 'Name both projects.' },
    { id: 'c4', anchor: { kind: 'project', k: 'proj-beta' }, where: 'Project Beta', text: 'Mention the exports.' }
  ] });
  const reportAsk = requests[beforeComments + 1];
  assert.match(reportAsk.prompt, /Revise this monthly AI achievement report/);
  assert.match(reportAsk.prompt, /\[Overview › Goal\] Name both projects\./);
  assert.doesNotMatch(reportAsk.prompt, /Refactor (Alpha|Beta) module/);

  const beforeEnhance = requests.length;
  picks.push('Enhance report', 'Selected projects', ['Alpha'], 'Claude Code', 'Sonnet', 'high');
  await receive({ cmd: 'manage', month, run: editedRun });
  assert.deepEqual(errors, []);
  assert.match(requests[beforeEnhance].prompt, /"userContext":"Focus on parser stability\."/);

  // Create also includes project context in confirm detail and prompt.
  const beforeCreate = requests.length;
  await receive({ cmd: 'create', projects: ['proj-alpha'] });
  const createModal = modals.findLast((m) => /^Create the /.test(m.message));
  assert.match(createModal.detail, /Project context included for: Alpha\./);
  assert.match(requests[beforeCreate].prompt, /"userContext":"Focus on parser stability\."/);

  // 3. Disposing during an in-flight ask aborts the AbortSignal passed to runCloudProvider.
  holdAbort = true;
  const inflight = editors[0].emitMessage({
    cmd: 'ask',
    requestId: 'ask-abort',
    scope: 'report',
    instruction: 'Hold until disposed',
    draft: askRes.draft
  });
  await new Promise(setImmediate);
  editors[0].dispose();
  await inflight;
  assert.equal(abortedObserved, true);
  void releaseHeldRequest;

  // 4. Local mode reports askInfo.available === false.
  holdAbort = false;
  await receive({ cmd: 'localMode', mode: 'local' });
  picks.push('Edit report');
  await receive({ cmd: 'manage', month, run: editedRun });
  await editors[1].emitMessage({ cmd: 'ready' });
  await new Promise(setImmediate);
  const localAskInfo = editors[1].posted.find((m) => m.type === 'askInfo');
  assert.ok(localAskInfo);
  assert.equal(localAskInfo.available, false);
  assert.match(localAskInfo.reason, /Local|Cloud/i);
});

test('WP-H1 host integration: actualUsage, done/state/runtime log, ask usage, sessionUsage worker, and local mode', async (t) => {
  const { Worker } = require('node:worker_threads');
  const { USAGE_CAVEAT } = require('../src/usage-ledger');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'report-host-h1-'));
  t.after(() => fs.rmSync(home, { recursive: true }));

  const now = Date.now();
  const nowDate = new Date(now);
  const month = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}`;
  const promptAt = new Date(now - 3600 * 1000).toISOString();
  const resetsAt = Math.floor(now / 1000) + 10800;

  // Synthetic Claude transcript for session-usage scan-worker mode
  const claudeDir = path.join(home, '.claude');
  const projDir = path.join(claudeDir, 'projects', 'alpha-proj');
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, 'sess-alpha.jsonl'), [
    JSON.stringify({
      type: 'assistant',
      cwd: 'C:/work/Alpha',
      timestamp: new Date(now - 1800 * 1000).toISOString(),
      requestId: 'req-1',
      message: { id: 'msg-1', model: 'claude-sonnet-4-5-20250929', usage: { input_tokens: 4000, output_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 } }
    })
  ].join('\n'));
  fs.mkdirSync(path.join(home, 'live'), { recursive: true });
  fs.writeFileSync(path.join(home, 'usage-history.json'), JSON.stringify([
    { t: now - 3600 * 1000, s: 20, sr: resetsAt, w: 10, wr: resetsAt + 86400 },
    { t: now - 60 * 1000, s: 26, sr: resetsAt, w: 12, wr: resetsAt + 86400 }
  ]));

  const workerCalibrations = {
    claude: {
      fiveHour: { median: 2000, p25: 1500, p75: 2500, count: 4 },
      sevenDay: { median: 20000, p25: 15000, p75: 25000, count: 4 }
    }
  };

  // Verify real scan-worker sessionUsage mode on synthetic fixtures
  const realWorkerResult = await new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, '..', 'src', 'scan-worker.js'), {
      workerData: {
        sessionUsage: true,
        homeDir: home,
        claudeDir,
        codexDir: path.join(home, 'missing-codex'),
        controlFile: path.join(home, 'missing-control.json'),
        calibrations: workerCalibrations,
        from: now - 8 * 24 * 3600 * 1000,
        to: now
      }
    });
    w.once('message', resolve);
    w.once('error', reject);
  });
  assert.ok(realWorkerResult.sessionUsage['sess-alpha'], 'scan-worker returns sessionUsage row');
  assert.equal(realWorkerResult.sessionUsage['sess-alpha'].tokens, 7000);
  assert.ok(realWorkerResult.planUsage && Array.isArray(realWorkerResult.planUsage.providers) && realWorkerResult.planUsage.providers.length >= 1);

  // Now run host integration with fake live quota before/after + fake runCloudProvider
  let liveReading = {
    fiveHour: { pct: 31, resetsAt, seenAt: now - 120 * 1000 },
    sevenDay: { pct: 12, resetsAt: resetsAt + 86400, seenAt: now - 120 * 1000 },
    updatedAt: now - 120 * 1000,
    stale: false
  };
  let bumpQuotaOnRefresh = false;

  let provider, receive, disposeView;
  const posts = [], editors = [], picks = [], outputLines = [], errors = [];
  const createEditorPanel = (viewType, title) => {
    const posted = [];
    let messageListener = null;
    let disposeListener = null;
    const panel = {
      viewType,
      title,
      posted,
      webview: {
        html: '',
        onDidReceiveMessage(fn) { messageListener = fn; },
        postMessage(msg) { posted.push(msg); return Promise.resolve(true); }
      },
      onDidDispose(fn) { disposeListener = fn; },
      reveal() {},
      dispose() { if (disposeListener) disposeListener(); },
      emitMessage(msg) { return messageListener(msg); }
    };
    editors.push(panel);
    return panel;
  };
  const vscode = {
    window: {
      createOutputChannel: () => ({ appendLine: (line) => outputLines.push(line), show() {} }),
      createStatusBarItem: () => ({ show() {}, hide() {} }),
      registerWebviewViewProvider: (_, value) => { provider = value; },
      createWebviewPanel: (viewType, title) => {
        if (viewType === 'claudeReportReport') return createEditorPanel(viewType, title);
        return { viewType, title, webview: {} };
      },
      async showQuickPick(items) {
        const wanted = picks.shift();
        const selected = items.find((item) => (item.label || item) === wanted);
        assert.ok(selected, `Expected ${wanted} in menu`);
        return selected;
      },
      async showInformationMessage(_msg, _opts, action) { return action; },
      showWarningMessage() {},
      showErrorMessage: (m) => errors.push(m)
    },
    commands: { registerCommand() {}, async executeCommand() {} },
    workspace: { getConfiguration: () => ({ get: (k) => (k === 'export.save' ? false : undefined) }) },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1 },
    ThemeColor: class {}
  };

  const scannedProjects = [
    { id: 'proj-alpha', name: 'Alpha', baseName: 'Alpha', location: 'C:/work/Alpha', promptCount: 2, totalTokens: 500, sessions: 1, daily: {}, prompts: [{ at: promptAt, text: 'Refactor Alpha parser.' }] }
  ];

  const host = loadHost(vscode, home, async (req) => {
    if (req.kind === 'revise') {
      req.onTokenUsage?.(14000, { input: 10000, output: 800, cacheRead: 3200, cacheCreate: 0, totalInput: 13200 });
      return JSON.stringify({
        project: 'Alpha',
        summary: 'Revised Alpha summary.',
        usedFor: ['Parser work'],
        didntWork: [],
        nextMonth: [],
        examples: [],
        promptNote: ''
      });
    }
    if (req.kind === 'overview') {
      req.onTokenUsage?.(6000, { input: 5000, output: 500, cacheRead: 1000, cacheCreate: 0, totalInput: 6000 });
      return JSON.stringify({ summary: 'Overview summary.', goal: 'Overview goal.', achievement: 'Overview achievement.' });
    }
    req.onTokenUsage?.(12000, { input: 10000, output: 1000, cacheRead: 2000, cacheCreate: 0, totalInput: 12000 });
    return JSON.stringify({ summary: 'Alpha report summary.', examples: [{ task: 'Refactor parser', basis: 'Tests pass' }] });
  }, (input) => {
    if (input.sessionUsage) return realWorkerResult;
    if (input.git) return {};
    if (input.engine) return { engines: [{ engine: 'lmstudio', running: true }], models: [{ id: 'local-qwen', state: 'loaded' }], gpu: null };
    return { projects: scannedProjects };
  }, {
    cloudScanResult: () => ({
      providers: [{ id: 'claude', label: 'Claude Code', installed: true, connected: true, status: 'connected', planLabel: 'Pro', reason: '', supportsEffort: true, efforts: ['low', 'medium', 'high'] }],
      modelsByProvider: { claude: [{ id: 'haiku', label: 'Haiku', tier: 'fast' }, { id: 'sonnet', label: 'Sonnet', tier: 'balanced' }] },
      calibrations: workerCalibrations,
      liveQuotas: {}
    }),
    './src/live': { readLive: () => liveReading, readHistory: () => [] },
    './src/plan-usage': {
      getUsage: (cb) => {
        if (bumpQuotaOnRefresh) {
          const ts = Date.now() + 5;
          liveReading = {
            fiveHour: { pct: 36, resetsAt, seenAt: ts },
            sevenDay: { pct: 13, resetsAt: resetsAt + 86400, seenAt: ts },
            updatedAt: ts,
            stale: false
          };
        }
        cb(null, 'ok', { route: bumpQuotaOnRefresh ? 'oauth-api' : 'cached' });
      },
      lastUsageRoute: () => 'cached'
    },
    './src/local-report': {
      ...require('../src/local-report'),
      prepareLocal: async () => async (req) => {
        req.onTokenUsage?.(3200);
        if (req.kind === 'finalizer') {
          return JSON.stringify({ summary: 'Local overview.', goal: 'Local goal.', achievement: 'Local achievement.' });
        }
        return JSON.stringify({ summary: 'Local Alpha summary.', examples: [{ task: 'Local task', basis: 'Tests pass' }] });
      }
    }
  });

  host.activate({ subscriptions: [] });
  provider.resolveWebviewView({
    webview: { onDidReceiveMessage(fn) { receive = fn; }, postMessage: (m) => posts.push(m) },
    onDidChangeVisibility() {}, onDidDispose(fn) { disposeView = fn; }
  });
  t.after(() => { disposeView(); host.deactivate(); });

  // 1. Panel.push carries sessionUsage and planUsage
  await receive({ cmd: 'ready' });
  await new Promise(setImmediate);
  const stateWithUsage = posts.filter((m) => m.type === 'state').map((m) => m.d).findLast((d) => d.sessionUsage);
  assert.ok(stateWithUsage, 'state carries sessionUsage');
  assert.equal(stateWithUsage.sessionUsage['sess-alpha'].tokens, 7000);
  assert.ok(stateWithUsage.planUsage && Array.isArray(stateWithUsage.planUsage.providers) && stateWithUsage.planUsage.providers.length >= 1);

  // 2. Cloud create: actualUsage in metadata, done stage usage, state.reports[].usageLine, and showRuntime detail
  bumpQuotaOnRefresh = true;
  await receive({ cmd: 'create', projects: ['proj-alpha'] });
  assert.deepEqual(errors, []);

  const doneMsg = posts.findLast((m) => m.type === 'stage' && m.stage === 'done');
  assert.ok(doneMsg?.usage?.line, 'done stage carries usage.line');
  assert.ok(Array.isArray(doneMsg.usage.detail) && doneMsg.usage.detail.length >= 2);
  assert.equal(doneMsg.usage.caveat, USAGE_CAVEAT);
  assert.match(doneMsg.usage.line, /31% → 36%/);

  const cloudRun = listReports(home)[0];
  const cloudRecord = loadRun(home, month, cloudRun.run);
  const au = cloudRecord.metadata.actualUsage;
  assert.ok(au, 'metadata.actualUsage saved');
  assert.equal(au.local, false);
  assert.equal(au.provider, 'claude');
  assert.equal(au.summary.byModel.length, 2);
  assert.equal(au.summary.totals.requests, 2);
  assert.equal(au.summary.totals.tokens, 13000 + 6500);
  assert.equal(au.quota.fiveHour.before, 31);
  assert.equal(au.quota.fiveHour.after, 36);
  assert.equal(au.quota.fiveHour.measured, 5);
  assert.ok(Array.isArray(au.quota.fiveHour.estimated));

  const latestState = posts.filter((m) => m.type === 'state').at(-1).d;
  const cloudReportRow = latestState.reports.find((r) => r.run === cloudRun.run);
  assert.ok(cloudReportRow?.usageLine, 'state.reports[i] carries usageLine');
  assert.match(cloudReportRow.usageLine, /31% → 36%/);

  outputLines.length = 0;
  picks.push('Runtime log');
  await receive({ cmd: 'manage', month, run: cloudRun.run });
  assert.ok(outputLines.some((l) => l.includes('Haiku') && l.includes('units')));
  assert.ok(outputLines.some((l) => l.includes(USAGE_CAVEAT)));

  // 3. Editor Ask returns usage and saving persists revisions[i].usage without inheriting parent actualUsage
  picks.push('Edit report');
  await receive({ cmd: 'manage', month, run: cloudRun.run });
  await editors[0].emitMessage({ cmd: 'ready' });
  const init = editors[0].posted.find((m) => m.type === 'init');
  await editors[0].emitMessage({
    cmd: 'ask',
    requestId: 'ask-h1',
    scope: 'project',
    key: 'proj-alpha',
    instruction: 'Tighten summary',
    draft: init.draft
  });
  const askRes = editors[0].posted.find((m) => m.type === 'askResult');
  assert.ok(askRes?.usage?.line, 'askResult carries usage.line');
  assert.match(askRes.usage.line, /^This ask: 14k tokens · Sonnet/);

  await editors[0].emitMessage({ cmd: 'save', draft: askRes.draft, appliedAskIds: ['ask-h1'] });
  const editedMeta = listReports(home).find(({ metadata }) => metadata?.kind === 'edited');
  const editedRec = loadRun(home, month, editedMeta.run);
  assert.equal(editedRec.metadata.actualUsage, undefined, 'edited revision does not inherit parent actualUsage');
  assert.deepEqual(editedRec.metadata.revisions[0].usage, {
    model: 'sonnet',
    tokens: 14000,
    input: 10000,
    output: 800,
    cacheRead: 3200,
    cacheCreate: 0
  });

  // 4. Local mode records actualUsage.local === true and omits quota
  await receive({ cmd: 'localMode', mode: 'local' });
  await receive({ cmd: 'create', projects: ['proj-alpha'] });
  assert.deepEqual(errors, []);
  const localRun = listReports(home).find(({ metadata }) => metadata?.provider === 'local');
  assert.ok(localRun, 'local run saved');
  const localRec = loadRun(home, month, localRun.run);
  assert.equal(localRec.metadata.actualUsage.local, true);
  assert.equal(localRec.metadata.actualUsage.quota, undefined);
  assert.equal(localRec.metadata.actualUsage.summary.totals.input, 6400);
  const localDone = posts.findLast((m) => m.type === 'stage' && m.stage === 'done');
  assert.match(localDone.usage.line, /runs on this computer — no plan usage/);
});
