'use strict';

const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { Worker } = require('worker_threads');
const { readLive, SHARED_USAGE } = require('./src/live');
const { getUsage, lastUsageRoute } = require('./src/plan-usage');
const { SOURCES, labelOf, productList } = require('./src/sources');
const { detectHost, defaultSource } = require('./src/host');
const { readPlanHistory } = require('./src/plan-history');
const { planInstall, applyInstall, applyUninstall, installRuntime, migrateLegacy, isConnected, isWired, hookPathOf, pruneRuntimes } = require('./src/install');
const { writeFileAtomic } = require('./src/atomic');
const { generateReports } = require('./src/generate');
const { onePage, evidenceStatus } = require('./src/one-page');
const { buildData, renderHtml, renderDocument, withExampleHours } = require('./src/render');
const { wrapForWebview } = require('./src/webview');
const { accountUsername } = require('./src/user');
const { buildEntry, buildDeepEntry, generateOverview } = require('./src/overview');
const { buildPanelHtml, buildMetricsData } = require('./src/panel');
const { statusItems, MAX_ITEMS } = require('./src/statusbar');
const { readTranscriptLive } = require('./src/transcript-live');
const { mergeLive } = require('./src/live-merge');
const { listSessions, ageLabel, groupOf, isUuid } = require('./src/sessions');
const { resumeTarget } = require('./src/resume');
const { prepareLocal, thinkingSetting, modelInfo } = require('./src/local-report');
const { startEngine } = require('./src/local-models');
const { pickModel, fitAdvice, fittingModels } = require('./src/local-fit');
const { reportDir: storedReportDir, saveRun, loadRun, listReports, previousMonthSavings, recordReportExport } = require('./src/report-store');
const { createReportManager } = require('./src/report-management');
const { applyDraft, applyOverviewOverrides, toDraft } = require('./src/report-editor');
const { readProjectProfiles, updateProjectProfile, aliasProjects, cleanProjectNote } = require('./src/project-profiles');
const { createReportEditors } = require('./src/report-edit-panel');
const { buildRevisePrompt, resolveCommentScope, parseRevision } = require('./src/report-revise');
const { projectKey, labelProjects, captureEvidence, reviseProjects, reportsByProject, matchLegacyProject } = require('./src/report-revision');
const { reportRuntime, formatDuration } = require('./src/report-runtime');
const { applyTimeEvidence } = require('./src/time-evidence');
const { EFFORTS: DEEP_EFFORTS, SCOPE: DEEP_SCOPE, budgetFor, prepareReview } = require('./src/deep-review');
const { reviewCache, selectInlineFiles, planProjectReview, runProjectReview } = require('./src/deep-stages');
const { requestBudget, mapLimit, plannedRequests, DEEP_CONCURRENCY } = require('./src/request-budget');
const { readPrefs, writePref } = require('./src/prefs');
const { exportReport, buildMessage, defaultBody } = require('./src/export');
const { mailtoUrl } = require('./src/mail');
const { lastDaysRange, dayList, projectNameOf, gitRootOf, scrubDeep } = require('./src/scan');
const { buildDigest } = require('./src/digest');
const { estimateValue } = require('./src/api-prices');
const { pollQuota, poolGauges, loadHistory, appendHistory, cacheSizes } = require('./src/antigravity-quota');
const { findSessionFile, readSessionPrompts, searchScanPrompts, buildContextBlock } = require('./src/session-text');
const { loadMemory, saveMemory, clearMemory, isMemoryEnabled, setMemoryEnabled } = require('./src/memory');
const { recentCommits } = require('./src/git-evidence');
const { readDateRange, checkDateRange, dateRangeLabel, reportBounds } = require('./src/report-window');
const { PROVIDER_IDS, PROVIDERS, defaultCloudModels, providerEnvironment, runCloudProvider } = require('./src/cloud-providers');
const { activeQuotaWindows, freshQuotaReading, estimateQuickWorkload, estimateDeepWorkload, estimateReviseWorkload, estimateSubscriptionImpact } = require('./src/quota-estimate');
const { USAGE_CAVEAT, createUsageTally, compareRun, formatUsageLine, formatUsageDetail } = require('./src/usage-ledger');
const { calibrateCodex, readClaudeTurnEvents } = require('./src/quota-calibration');
const pkg = require('./package.json');

const HOME_DIR = process.env.CLAUDE_REPORT_HOME || path.join(os.homedir(), '.claude-report');
// One runtime folder per version: editors running different builds never overwrite each other's hook.
const RUNTIME_HOOK = path.join(HOME_DIR, 'runtime', pkg.version, 'bin', 'hook.js');
// Claude Code honours CLAUDE_CONFIG_DIR; so do we, which also keeps tests away from the real settings.json.
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const CLAUDE_SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
const STATUS_REFRESH_MS = 15000;
const SCAN_MAX_AGE_MS = 120000;
const WINDOW_DAYS = 30;
const DIGEST_DAYS = 7;
const MIN_PROMPTS = 1; // any project with prompts can be reported
const COMMANDS = { open: 'claudeReport.openMetrics', connect: 'claudeReport.installHook' };

const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const monthLabel = (month) => { const [y, m] = month.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleString('en-GB', { month: 'long', year: 'numeric' }); };
const workspaceCwd = () => {
  const f = vscode.workspace.workspaceFolders;
  return f && f[0] ? f[0].uri.fsPath : undefined;
};

// --- scanning, off the extension host thread --------------------------------

const scans = {};

function runWorker(file, workerData, signal, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(path.join(__dirname, 'src', file), { workerData });
    let timer;
    const finish = (callback, result) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      callback(result);
    };
    const abort = () => {
      finish(reject, signal.reason);
      worker.terminate().catch(() => {});
    };
    signal?.addEventListener('abort', abort, { once: true });
    // A locked or huge database must not leave the caller waiting for ever.
    if (timeoutMs > 0) timer = setTimeout(() => { finish(reject, new Error(file + ' timed out after ' + Math.round(timeoutMs / 1000) + ' s')); worker.terminate().catch(() => {}); }, timeoutMs);
    worker.once('message', (result) => finish(resolve, result));
    worker.once('error', (error) => finish(reject, error));
    worker.once('exit', (code) => finish(reject, new Error(file + ' exited without a result (' + code + ')')));
  });
}

const scanJobs = new Map();
const SCAN_TIMEOUT_MS = 120000;
const reportScanKey = (range) => range ? `range:${range.from}/${range.to}` : `month:${monthKey()}`;

// key 'month:YYYY-MM' for a calendar month, 'days' for the rolling Metrics window.
async function getScan(key, maxAgeMs = SCAN_MAX_AGE_MS, input = key === 'days' ? { days: WINDOW_DAYS } : { month: key.slice(6) }) {
  const hit = scans[key];
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.scan;
  if (!scanJobs.has(key)) {
    const job = runWorker('scan-worker.js', input, undefined, SCAN_TIMEOUT_MS).then((scan) => {
      scans[key] = { at: Date.now(), scan };
      return scan;
    }).finally(() => scanJobs.delete(key));
    scanJobs.set(key, job);
  }
  return scanJobs.get(key);
}

// --- saved reports -----------------------------------------------------------

const reportDir = (month, run = '') => storedReportDir(HOME_DIR, month, run);
const reportProjectsFrom = (ps) => aliasProjects(labelProjects(ps), readProjectProfiles(HOME_DIR));

// A saved report opens in its own tab, which switches between reading and editing in place.
function openReport(month, run = '', { edit = false } = {}) {
  try {
    if (activeEditors) return activeEditors.open(month, run, { edit });
    const data = JSON.parse(fs.readFileSync(path.join(reportDir(month, run), 'report.json'), 'utf8'));
    const panel = vscode.window.createWebviewPanel('claudeReportReport', data.title || 'AI report ' + month, vscode.ViewColumn.Active, { enableScripts: true });
    panel.webview.html = wrapForWebview(renderHtml(data));
  } catch (error) {
    log('open report: ' + (error && error.message));
    vscode.window.showErrorMessage('Claude Report: that report could not be opened.');
  }
}

// --- live numbers ------------------------------------------------------------

// Model and context from transcripts (every IDE). Plan 5h/7d come from several routes:
// OAuth usage poll and shared cache (via plan-usage), status-line hook snapshots, and windows.json.
// Newest reading wins inside readLive.
function planUsageEnabled() {
  try { return vscode.workspace.getConfiguration('claudeReport').get('planUsage.enabled') !== false; }
  catch { return true; }
}

const ANTIGRAVITY_POLL_MS = 90000;
const ANTIGRAVITY_MAX_BACKOFF_MS = 10 * 60000;

function antigravityQuotaEnabled() {
  try { return vscode.workspace.getConfiguration('claudeReport').get('antigravityQuota.enabled') !== false; }
  catch { return true; }
}

// Resolves with the route that answered: 'oauth-api' is the only one that arrives after the caller has drawn.
function refreshPlanUsageAsync() {
  return new Promise((resolve) => {
    if (!planUsageEnabled()) return resolve('disabled');
    getUsage((_data, _state, meta) => resolve(meta && meta.route), { historyDir: HOME_DIR, sharedFile: SHARED_USAGE, enabled: true });
  });
}

function currentLive() {
  const cwd = workspaceCwd();
  return mergeLive({ hook: readLive({ cwd, dir: HOME_DIR, sharedFile: SHARED_USAGE }), transcript: readTranscriptLive({ cwd }) });
}

// The last finished scan, kept on disk so that after a restart the Metrics and Report tabs show it at
// once and the new scan replaces it a moment later (Claude Control keeps metrics-cache.json for the
// same reason). It holds project names, folders, counts and token totals: no prompts.
const SCAN_CACHE_MAX_AGE_MS = 48 * 3600 * 1000;
const scanCacheFile = () => path.join(HOME_DIR, 'scan-cache.json');

function readScanCache(now = Date.now()) {
  try {
    const j = JSON.parse(fs.readFileSync(scanCacheFile(), 'utf8'));
    if (j && j.version === 1 && now - j.savedAt < SCAN_CACHE_MAX_AGE_MS && j.scan && j.scan.metrics) return j.scan;
  } catch { /* none yet or unreadable: the first scan writes it */ }
  return null;
}

function saveScanCache(scan) {
  try {
    fs.mkdirSync(HOME_DIR, { recursive: true });
    writeFileAtomic(scanCacheFile(), JSON.stringify({ version: 1, savedAt: Date.now(), scan }));
  } catch (e) { log(`scan cache: ${e && e.message}`); }
}

// The sidebar's live gauges and plan trend: part of every state post, and posted again alone when an API answer lands.
function planState() {
  return {
    live: currentLive(),
    planHistory: readPlanHistory({ dir: HOME_DIR, controlFile: path.join(path.dirname(CLAUDE_SETTINGS), 'cursor-claude-control', 'usage-history.json') })
  };
}

// --- bottom status bar -------------------------------------------------------

// Where the extension writes what it is doing, so a missing status bar can be diagnosed.
let channel = null;
function log(message) {
  try { if (channel) channel.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`); } catch { /* logging must never break anything */ }
}

let lastShown = '';

function paintStatus(slots) {
  let items;
  try {
    items = statusItems(currentLive(), COMMANDS);
  } catch (e) {
    log(`status bar: could not read live numbers: ${e && e.stack ? e.stack : e}`);
    return;
  }
  const shown = items.map((i) => i.text).join(' | ');
  if (shown !== lastShown) { lastShown = shown; log(`status bar shows: ${shown}`); }
  slots.forEach((slot, i) => {
    const it = items[i];
    if (!it) { slot.hide(); return; }
    slot.text = it.text;
    slot.color = it.color;
    slot.command = it.command;
    slot.tooltip = it.tooltip;
    slot.show();
  });
}

// Tries memory → shared cache → OAuth API → stale cache. Sync routes paint immediately;
// the OAuth route paints again when the response lands.
function refreshStatus(slots) {
  paintStatus(slots);
  if (!planUsageEnabled()) return;
  getUsage(() => paintStatus(slots), { historyDir: HOME_DIR, sharedFile: SHARED_USAGE, enabled: true });
}

// Writes the state of every live source to the Claude Report output panel and shows it.
function diagnose() {
  const cwd = workspaceCwd();
  const enabled = planUsageEnabled();
  getUsage((data, state, meta) => {
    const hook = readLive({ cwd, dir: HOME_DIR, sharedFile: SHARED_USAGE });
    const transcript = readTranscriptLive({ cwd });
    const merged = currentLive();
    const items = statusItems(merged, COMMANDS);
    log('--- diagnostics ---');
    log(`workspace: ${cwd || 'none'}`);
    log(`plan usage setting: ${enabled ? 'on' : 'off'}`);
    log(`plan usage route: ${meta && meta.route ? meta.route : lastUsageRoute()} (${state})${data ? ` five_hour=${data.five_hour && data.five_hour.utilization} seven_day=${data.seven_day && data.seven_day.utilization}` : ''}`);
    log(`hook/shared reading: ${hook ? JSON.stringify(hook) : 'none (no status-line or shared usage yet)'}`);
    log(`transcript reading: ${transcript ? JSON.stringify(transcript) : 'none (no recent Claude Code session found)'}`);
    log(`status bar would show: ${items.map((i) => i.text).join(' | ')}`);
    log('If you still see nothing, right-click the status bar and check that Claude Report is ticked.');
    if (channel) channel.show(true);
  }, { historyDir: HOME_DIR, sharedFile: SHARED_USAGE, enabled });
}

// The chained status line is a program that may have been uninstalled since.
function savedChain() {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME_DIR, 'config.json'), 'utf8')).chain || null;
  } catch {
    return null;
  }
}

function chainMissing() {
  const chain = savedChain();
  if (!chain) return false;
  const m = /^\s*"([^"]+)"|^\s*(\S+)/.exec(chain);
  const exe = m && (m[1] || m[2]);
  return !!exe && /[\\/]/.test(exe) && !fs.existsSync(exe);
}

function dropChain() {
  try {
    const file = path.join(HOME_DIR, 'config.json');
    writeFileAtomic(file, JSON.stringify({ chain: null }, null, 2) + '\n');
    vscode.window.showInformationMessage('Previous status line removed.');
  } catch (e) {
    vscode.window.showErrorMessage(`Claude Report: ${e.message}`);
  }
}

// --- local model (LM Studio or Ollama on this computer) ------------------------

const localConfig = () => {
  const p = readPrefs(HOME_DIR);
  return { enabled: p['local.enabled'] === true, engine: p['local.engine'] === 'ollama' ? 'ollama' : 'lmstudio', model: p['local.model'] || '', thinking: p['local.thinking'] === true };
};

const setLocal = async (key, value) => writePref(HOME_DIR, `local.${key}`, value);

// --- cloud hooks (signed-in CLIs + subscription quota calibration) ----------

function claudeSettingsDefaults() {
  const cfg = vscode.workspace.getConfiguration('claudeReport');
  return {
    reportModel: cfg.get('reportModel') || 'haiku',
    reportEffort: cfg.get('reportEffort') || 'medium',
    finalizerModel: cfg.get('finalizerModel') || 'sonnet',
    finalizerEffort: cfg.get('finalizerEffort') || 'high'
  };
}

function activeCloudProvider(cloudState) {
  const p = readPrefs(HOME_DIR);
  if (PROVIDER_IDS.includes(p['cloud.provider'])) return p['cloud.provider'];
  const list = connectedCloudProviders(cloudState);
  return list.find((x) => x.id === 'claude')?.id || list[0]?.id || 'claude';
}

function activeCloudModels(providerId, cloudState) {
  const p = readPrefs(HOME_DIR);
  const discovered = cloudState?.modelsByProvider?.[providerId] || [];
  const defaults = defaultCloudModels(providerId, discovered, claudeSettingsDefaults());
  const modelsMap = (p['cloud.models'] && typeof p['cloud.models'] === 'object' && !Array.isArray(p['cloud.models'])) ? p['cloud.models'] : {};
  const saved = (modelsMap[providerId] && typeof modelsMap[providerId] === 'object') ? modelsMap[providerId] : {};
  const mergeRole = (role) => {
    const d = defaults[role] || {};
    const s = (saved[role] && typeof saved[role] === 'object') ? saved[role] : {};
    const model = discovered.some((entry) => entry.id === s.model) ? s.model : (d.model || '');
    const entry = discovered.find((value) => value.id === model);
    const efforts = cloudEfforts(providerId, model, cloudState);
    const effort = [s.effort, entry?.defaultEffort, d.effort, efforts[0]].find((value) => efforts.includes(value)) || '';
    return { model, effort };
  };
  return { project: mergeRole('project'), overview: mergeRole('overview') };
}

function cloudEfforts(provider, model, cloudState) {
  const entry = cloudState?.modelsByProvider?.[provider]?.find((item) => item.id === model);
  return entry?.efforts || PROVIDERS[provider]?.efforts || [];
}

function cloudConfig(cloudState) {
  const provider = activeCloudProvider(cloudState);
  return { provider, models: activeCloudModels(provider, cloudState) };
}

const setCloud = async (key, value) => writePref(HOME_DIR, `cloud.${key}`, value);

function updateCloudModelPref(providerId, role, patch, cloudState) {
  const prefs = readPrefs(HOME_DIR);
  const allModels = (prefs['cloud.models'] && typeof prefs['cloud.models'] === 'object' && !Array.isArray(prefs['cloud.models']))
    ? { ...prefs['cloud.models'] } : {};
  const current = activeCloudModels(providerId, cloudState);
  const curProvider = (allModels[providerId] && typeof allModels[providerId] === 'object')
    ? { ...allModels[providerId] } : {};
  curProvider[role] = { ...current[role], ...(curProvider[role] || {}), ...patch };
  allModels[providerId] = curProvider;
  writePref(HOME_DIR, 'cloud.models', allModels);
}

function connectedCloudProviders(cloudState) {
  return (cloudState?.providers || []).filter((p) => p.connected && cloudState.modelsByProvider?.[p.id]?.length);
}

function cloudHookItems(cloudState) {
  const active = activeCloudProvider(cloudState);
  const items = connectedCloudProviders(cloudState).map((p) => ({
    label: p.label, id: p.id,
    description: [p.planLabel, formatHeadroom(p.id, cloudState)].filter(Boolean).join(' · ') || undefined
  }));
  return [...items.filter((item) => item.id === active), ...items.filter((item) => item.id !== active)];
}

function requireCloudHook(cloudState, provider) {
  const connection = connectedCloudProviders(cloudState).find((entry) => entry.id === provider);
  if (!connection) {
    const label = PROVIDERS[provider]?.label || 'a cloud hook';
    throw new Error(`Connect ${label} in the Connect tab, then rescan your cloud hooks.`);
  }
  return {
    cloudProvider: provider, cloudState, planLabel: connection.planLabel || '',
    models: activeCloudModels(provider, cloudState)
  };
}

function cloudLiveQuota(providerId, cloudState) {
  return providerId === 'claude' ? currentLive() : cloudState?.liveQuotas?.[providerId];
}

function formatHeadroom(providerId, cloudState) {
  return activeQuotaWindows(cloudLiveQuota(providerId, cloudState))
    .map((w) => `${w.label} ${freshQuotaReading(w) ? '' : 'last seen '}${Math.round(w.pct)}% used`).join(' · ');
}

function buildImpactEstimate({ provider, cloudState, workload }) {
  const spec = PROVIDERS[provider] || PROVIDERS.claude;
  const detected = cloudState?.providers?.find((p) => p.id === provider);
  const providerLabel = detected?.label || spec.label;
  const planLabel = detected?.planLabel || '';
  const calibration = cloudState?.calibrations?.[provider];
  const liveQuota = cloudLiveQuota(provider, cloudState);
  const alternatives = connectedCloudProviders(cloudState).filter((p) => p.id !== provider).map((p) => {
    const vals = activeQuotaWindows(cloudLiveQuota(p.id, cloudState)).filter((w) => freshQuotaReading(w)).map((w) => w.pct);
    return {
      id: p.id,
      label: p.label,
      planLabel: p.planLabel || '',
      connected: Boolean(p.connected),
      maxPct: vals.length ? Math.max(...vals) : null
    };
  });
  return estimateSubscriptionImpact({ provider, providerLabel, planLabel, workload, calibration, liveQuota, alternatives });
}

function quickWorkload(projects, route, { estimateTime, overview = true } = {}) {
  return estimateQuickWorkload(projects, {
    estimateTime, overview, provider: route.cloudProvider,
    projectModel: route.models.project.model, overviewModel: route.models.overview.model,
    projectEffort: route.models.project.effort, overviewEffort: route.models.overview.effort
  });
}

function cloudReviewContext(provider, model, cloudState) {
  const context = cloudState?.modelsByProvider?.[provider]?.find((entry) => entry.id === model)?.context;
  const setting = vscode.workspace.getConfiguration('claudeReport').get('deep.cloudContext');
  if (provider !== 'claude' && Number.isSafeInteger(context) && context >= 2048) return context;
  return Number.isSafeInteger(setting) && setting >= 2048 ? setting : 200000;
}

function quotaMetadata(impact) {
  if (!impact) return {};
  const { pct5h, pct7d, tokens, requests, requestsMax, confidence, windows } = impact;
  return { estimatedQuota: { pct5h, pct7d, tokens, requests, requestsMax, confidence, windows } };
}

function snapshotQuotaWindows(provider, cloudState) {
  if (!provider) return { fiveHour: null, sevenDay: null };
  const windows = activeQuotaWindows(cloudLiveQuota(provider, cloudState));
  return {
    fiveHour: windows.find((w) => w.id === 'fiveHour') || null,
    sevenDay: windows.find((w) => w.id === 'sevenDay') || null
  };
}

async function refreshAfterQuota(provider, cloudState) {
  if (!provider) return null;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), 5000);
    if (timer.unref) timer.unref();
  });
  const work = (async () => {
    if (provider === 'claude') {
      await refreshPlanUsageAsync();
      return snapshotQuotaWindows('claude', cloudState);
    }
    if (provider === 'codex') {
      const cal = calibrateCodex();
      return snapshotQuotaWindows('codex', {
        ...cloudState,
        liveQuotas: { ...cloudState?.liveQuotas, codex: cal?.live || null }
      });
    }
    return snapshotQuotaWindows(provider, cloudState);
  })();
  try {
    return await Promise.race([work, timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function buildActualUsage({ runtime, provider, local, cloudState, before, startedAt, cancelled = false }) {
  const endedAt = Date.now();
  const summary = runtime.usage();
  if (local) {
    const actualUsage = {
      provider: provider || 'local',
      local: true,
      startedAt,
      endedAt,
      ...(cancelled ? { cancelled: true } : {}),
      summary
    };
    return {
      actualUsage,
      usage: {
        line: formatUsageLine(summary, null, { local: true, cancelled }),
        detail: formatUsageDetail(summary, null, { local: true }),
        caveat: USAGE_CAVEAT
      }
    };
  }
  const after = await refreshAfterQuota(provider, cloudState);
  let otherUnits = 0;
  if (provider === 'claude' && startedAt) {
    try {
      otherUnits = readClaudeTurnEvents(path.join(CLAUDE_DIR, 'projects'), startedAt)
        .filter((e) => e.t <= endedAt)
        .reduce((sum, e) => sum + e.peu, 0);
    } catch { otherUnits = 0; }
  }
  const quota = compareRun({
    summary,
    before,
    after,
    calibration: cloudState?.calibrations?.[provider],
    otherUnits,
    startedAt,
    endedAt
  });
  const actualUsage = {
    provider,
    local: false,
    startedAt,
    endedAt,
    ...(cancelled ? { cancelled: true } : {}),
    summary,
    quota
  };
  return {
    actualUsage,
    usage: {
      line: formatUsageLine(summary, quota, { local: false, cancelled }),
      detail: formatUsageDetail(summary, quota, { local: false }),
      caveat: USAGE_CAVEAT
    }
  };
}

async function inspectLocal(cfg, details, signal, fit = false) {
  const result = await runWorker('local-model-worker.js', { ...cfg, details, fit }, signal);
  if (result.error) throw new Error(result.error);
  return { ...cfg, ...result };
}

const engineName = (engine) => (engine === 'ollama' ? 'Ollama' : 'LM Studio');
const engineRunning = (state, engine) => state.engines.some((item) => item.engine === engine && item.running);

// Opens the engine only because the user asked to (a button click). Never called on its own.
async function openEngine(engine) {
  const name = engineName(engine);
  const ok = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Opening ${name}…` },
    () => startEngine(engine));
  if (!ok) vscode.window.showInformationMessage(`Could not reach ${name}; open it, start its local server, and try again.`);
  return ok;
}

// Asks the user to open the server when it is down (never starts it unasked), picks a model when none
// is chosen, and asks before loading a model that does not fit the GPU memory free right now.
// Throws 'cancelled' when the user backs out.
async function resolveLocal(cfg, signal, { ask = true } = {}) {
  let state = await inspectLocal(cfg, false, signal, true);
  while (!engineRunning(state, cfg.engine)) {
    const name = engineName(cfg.engine);
    const open = `Open ${name}`;
    const choice = await vscode.window.showInformationMessage(`${name} is not open yet.`,
      { modal: true }, open, 'Recheck');
    if (choice === open) await openEngine(cfg.engine);
    else if (choice !== 'Recheck') throw new Error('cancelled');
    state = await inspectLocal(cfg, false, signal, true);
  }
  let chosen = pickModel(state.models, cfg.model);
  if (!chosen) throw new Error(cfg.model ? 'The selected model is unavailable on the local server.' : `${engineName(cfg.engine)} has no models. Download one first.`);
  if (!cfg.model) log(`no local model picked; using ${chosen.id}`);
  for (;;) {
    const advice = ask ? fitAdvice(chosen, state.gpu, state.models) : null;
    if (!advice) break;
    const use = advice.alt ? `Use ${advice.alt.id}` : null;
    const choice = await vscode.window.showInformationMessage(advice.message, { modal: true }, ...['Continue', use].filter(Boolean));
    if (choice === 'Continue') break;
    if (choice === use) { chosen = advice.alt; continue; }
    throw new Error('cancelled');
  }
  // Model details (reasoning, native endpoint) were read for the configured model only; read them for the one chosen.
  if (cfg.engine === 'ollama' && chosen.id !== cfg.model) chosen = { ...chosen, ...(await modelInfo({ engine: 'ollama', model: chosen.id }))[0] };
  const alternatives = fittingModels(state.models).map((m) => m.id);
  return { ...cfg, ...chosen, model: chosen.id, alternatives };
}

// --- sessions ---------------------------------------------------------------

// A finished report carries its coaching into the scoped prompting memory when
// the person opted in. Failures stay in the log; the report is already saved.
function rememberAdvice(data) {
  try {
    if (!isMemoryEnabled(HOME_DIR)) return;
    const advice = data && data.overview && data.overview.advice;
    if (advice) saveMemory(HOME_DIR, advice, { month: data.month || '' });
  } catch (e) {
    log(`prompting memory: ${e && e.message}`);
  }
}

function sessionRows() {
  const now = Date.now();
  try {
    return listSessions({ now }).map((s) => ({ id: s.id, title: s.title, cwd: s.cwd, project: s.project, active: s.active, status: s.status, age: ageLabel(s.updatedAt, now), group: groupOf(s, now) }));
  } catch (e) {
    log(`sessions: ${e && e.message}`);
    return [];
  }
}

function legacyHook() {
  try {
    const sl = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8')).statusLine;
    return !!(sl && typeof sl.command === 'string' && /\.ide-companio/.test(sl.command));
  } catch {
    return false;
  }
}

function claudeTerminal(cwd, text, name) {
  const t = vscode.window.createTerminal({ name: name || 'Claude', cwd: cwd && fs.existsSync(cwd) ? cwd : undefined });
  t.show();
  t.sendText(text);
}

// The Claude Code extension is always used when it is installed. The terminal command is only the
// fallback for an editor without it, and for resuming a session the panel cannot find (see resume.js).
const claudeExtension = () => !!(vscode.extensions && vscode.extensions.getExtension && vscode.extensions.getExtension('anthropic.claude-code'));

async function openInClaudeExtension(commands, ...args) {
  for (const command of commands) {
    try {
      await vscode.commands.executeCommand(command, ...args);
      return true;
    } catch (e) {
      log(`${command}: ${e && e.message}`);
    }
  }
  return false;
}

// A session from the open folder resumes in the Claude Code panel, the same command its own list uses.
// A session from another folder resumes in a terminal started in that folder, from any editor.
async function resumeSession(id, cwd, title) {
  if (!isUuid(id)) return;
  const target = resumeTarget({ here: workspaceCwd(), cwd });
  if (target.via === 'panel' && claudeExtension()) {
    if (await openInClaudeExtension(['claude-vscode.primaryEditor.open'], id)) return;
    vscode.window.showInformationMessage('Open this session from the Claude Code panel instead.');
    return;
  }
  if (target.missing) vscode.window.showWarningMessage('The folder this session ran in no longer exists, so it may not be found from here.');
  claudeTerminal(target.cwd, `claude --resume ${id}`, title ? `Claude: ${String(title).slice(0, 40)}` : 'Claude');
}

// New session: the Claude Code extension when it is installed, never the CLI in that case.
async function newSession() {
  if (claudeExtension()) {
    // newConversation only tells an already open Claude Code panel to start over, so on its own it does nothing when no
    // panel is open. primaryEditor.open always creates a fresh conversation (it is what the extension's own link handler calls).
    const opened = await openInClaudeExtension(['claude-vscode.primaryEditor.open', 'claude-vscode.editor.open', 'claude-vscode.sidebar.open']);
    if (!opened) vscode.window.showInformationMessage('Start a new session from the Claude Code panel instead.');
    return;
  }
  claudeTerminal(workspaceCwd(), 'claude');
}

// --- exporting a finished report -------------------------------------------

const EXPORT_KEYS = ['save', 'outlook', 'format', 'to', 'folder', 'includeDetails', 'estimateTime', 'depth', 'deepEffort'];
const REPORT_CHOICE_KEYS = ['estimateTime', 'depth', 'deepEffort'];

function exportOptions() {
  const c = vscode.workspace.getConfiguration('claudeReport');
  const prefs = readPrefs(HOME_DIR);
  const folder = c.get('export.folder') || '';
  const choice = (key) => prefs['report.' + key] ?? c.get('export.' + key);
  const effort = choice('deepEffort');
  return {
    save: c.get('export.save') !== false,
    outlook: c.get('export.outlook') === true,
    includeDetails: c.get('export.includeDetails') === true,
    estimateTime: choice('estimateTime') === true,
    depth: choice('depth') === 'deep' ? 'deep' : 'quick',
    deepEffort: DEEP_EFFORTS.includes(effort) ? effort : 'medium',
    dateRange: readDateRange(prefs['report.dateRange']),
    format: c.get('export.format') === 'pdf' ? 'pdf' : 'html',
    to: c.get('export.to') || '',
    folder,
    folderLabel: folder ? path.basename(folder) || folder : 'Downloads/Reports',
    subject: c.get('export.subject') || '',
    body: c.get('export.body') || ''
  };
}

async function setExportOption(key, value) {
  if (!EXPORT_KEYS.includes(key)) return;
  if (key === 'depth' && !['quick', 'deep'].includes(value)) return;
  if (key === 'deepEffort' && !DEEP_EFFORTS.includes(value)) return;
  if (REPORT_CHOICE_KEYS.includes(key)) {
    writePref(HOME_DIR, 'report.' + key, key === 'estimateTime' ? value === true : value);
    return;
  }
  await vscode.workspace.getConfiguration('claudeReport').update(`export.${key}`, value, vscode.ConfigurationTarget.Global);
}

async function pickExportFolder() {
  const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Save reports here' });
  if (picked && picked[0]) await setExportOption('folder', picked[0].fsPath);
}

// Saves or drafts a report according to the configured export options.
const exportsInProgress = new Set();

async function runExport(month, run = '', { manual = false } = {}) {
  const key = month + '/' + run;
  if (exportsInProgress.has(key)) {
    vscode.window.showInformationMessage('This report is already being exported.');
    return;
  }
  exportsInProgress.add(key);
  try {
    await exportSavedReport(month, run, manual);
  } finally {
    exportsInProgress.delete(key);
  }
}

async function exportSavedReport(month, run, manual) {
  const options = exportOptions();
  if (manual) options.save = true;
  if (!options.save && !options.outlook) return;
  let data, dir;
  try {
    dir = reportDir(month, run);
    data = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  } catch {
    vscode.window.showErrorMessage('Claude Report: that report could not be found.');
    return;
  }
  const started = Date.now();
  // Up to three projects: name the file after them, not the person.
  const names = (data.projects || []).map((p) => p.name).filter(Boolean);
  const monthly = onePage(data, evidenceStatus);
  const res = await exportReport({ monthly, month, label: data.label, user: names.length && names.length <= 3 ? names.join(' ') : data.user, overview: data.overview, htmlPath: path.join(dir, 'report.html'), htmlContent: renderDocument(data), options, home: dir, run });
  log('export ' + (run || month) + ' finished in ' + formatDuration(Math.max(0, Date.now() - started)));
  (res.notes || []).forEach((n) => log(`export: ${n}`));

  if (res.saved) {
    try { recordReportExport(HOME_DIR, month, run, res.saved); }
    catch (error) { log('export history not updated: ' + error.message); vscode.window.showWarningMessage('Report exported, but it could not be added to your export list.'); }
    void vscode.window.showInformationMessage(`Saved a copy to ${res.saved}`, 'Show in folder').then((choice) => {
      if (choice) return vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(res.saved));
    });
  } else if (options.save) {
    void vscode.window.showWarningMessage('Could not save a copy of the report.', 'Show log').then((choice) => { if (choice && channel) channel.show(true); });
  }
  if (options.outlook && res.mail && res.mail.ok === false) {
    // Outlook could not attach by itself: open a plain draft and show the file to drag in.
    const subject = buildMessage({ template: options.subject || 'AI report, {label}, {user}', month, label: data.label, user: data.user, overview: data.overview });
    const body = options.body ? buildMessage({ template: options.body, month, label: data.label, user: data.user, overview: data.overview }) : defaultBody({ label: data.label, user: data.user, overview: data.overview, monthly });
    vscode.env.openExternal(vscode.Uri.parse(mailtoUrl({ to: options.to, subject, body })));
    vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(res.attachment));
    vscode.window.showInformationMessage('Email draft opened; drag the selected file in to attach it.');
  }
}

// --- the sidebar -------------------------------------------------------------

class Panel {
  constructor(context) {
    this.context = context;
    this.view = null;
    this.stateRequest = 0;
    this.localRequest = 0;
    this.cloudState = null;
    this.cloudScanAt = 0;
    this.cloudRevision = 0;
    this.cloudJob = null;
    this.cloudError = null;
    this.signInTerminals = new Set();
    this.lastMonthScan = null;
    this.antigravityLive = null;
    this.antigravityTimer = null;
    this.antigravityMisses = 0;
    this.estimateRevision = 0;
    this.lastScan = readScanCache();
    this.savedScans = null; // the scan results last written to scan-cache.json
    this.lastState = null; // the newest full state posted, so a late plan answer can be posted on top of it
    this.reportProgress = [];
    this.editors = createReportEditors({
      vscode,
      load: (month, run) => {
        const record = loadRun(HOME_DIR, month, run);
        return { record, cutoff: originalCutoff(month, run, record), profiles: readProjectProfiles(HOME_DIR) };
      },
      save: (ctx, draft, opts) => saveEditedReport(this, ctx, draft, opts),
      ask: (ctx, req, signal) => askEditor(this, ctx, req, signal),
      describeAsk: (ctx) => describeAsk(this, ctx),
      onConnect: () => {
        vscode.commands.executeCommand('workbench.view.extension.claudeReport');
        this.post({ type: 'tab', tab: 'connect' });
      },
      log
    });
    this.reportManager = createReportManager({
      vscode, home: HOME_DIR, openReport, runExport: (month, run) => runExport(month, run, { manual: true }),
      isExporting: (month, run) => exportsInProgress.has(month + '/' + run),
      editReport: (month, run) => openReport(month, run, { edit: true }),
      enhanceReport: (month, run, record, options) => enhanceReport(this, month, run, record, options),
      deepReport: (month, run, record, options) => deepReport(this, month, run, record, options),
      showRuntime, compareReport, refresh: () => this.push(false)
    });
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = wrapForWebview(buildPanelHtml());
    // A failed write (e.g. settings.json locked by another program) is shown, never an unhandled rejection.
    view.webview.onDidReceiveMessage((m) => this.onMessage(m || {}).catch((e) => {
      log(`panel ${m && m.cmd}: ${e && e.message}`);
      vscode.window.showErrorMessage(`Claude Report: ${e && e.message}`);
    }));
    view.onDidChangeVisibility(() => { if (view.visible) this.push(false); });
    this.poll = setInterval(() => { if (this.view && this.view.visible) this.push(false); }, 15000);
    if (this.poll.unref) this.poll.unref();
    this.ensureAntigravityPoll();
    view.onDidDispose(() => { this.view = null; clearInterval(this.poll); this.stopAntigravityPoll(); });
  }

  post(m) {
    if (m.type === 'runStart') this.reportProgress = [];
    if (['runStart', 'stage', 'progress', 'running'].includes(m.type)) this.reportProgress.push(m);
    if (this.view) this.view.webview.postMessage(m);
  }

  // Draws the page again from the files on disk. A new nonce makes the editor treat it as new content.
  reset() {
    if (!this.view) return;
    this.forceNext = true;
    this.view.webview.html = wrapForWebview(buildPanelHtml());
  }

  async onMessage(m) {
    if (m.cmd === 'ready') {
      const f = this.forceNext;
      this.forceNext = false;
      if (activeReport && this.reportProgress.length) this.post({ type: 'tab', tab: 'report' });
      for (const event of this.reportProgress) this.view?.webview.postMessage(event);
      return this.push(f);
    }
    if (m.cmd === 'refresh') return this.reloadAll ? this.reloadAll() : this.push(true);
    if (m.cmd === 'create') return createReport(this, Array.isArray(m.projects) ? m.projects : undefined);
    if (m.cmd === 'manage') return this.reportManager.manage(m.month, m.run || '');
    if (m.cmd === 'editReport') return openReport(m.month, m.run || '', { edit: true });
    if (m.cmd === 'removeReport') return this.reportManager.remove(m.month, m.run || '');
    if (m.cmd === 'retryFailed') {
      try {
        const record = loadRun(HOME_DIR, m.month, m.run || '');
        if (record.data.reviewFailures?.length) return await deepReport(this, m.month, m.run || '', record, { failedOnly: true });
        return await enhanceReport(this, m.month, m.run || '', record, { failedOnly: true });
      }
      catch (error) { return vscode.window.showErrorMessage('Claude Report: ' + error.message); }
    }
    if (m.cmd === 'archivedReports') return this.reportManager.archivedReports();
    if (m.cmd === 'cancelReport') return activeReport?.abort();
    if (m.cmd === 'resume') return resumeSession(m.id, m.cwd, m.title);
    if (m.cmd === 'searchPrompts') {
      this.post({ type: 'searchResults', query: String(m.query || ''), hits: searchScanPrompts(this.lastMonthScan?.projects, m.query) });
      return;
    }
    if (m.cmd === 'sessionTimeline') {
      const file = findSessionFile(m.id);
      const row = (this.lastState?.sessions || []).find((s) => s.id === m.id);
      this.post({
        type: 'timeline', id: String(m.id || ''), title: row ? row.title : '',
        prompts: file ? readSessionPrompts(file).map((p) => ({ at: p.at, text: p.text.slice(0, 200) })) : []
      });
      return;
    }
    if (m.cmd === 'copyContext') {
      const file = findSessionFile(m.id);
      const row = (this.lastState?.sessions || []).find((s) => s.id === m.id);
      await vscode.env.clipboard.writeText(buildContextBlock({
        title: row ? row.title : '', prompts: file ? readSessionPrompts(file) : [], query: m.query
      }));
      this.post({ type: 'copied', id: String(m.id || '') });
      return;
    }
    if (m.cmd === 'projectChanges') {
      const cwd = workspaceCwd();
      const root = cwd ? gitRootOf(cwd) : '';
      this.post({ type: 'changes', ...(root ? recentCommits(root, {}) : { unavailable: true, commits: [] }) });
      return;
    }
    if (m.cmd === 'memoryEnabled') { setMemoryEnabled(HOME_DIR, m.enabled === true); return this.push(false); }
    if (m.cmd === 'memoryClear') { clearMemory(HOME_DIR); return this.push(false); }
    if (m.cmd === 'memorySave') {
      const prev = loadMemory(HOME_DIR);
      saveMemory(HOME_DIR, {
        strength: { text: m.strength }, watch: { text: m.watch }, habit: { text: m.habit }
      }, { month: (prev && prev.month) || '' });
      return this.push(false);
    }
    if (m.cmd === 'dropChain') { dropChain(); return this.push(false); }
    if (m.cmd === 'newSession') return newSession();
    if (m.cmd === 'localScan') return this.scanLocal();
    if (m.cmd === 'openEngine') { await openEngine(localConfig().engine); return this.scanLocal(); }
    if (m.cmd === 'localThinking') { await setLocal('thinking', m.enabled === true); return this.scanLocal(); }
    if (m.cmd === 'localEngine') { await setLocal('engine', m.engine === 'ollama' ? 'ollama' : 'lmstudio'); await setLocal('model', ''); return this.scanLocal(); }
    if (m.cmd === 'localPick') { await setLocal('model', String(m.model || '')); return this.scanLocal(); }
    if (m.cmd === 'localMode') { await setLocal('enabled', m.mode === 'local'); return this.scanLocal(); }
    if (m.cmd === 'cloudScan') return this.scanCloud(true);
    if (['cloudPickProvider', 'cloudPickModel', 'cloudPickEffort'].includes(m.cmd)) {
      try {
        const provider = connectedCloudProviders(this.cloudState).find((entry) => entry.id === m.provider);
        if (!provider) return;
        if (m.cmd === 'cloudPickProvider') {
          await setCloud('provider', m.provider);
          return;
        }
        if (!['project', 'overview'].includes(m.role)) return;
        const availableModels = this.cloudState.modelsByProvider?.[m.provider] || [];
        if (m.cmd === 'cloudPickModel' && availableModels.some((entry) => entry.id === m.model)) {
          updateCloudModelPref(m.provider, m.role, { model: m.model }, this.cloudState);
        }
        const model = activeCloudModels(m.provider, this.cloudState)[m.role].model;
        if (m.cmd === 'cloudPickEffort' && cloudEfforts(m.provider, model, this.cloudState).includes(m.effort)) {
          updateCloudModelPref(m.provider, m.role, { effort: m.effort }, this.cloudState);
        }
      } finally {
        this.postCloud(m.changeId);
      }
      return;
    }
    if (m.cmd === 'cloudSignIn') {
      const spec = PROVIDER_IDS.includes(m.provider) ? PROVIDERS[m.provider] : null;
      const detected = this.cloudState?.providers?.find((entry) => entry.id === m.provider);
      if (!spec || !detected?.installed || detected.connected) return;
      if (detected.loginUrl) return vscode.env.openExternal(vscode.Uri.parse(detected.loginUrl));
      if (!detected.loginLaunch) return;
      const { command, args } = detected.loginLaunch;
      const terminal = vscode.window.createTerminal({
        name: `${spec.label} sign in`, cwd: os.homedir(), shellPath: command, shellArgs: args,
        env: providerEnvironment(m.provider), strictEnv: true
      });
      this.signInTerminals.add(terminal);
      terminal.show();
      return;
    }
    if (m.cmd === 'estimateReport') {
      const d = this.computeEstimate(m);
      this.post({ type: 'estimate', requestId: m.requestId, d });
      return;
    }
    if (m.cmd === 'test') return testHook(this);
    // The folder comes from the host's own dialog, never from the webview.
    if (m.cmd === 'opt') { if (m.key !== 'folder') await setExportOption(m.key, m.value); return this.push(false); }
    if (m.cmd === 'reportRange') {
      if (m.mode === 'month') {
        writePref(HOME_DIR, 'report.dateRange', null);
        return this.push(false);
      }
      if (m.mode === 'custom') {
        const checked = checkDateRange({ from: m.from, to: m.to });
        if (checked.error) {
          this.post({ type: 'rangeError', text: checked.error });
          return;
        }
        writePref(HOME_DIR, 'report.dateRange', checked.range);
        return this.push(false);
      }
      return;
    }
    if (m.cmd === 'pickFolder') { await pickExportFolder(); return this.push(false); }
    if (m.cmd === 'export') return runExport(m.month, m.run || '', { manual: true });
    if (m.cmd === 'open') return openReport(m.month, m.run || '');
    if (m.cmd === 'connect') { await installHook(this.context); return this.push(false); }
    if (m.cmd === 'disconnect') { await uninstallHook(); return this.push(false); }
  }

  cloudPayload() {
    const cfg = cloudConfig(this.cloudState);
    const provider = cfg.provider;
    const spec = PROVIDERS[provider] || PROVIDERS.claude;
    const models = cfg.models;
    const detected = this.cloudState?.providers?.find((p) => p.id === provider);
    const providerLabel = detected?.label || spec.label;
    const planLabel = detected?.planLabel || '';
    const formatRole = (r) => `${r.model}${r.effort ? ' · ' + r.effort : ''}`;
    const providers = Array.isArray(this.cloudState?.providers)
      ? this.cloudState.providers.map((p) => ({
        id: p.id,
        label: p.label,
        installed: Boolean(p.installed),
        connected: Boolean(p.connected && this.cloudState.modelsByProvider?.[p.id]?.length),
        status: p.status,
        planLabel: p.planLabel || '',
        reason: p.reason || '',
        supportsEffort: Boolean(p.supportsEffort),
        efforts: Array.isArray(p.efforts) ? p.efforts : [],
        models: this.cloudState.modelsByProvider?.[p.id] || [],
        selection: p.connected ? activeCloudModels(p.id, this.cloudState) : undefined,
        canSignIn: Boolean(p.installed && !p.connected && (p.loginLaunch || p.loginUrl)),
        signInGuide: Boolean(p.loginUrl),
        selected: p.id === provider,
        headroom: formatHeadroom(p.id, this.cloudState)
      }))
      : [];
    return {
      provider,
      providerLabel,
      planLabel,
      project: formatRole(models.project),
      final: formatRole(models.overview),
      models,
      providers,
      loading: Boolean(this.cloudJob && !this.cloudState),
      error: this.cloudError,
      cloudRevision: this.cloudRevision
    };
  }

  postCloud(changeId) {
    const cloud = this.cloudPayload();
    if (this.lastState) this.lastState = { ...this.lastState, cloud };
    this.post({ type: 'cloud', changeId, d: cloud });
  }

  computeEstimate({ projects, depth, deepEffort, provider, estimateTime }) {
    const output = exportOptions();
    const dateKey = reportScanKey(output.dateRange);
    if (this.lastMonthScanKey !== dateKey || !this.lastMonthScan?.projects?.length || !Array.isArray(projects)) return null;
    const selectedKeys = new Set(projects);
    let selected = reportProjectsFrom(this.lastMonthScan.projects).filter((p) => p.promptCount >= MIN_PROMPTS);
    selected = selected.filter((p) => selectedKeys.has(projectKey(p)));
    if (!selected.length) return null;

    const cfg = cloudConfig(this.cloudState);
    if (provider !== cfg.provider || !connectedCloudProviders(this.cloudState).some((p) => p.id === provider)) return null;
    const models = cfg.models;
    const resolvedDepth = depth === 'deep' ? 'deep' : (depth === 'quick' ? 'quick' : output.depth);
    const resolvedDeepEffort = DEEP_EFFORTS.includes(deepEffort) ? deepEffort : output.deepEffort;

    let workload = quickWorkload(selected, { cloudProvider: provider, models }, {
      estimateTime: typeof estimateTime === 'boolean' ? estimateTime : output.estimateTime,
      overview: resolvedDepth !== 'deep'
    });
    if (resolvedDepth === 'deep') {
      // The sidebar scan contains redacted prompt excerpts. Deep scans full messages and
      // verifies context and cache hits in its own confirmation before any review request.
      const batchBudget = Math.max(256, budgetFor(cloudReviewContext(provider, models.project.model, this.cloudState)));
      const planItems = selected.map((p) => {
        const promptTokens = Array.isArray(p.prompts)
          ? Math.ceil(Buffer.byteLength(JSON.stringify(p.prompts), 'utf8') / 3) + p.prompts.length * 16
          : p.promptCount * 90;
        const contextFraction = resolvedDeepEffort === 'high' ? 0.5 : resolvedDeepEffort === 'medium' ? 0.25 : 0;
        const contextTokens = contextFraction ? Math.min(batchBudget * 0.36, Math.max(700, promptTokens * contextFraction)) : 0;
        const chunks = Math.max(1, Math.ceil(promptTokens / Math.max(256, batchBudget - contextTokens)));
        return { tokens: Math.ceil(promptTokens + contextTokens * chunks), chunks, reused: false };
      });
      const deepWl = estimateDeepWorkload(planItems, {
        provider,
        projectModel: models.project.model,
        overviewModel: models.overview.model,
        projectEffort: models.project.effort,
        overviewEffort: models.overview.effort,
        finalizer: true
      });
      workload = {
        requests: workload.requests + deepWl.requests,
        requestsMax: (workload.requestsMax ?? workload.requests) + (deepWl.requestsMax ?? deepWl.requests),
        tokensIn: workload.tokensIn + deepWl.tokensIn,
        tokensInHigh: (workload.tokensInHigh ?? workload.tokensIn) + (deepWl.tokensInHigh ?? deepWl.tokensIn),
        tokensOutLow: workload.tokensOutLow + deepWl.tokensOutLow,
        tokensOutHigh: workload.tokensOutHigh + deepWl.tokensOutHigh,
        peuLow: workload.peuLow + deepWl.peuLow,
        peuHigh: workload.peuHigh + deepWl.peuHigh
      };
    }
    return buildImpactEstimate({ provider, cloudState: this.cloudState, workload });
  }

  state() {
    const local = localConfig();
    const output = exportOptions();
    const cloud = this.cloudPayload();
    let connected = false;
    // Connected means the setting points at us AND the file it runs exists; otherwise the panel waits forever.
    try { connected = isConnected(JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8'))); } catch { /* not readable means not connected */ }
    const history = listReports(HOME_DIR, { includeArchived: true });
    return {
      version: `v${pkg.version}`,
      connected,
      monthLabel: output.dateRange ? dateRangeLabel(output.dateRange) : monthLabel(monthKey()),
      models: { project: local.enabled ? `${local.model || 'local model'} · local` : cloud.project, final: local.enabled ? 'local model' : cloud.final, local: local.enabled },
      export: output,
      sessions: sessionRows(),
      openProject: workspaceCwd() ? projectNameOf(workspaceCwd()) : null,
      hookLegacy: legacyHook(),
      localPrefs: local,
      cloud,
      estimateRevision: this.lastMonthScanKey === reportScanKey(output.dateRange) ? this.estimateRevision : null,
      chainMissing: chainMissing(),
      reports: history.filter((r) => !r.archived).map(({ month, run, label, projects, partial, metadata }) => ({
        month, run, label, projects, partial, durationMs: metadata?.durationMs, parentRun: metadata?.parentRun,
        depth: metadata?.deepPlan ? 'Deep' : undefined,
        ...(metadata?.actualUsage ? { usageLine: formatUsageLine(metadata.actualUsage.summary, metadata.actualUsage.quota, { local: metadata.actualUsage.local, cancelled: metadata.actualUsage.cancelled }) } : {})
      })),
      archivedReportCount: history.filter((r) => r.archived).length,
      planSources: SOURCES.filter((s) => s.plan).map((s) => s.id),
      antigravityLive: this.antigravityLive || null,
      memory: { enabled: isMemoryEnabled(HOME_DIR), memory: loadMemory(HOME_DIR) },
      ...planState()
    };
  }

  async scanCloud(force = false) {
    if (this.cloudJob) return this.cloudJob;
    if (!force && this.cloudState && Date.now() - this.cloudScanAt < SCAN_MAX_AGE_MS) {
      return this.cloudState;
    }
    this.cloudError = null;
    const job = (async () => {
      try {
        const res = await runWorker('cloud-scan-worker.js', { homeDir: HOME_DIR, claudeLive: currentLive() }, undefined, SCAN_TIMEOUT_MS);
        if (!Array.isArray(res?.providers)) throw new Error('No cloud hook discovery result');
        this.cloudState = res;
        this.cloudScanAt = Date.now();
        this.cloudError = null;
      } catch (e) {
        log(`cloud scan: ${e && e.message ? e.message : e}`);
        this.cloudState = null;
        this.cloudError = 'Cloud hooks could not be checked. Rescan to try again.';
      } finally {
        this.cloudJob = null;
        this.cloudRevision += 1;
        this.postCloud();
      }
      return this.cloudState;
    })();
    this.cloudJob = job;
    if (!this.cloudState) this.postCloud();
    return job;
  }

  async scanLocal() {
    const request = ++this.localRequest;
    const cfg = localConfig();
    const update = (d) => { if (request === this.localRequest) this.post({ type: 'local', d }); };
    const empty = { ...cfg, gpu: null, engines: [], models: [] };
    update({ ...empty, checking: cfg.enabled });
    if (!cfg.enabled) return;
    try {
      update(await inspectLocal(cfg, true));
    } catch (error) {
      log('local models: ' + error.message);
      update({ ...empty, error: 'Could not check the local server.' });
    }
  }

  // Antigravity quota polling. Independent of push(): it posts only live data,
  // only over a full state the webview already holds, and backs off while no
  // server answers. Never blocks the sidebar.
  ensureAntigravityPoll() {
    if (this.antigravityTimer) return;
    const tick = async () => {
      this.antigravityTimer = null;
      try { await this.refreshAntigravity(); } catch (e) { log(`antigravity quota: ${e && e.message}`); }
      if (!this.view) return;
      const ok = this.antigravityLive && this.antigravityLive.state === 'ok';
      const delay = ok ? ANTIGRAVITY_POLL_MS
        : Math.min(ANTIGRAVITY_POLL_MS * 2 ** Math.min(this.antigravityMisses || 0, 3), ANTIGRAVITY_MAX_BACKOFF_MS);
      this.antigravityTimer = setTimeout(tick, delay);
      if (this.antigravityTimer.unref) this.antigravityTimer.unref();
    };
    void tick();
  }

  stopAntigravityPoll() {
    if (this.antigravityTimer) { clearTimeout(this.antigravityTimer); this.antigravityTimer = null; }
  }

  async refreshAntigravity() {
    if (!antigravityQuotaEnabled()) {
      this.antigravityLive = null;
      return;
    }
    const res = await pollQuota();
    if (!res || res.state !== 'ok') {
      this.antigravityMisses = (this.antigravityMisses || 0) + 1;
      this.antigravityLive = { state: (res && res.state) || 'error' };
    } else {
      this.antigravityMisses = 0;
      const gauges = poolGauges(res.pools, res.models);
      let history = {};
      try {
        history = appendHistory(loadHistory(HOME_DIR), gauges);
        fs.mkdirSync(HOME_DIR, { recursive: true });
        writeFileAtomic(path.join(HOME_DIR, 'antigravity-history.json'), JSON.stringify(history));
      } catch (e) { log(`antigravity history: ${e && e.message}`); }
      const cutoff = Date.now() - 24 * 3600 * 1000;
      const recent = {};
      for (const [id, points] of Object.entries(history)) {
        // 24h at one point per 5 minutes is 288 points; 500 leaves headroom for missed polls and backoff.
        const kept = (Array.isArray(points) ? points : []).filter((p) => p && p.t >= cutoff).slice(-500);
        if (kept.length) recent[id] = kept;
      }
      let caches = { app: '', brain: 0, conversations: 0 };
      try { caches = cacheSizes(); } catch (e) { log(`antigravity cache: ${e && e.message}`); }
      this.antigravityLive = {
        state: 'ok', pools: gauges, credits: res.credits, planTier: res.planTier,
        history: recent, caches
      };
    }
    const hadState = !!this.lastState;
    this.lastState = { ...(this.lastState || {}), antigravityLive: this.antigravityLive };
    if (hadState) this.post({ type: 'state', d: this.lastState });
  }

  async push(force) {
    const request = ++this.stateRequest;
    // Post at once from local data so a slow network cannot stall Connect or the toggles. Cached routes
    // have already updated the files by the time state() reads them. An API answer that lands later
    // re-posts only the plan numbers, and the final post below carries them too instead of older ones.
    let freshPlan = null;
    refreshPlanUsageAsync().then((route) => {
      if (route !== 'oauth-api' || request !== this.stateRequest) return;
      try {
        freshPlan = planState();
        this.cloudRevision += 1;
        if (this.lastState) {
          this.lastState = { ...this.lastState, ...freshPlan, cloud: this.cloudPayload() };
          this.post({ type: 'state', d: this.lastState });
        }
      } catch (e) { log(`plan usage refresh: ${e && e.message ? e.message : e}`); }
    });
    void this.scanCloud(Boolean(force));
    const base = this.state();
    if (this.lastScan?.monthLabel === base.monthLabel) Object.assign(base, this.lastScan);
    this.lastState = { ...base };
    this.post({ type: 'state', d: this.lastState });
    let scanned = null;
    try {
      const dateRange = base.export.dateRange;
      const month = dateRange ? dateRange.to.slice(0, 7) : monthKey();
      const key = reportScanKey(dateRange);
      const maxAge = force ? 0 : SCAN_MAX_AGE_MS;
      const [scan, monthScan, digestScan, todayScan, su] = await Promise.all([
        getScan('days', maxAge),
        getScan(key, maxAge, { month, dateRange }),
        getScan('digest', maxAge, { days: DIGEST_DAYS }).catch(() => null),
        getScan('digestToday', maxAge, { days: 1 }).catch(() => null),
        getScan('sessionUsage', maxAge, {
          sessionUsage: true,
          homeDir: HOME_DIR,
          claudeDir: CLAUDE_DIR,
          controlFile: path.join(CLAUDE_DIR, 'cursor-claude-control', 'usage-history.json'),
          calibrations: this.cloudState?.calibrations || {}
        }).catch(() => null)
      ]);
      scanned = [scan, monthScan, digestScan, todayScan, su];
      if (request !== this.stateRequest) return;
      base.antigravityLive = this.antigravityLive || null;
      if (su && (su.sessionUsage || su.planUsage)) {
        for (const row of Object.values(su.sessionUsage || {})) {
          const models = {};
          const totals = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 };
          for (const m of row.models || []) {
            models[m.model] = (models[m.model] || 0) + (m.input || 0) + (m.output || 0) + (m.cacheRead || 0) + (m.cacheCreate || 0);
            totals.input += m.input || 0;
            totals.output += m.output || 0;
            totals.cacheRead += m.cacheRead || 0;
            totals.cacheCreate += m.cacheCreate || 0;
          }
          const v = estimateValue(models, totals);
          row.usd = v.coverage >= 0.5 && v.value > 0 ? +v.value.toFixed(2) : null;
        }
        base.sessionUsage = su.sessionUsage;
        base.planUsage = su.planUsage;
        const codex = (su.planUsage?.providers || []).find((p) => p.provider === 'codex');
        if (codex?.current) {
          base.codexLive = {
            fiveHour: { pct: codex.current.endPct, resetsAt: codex.current.resetsAt },
            sevenDay: codex.week ? { pct: codex.week.endPct, resetsAt: codex.week.resetsAt } : null
          };
        }
      }
      if (this.lastMonthScan !== monthScan || this.lastMonthScanKey !== key) this.estimateRevision += 1;
      this.lastMonthScan = monthScan;
      this.lastMonthScanKey = key;
      base.estimateRevision = this.estimateRevision;
      base.reportProjects = reportProjectsFrom(monthScan.projects).filter((p) => p.promptCount > 0)
        .map((p) => ({
          id: p.id,
          name: p.name,
          hint: p.folderLabel ? [p.folderLabel, p.location].filter(Boolean).join(' · ') : (p.name === p.baseName ? undefined : p.location),
          prompts: p.promptCount,
          tokens: p.totalTokens,
          eligible: p.promptCount >= MIN_PROMPTS
        }));
      const { from, to } = lastDaysRange(WINDOW_DAYS);
      const cwd = workspaceCwd();
      const metrics = {
        days: dayList(from, to),
        openProject: cwd ? projectNameOf(cwd) : null
      };
      base.metrics = buildMetricsData({ ...metrics, projects: scan.projects });
      const digestLabels = Object.fromEntries(SOURCES.map((s) => [s.id, s.label]));
      const weekRange = lastDaysRange(DIGEST_DAYS);
      const weekDays = dayList(weekRange.from, weekRange.to);
      if (digestScan) {
        base.digest = buildDigest(digestScan, { days: weekDays, labels: digestLabels });
      }
      // Card datasets per range tab and per source tab. Month reuses the 30-day
      // scan; Project slices the 7-day scan to the open project when it has
      // activity. Per-source entries carry no source split of their own.
      const digests = { all: {} };
      const day = lastDaysRange(1);
      const todayDays = dayList(day.from, day.to);
      const monthDays = dayList(from, to);
      const sliceOpen = (list, open) => (open ? (list || []).filter((p) => p.name === open) : []);
      if (todayScan) digests.all.today = buildDigest(todayScan, { days: todayDays, labels: digestLabels });
      if (digestScan) {
        digests.all.week = base.digest;
        const open = cwd ? projectNameOf(cwd) : '';
        const sliced = sliceOpen(digestScan.projects, open);
        if (sliced.length) {
          const sources = {};
          for (const [id, list] of Object.entries(digestScan.sources || {})) {
            const s = sliceOpen(list, open);
            if (s.length) sources[id] = s;
          }
          digests.all.project = { ...buildDigest({ projects: sliced, sources }, { days: weekDays, labels: digestLabels }), project: open };
        }
      }
      if (scan) digests.all.month = buildDigest(scan, { days: monthDays, labels: digestLabels });
      const present = new Set();
      for (const s of [digestScan, todayScan, scan]) for (const id of Object.keys((s && s.sources) || {})) present.add(id);
      for (const id of present) {
        const entry = {};
        const t = ((todayScan && todayScan.sources) || {})[id] || [];
        const w = ((digestScan && digestScan.sources) || {})[id] || [];
        const m = ((scan && scan.sources) || {})[id] || [];
        if (t.length) entry.today = buildDigest({ projects: t, sources: {} }, { days: todayDays, labels: digestLabels });
        if (w.length) {
          entry.week = buildDigest({ projects: w, sources: {} }, { days: weekDays, labels: digestLabels });
          const open = cwd ? projectNameOf(cwd) : '';
          const p = sliceOpen(w, open);
          if (p.length) entry.project = { ...buildDigest({ projects: p, sources: {} }, { days: weekDays, labels: digestLabels }), project: open };
        }
        if (m.length) entry.month = buildDigest({ projects: m, sources: {} }, { days: monthDays, labels: digestLabels });
        if (Object.keys(entry).length) digests[id] = entry;
      }
      if (Object.keys(digests.all).length) base.digests = digests;
      const plan = new Set(SOURCES.filter((s) => s.plan).map((s) => s.id));
      base.metricSources = Object.entries(scan.sources || {}).map(([id, projects]) => ({
        id, label: labelOf(id), plan: plan.has(id),
        metrics: buildMetricsData({
          ...metrics, projects,
          showUsageTrend: plan.has(id)
        })
      }));
      // The tab opened first until the user picks one: the editor's own agent, else Claude.
      base.defaultSource = defaultSource(detectHost(vscode.env && vscode.env.appName),
        base.metricSources.map((s) => s.id), { claudeInstalled: claudeExtension() });
    } catch (e) {
      base.metrics = null;
      base.error = String(e.message);
    }
    if (request !== this.stateRequest) return;
    if (freshPlan) Object.assign(base, freshPlan);
    base.cloud = this.cloudPayload();
    this.lastScan = {
      monthLabel: base.monthLabel,
      metrics: base.metrics,
      digest: base.digest,
      digests: base.digests,
      metricSources: base.metricSources,
      defaultSource: base.defaultSource,
      reportProjects: base.reportProjects,
      ...(base.sessionUsage !== undefined ? { sessionUsage: base.sessionUsage } : {}),
      ...(base.planUsage !== undefined ? { planUsage: base.planUsage } : {}),
      ...(base.codexLive !== undefined ? { codexLive: base.codexLive } : {})
    };
    // Scans are reused for two minutes, so most pushes bring nothing new to save.
    if (scanned && base.metrics && !(this.savedScans && scanned.every((s, i) => s === this.savedScans[i]))) {
      this.savedScans = scanned;
      saveScanCache(this.lastScan);
    }
    this.lastState = base;
    this.post({ type: 'state', d: base });
  }
}

// --- commands ----------------------------------------------------------------

// The absolute node the status line will run with, so it does not depend on Claude Code's shell PATH.
function resolveNode() {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true });
    return out.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null;
  } catch {
    return null;
  }
}

async function installHook(context) {
  const nodePath = resolveNode();
  if (!nodePath) {
    vscode.window.showErrorMessage('Node.js is required to connect Claude Code; install it and try again.');
    return;
  }
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8')); } catch { /* applyInstall reports unreadable files */ }
  const plan = planInstall(settings, RUNTIME_HOOK, nodePath);
  if (plan.error) { vscode.window.showErrorMessage(`Claude Report: ${plan.error}`); return; }
  if (plan.already) {
    // settings.json can point at us while the runtime copy is gone; Connect must still repair it.
    try {
      installRuntime(context.extensionPath, HOME_DIR);
      vscode.window.showInformationMessage('Claude Code is already connected.');
    } catch (e) {
      log(`could not write ${RUNTIME_HOOK}: ${e.message}`);
      vscode.window.showErrorMessage('Could not update the Claude Code hook files.');
    }
    return;
  }

  log('connect: ' + plan.changes.join('; '));
  const ok = await vscode.window.showInformationMessage(
    'Connect Claude Code to show live plan usage? Your settings are backed up first.',
    { modal: true }, 'Connect');
  if (ok !== 'Connect') return;
  try {
    const hookPath = installRuntime(context.extensionPath, HOME_DIR);
    applyInstall({ settingsPath: CLAUDE_SETTINGS, hookPath, nodePath, configDir: HOME_DIR });
    vscode.window.showInformationMessage('Connected. Status appears after the next Claude Code response.');
  } catch (e) {
    vscode.window.showErrorMessage(`Claude Report: ${e.message}`);
  }
}

async function uninstallHook() {
  try {
    const res = applyUninstall({ settingsPath: CLAUDE_SETTINGS, configDir: HOME_DIR });
    vscode.window.showInformationMessage(res && res.note ? "Claude Code wasn't connected to Claude Report." : 'Disconnected. Your previous status line is back.');
  } catch (e) {
    vscode.window.showErrorMessage(`Claude Report: ${e.message}`);
  }
}

// Runs the exact command stored in settings.json with a sample status line, the way Claude Code would.
function testHook(panel) {
  const lines = [];
  let ok = false;
  try {
    const settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8'));
    const command = settings.statusLine && settings.statusLine.command;
    if (!command) throw new Error('settings.json has no status line command');
    const sample = JSON.stringify({ session_id: 'selftest', cwd: HOME_DIR, model: { display_name: 'Test' }, context_window: { used_percentage: 12 } });
    const started = Date.now();
    const r = spawnSync(command, { shell: true, input: sample, encoding: 'utf8', timeout: 5000, windowsHide: true });
    lines.push(`The command ran in ${Date.now() - started} ms (exit ${r.status}).`);
    lines.push(`It printed: ${String(r.stdout || '').replace(/\u001b\[[0-9;]*m/g, '').trim().slice(0, 80) || 'nothing'}`);
    // The saved command may still be the old Companio copy, which writes to the old folder.
    const snaps = [path.join(HOME_DIR, 'live', 'selftest.json'), path.join(os.homedir(), '.ide-companio', 'live', 'selftest.json')];
    const wrote = snaps.some((p) => fs.existsSync(p));
    snaps.forEach((p) => { try { fs.unlinkSync(p); } catch { /* removed or never written */ } });
    if (/\.ide-companio/.test(command)) lines.push('This still runs the old Companio copy. Press Update the hook.');
    lines.push(wrote ? 'It saved a reading: yes.' : 'It saved a reading: no. Check the Node path in the command.');
    ok = r.status === 0 && wrote;
    lines.push(ok ? 'The hook works. Now send a message in Claude Code: if Last reading never changes, your Claude Code is not running status lines.' : 'The hook failed.');
  } catch (e) {
    lines.push(e.message);
  }
  panel.post({ type: 'test', ok, lines });
}

let activeReport;

async function runReportTask(panel, operation, work) {
  if (activeReport) {
    vscode.window.showInformationMessage('A report is already being written.');
    return;
  }
  const controller = new AbortController();
  activeReport = controller;
  const runtime = reportRuntime(panel, controller.signal, log, operation);
  try {
    await work(runtime);
  } catch (error) {
    // 'cancelled': the user closed the GPU-memory prompt before a local load.
    if (controller.signal.aborted || error.message === 'cancelled') {
      // Before start() the sidebar still shows the previous run; 'cancelled' would replace its Open report.
      if (runtime.started) {
        let details;
        if (runtime.usage().totals.requests > 0 && runtime.usageContext) {
          try {
            const { usage } = await buildActualUsage({ runtime, ...runtime.usageContext, cancelled: true });
            details = { usage };
          } catch { /* best effort on cancel */ }
        }
        runtime.stage('cancelled', 'Report cancelled', details);
      }
    } else {
      const message = scrubDeep(error.message || String(error));
      runtime.stage('error', message);
      vscode.window.showErrorMessage('Claude Report: ' + message);
    }
  } finally {
    activeReport = undefined;
    if (runtime.started) {
      runtime.event('Finished', runtime.metadata().durationMs);
      panel.post({ type: 'running', on: false });
    }
  }
}

async function createReport(panel, keys) {
  const output = exportOptions();
  const { depth, deepEffort } = output;
  let saved;
  await runReportTask(panel, 'create', async (runtime) => { saved = await writeReport(panel, keys, runtime, output); });
  if (!saved) return;
  if (depth === 'deep') {
    const record = loadRun(HOME_DIR, saved.month, saved.run);
    const deepRun = await deepReport(panel, saved.month, saved.run, record, { effort: deepEffort, finalizeOverview: true, route: saved.route });
    if (deepRun) await runExport(saved.month, deepRun);
    return;
  }
  await runExport(saved.month, saved.run);
}

function cloudRunnerFor({ cloudProvider, cloudState }) {
  return (req) => runCloudProvider({ ...req, provider: cloudProvider, modelEfforts: cloudEfforts(cloudProvider, req.model, cloudState) });
}

async function runProjectReports(projects, route, runtime) {
  runtime.signal.throwIfAborted();
  let { project, overview } = route.models || {};
  const { cloudProvider, planLabel } = route;
  let baseRun;
  const source = route.local ? 'local' : 'cloud';
  let engine, thinking, context;
  if (route.local) {
    runtime.stage('gathering', 'Preparing local model');
    const target = route.target || await resolveLocal(route.local, runtime.signal);
    runtime.signal.throwIfAborted();
    engine = target.engine;
    thinking = thinkingSetting(target.reasoning, target.thinking);
    project = overview = { model: target.model };
    baseRun = await prepareLocal(target, { signal: runtime.signal });
    context = baseRun.context;
  } else {
    baseRun = cloudRunnerFor(route);
  }
  runtime.event([source, cloudProvider, engine, project.model, project.effort, thinking, context && context + ' context tokens'].filter(Boolean).join(' · '));
  const run = runtime.model(baseRun, { provider: route.local ? 'local' : cloudProvider });
  runtime.stage('working', 'Writing project reports');
  const maxOutputTokens = route.local ? (context ? Math.min(3600, Math.floor(context * 0.36)) : 2800) : undefined;
  const result = await generateReports({
    projects, run, local: Boolean(route.local), estimateTime: route.estimateTime, concurrency: route.local ? 1 : 3,
    maxOutputTokens,
    localInputChars: context ? Math.max(600, Math.min(48000, (context - maxOutputTokens - 1600) * 3)) : undefined,
    localMaxPrompts: context ? Math.min(60, Math.max(16, Math.floor(context / 256))) : undefined,
    models: { project, finalizer: null }, signal: runtime.signal, onProgress: runtime.progress
  });
  const reports = scrubDeep(result.reports);
  if (route.local) Object.values(reports).forEach((report) => { report.source = 'local'; });
  return { reports, failures: result.failures, run, overview, provider: source, cloudProvider, planLabel, model: project.model, effort: project.effort, engine, thinking, context };
}

async function addGitEvidence(projects, month, cutoff, runtime, dateRange) {
  if (runtime.started) runtime.stage('gathering', 'Reading Git history');
  const git = await runWorker('scan-worker.js', {
    month, cutoff, dateRange, git: projects.map(({ id, name, repositories }) => ({ id, name, repositories }))
  }, runtime.signal);
  return projects.map((project) => ({ ...project, git: git[projectKey(project)] }));
}

function timeEntries(month, projects, scope = projects) {
  const entries = readPrefs(HOME_DIR)['report.time']?.[month] || {};
  const counts = new Map();
  for (const project of scope) {
    const name = project.baseName || project.name;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return Object.fromEntries(projects.map((project) => {
    const name = project.baseName || project.name;
    const key = projectKey(project);
    return [key, entries[key] ?? (counts.get(name) === 1 ? entries[name] : undefined)];
  }));
}

async function writeReport(panel, keys, runtime, { dateRange, estimateTime, depth }) {
  const month = dateRange ? dateRange.to.slice(0, 7) : monthKey();
  const cutoff = reportBounds(month, dateRange).to.toISOString();
  const label = dateRange ? dateRangeLabel(dateRange) : month;
  const scanStarted = Date.now();
  const scan = await runWorker('scan-worker.js', { month, cutoff, dateRange }, runtime.signal);
  const scanDuration = Math.max(0, Date.now() - scanStarted);
  let eligible = reportProjectsFrom(scan.projects).filter((p) => p.promptCount >= MIN_PROMPTS);
  if (!eligible.length) {
    vscode.window.showInformationMessage('Not enough prompts in the selected dates.');
    return;
  }
  if (keys) {
    eligible = eligible.filter((p) => keys.includes(projectKey(p)));
  } else {
    // Started from the command palette: pick the projects here.
    const picked = await vscode.window.showQuickPick(
      eligible.map((p) => ({
        label: p.name,
        description: `${p.promptCount} prompts`,
        detail: p.folderLabel ? [p.folderLabel, p.location].filter(Boolean).join(' · ') : (p.name === p.baseName ? undefined : p.location),
        picked: true,
        project: p
      })),
      { canPickMany: true, title: 'Projects for the report' });
    if (!picked) return;
    eligible = picked.map((x) => x.project);
  }
  if (!eligible.length) {
    vscode.window.showInformationMessage('Pick at least one project for the report.');
    return;
  }
  const settings = localConfig();
  const local = settings.enabled ? settings : null;
  let route = { local };
  if (!local) {
    const cloudState = await panel.scanCloud();
    let selectedHook = activeCloudProvider(cloudState);
    if (!keys && connectedCloudProviders(cloudState).length > 1) {
      const picked = await vscode.window.showQuickPick(cloudHookItems(cloudState), { title: 'Cloud hook for the report' });
      if (!picked) return;
      selectedHook = picked.id;
    }
    route = requireCloudHook(cloudState, selectedHook);
  }
  const { cloudProvider, cloudState } = route;
  const providerLabel = PROVIDERS[cloudProvider]?.label;
  const gitProjects = await addGitEvidence(eligible, month, cutoff, runtime, dateRange);
  const evidence = captureEvidence(gitProjects);
  const profiles = readProjectProfiles(HOME_DIR);
  const projects = gitProjects.map((p, i) => {
    const note = (p.id && profiles[p.id]?.note) || undefined;
    return { ...p, prompts: evidence[i].prompts, ...(note ? { note } : {}) };
  });
  const notedNames = projects.filter((p) => p.note).map((p) => p.name);
  const impact = local ? null : buildImpactEstimate({
    provider: cloudProvider,
    cloudState,
    workload: quickWorkload(projects, route, { estimateTime, overview: depth !== 'deep' })
  });
  const where = local ? 'on this computer with ' + engineName(local.engine) : 'with ' + providerLabel;
  const contextLine = notedNames.length ? [`Project context included for: ${notedNames.join(', ')}.`] : [];
  const detail = local
    ? (contextLine.length ? contextLine.join('\n') : undefined)
    : [
      'Redacted prompts are sent through your ' + providerLabel + '.', ...impact.detailLines,
      ...contextLine,
      ...(depth === 'deep' ? ['A separate confirmation will show the planned Deep review workload.'] : [])
    ].join('\n');
  const ok = await vscode.window.showInformationMessage(
    'Create the ' + label + ' report for ' + eligible.length + (eligible.length === 1 ? ' project ' : ' projects ') + where + '?',
    detail ? { modal: true, detail } : { modal: true }, 'Create');
  if (ok !== 'Create') return;

  vscode.commands.executeCommand('workbench.view.extension.claudeReport');
  panel.post({ type: 'tab', tab: 'report' });
  runtime.start();
  runtime.usageContext = {
    provider: local ? 'local' : cloudProvider,
    local: Boolean(local),
    cloudState,
    before: local ? null : snapshotQuotaWindows(cloudProvider, cloudState),
    startedAt: Date.now()
  };
  runtime.event('Preflight activity scan', scanDuration);
  const result = await runProjectReports(projects, { ...route, estimateTime }, runtime);
  if (!Object.keys(result.reports).length) throw new Error('Every project failed. See the project rows and runtime log for details.');

  const user = accountUsername();
  if (!dateRange) applyTimeEvidence(result.reports, timeEntries(month, projects, scan.projects));
  const overview = depth === 'deep' ? null : await writeOverview({ user, month, projects, result, runtime, dateRange });
  if (depth !== 'deep' && !overview) vscode.window.showWarningMessage('The report was saved without the overview cards.');
  const data = buildData({ month, scan: { projects }, reports: result.reports, user, overview, now: new Date(cutoff), dateRange });
  data.failures = result.failures;
  if (!dateRange) {
    const previousMonth = previousMonthSavings(HOME_DIR, month);
    if (previousMonth) data.previousMonth = previousMonth;
  }
  const run = await saveGeneratedReport(panel, data, result, runtime, { cutoff, evidenceKind: 'sampled', kind: 'generated', estimateTime,
    ...quotaMetadata(impact),
    ...(depth === 'deep' && { pendingOverview: true }) }, evidence);
  return { month, run, route };
}

async function writeOverview({ user, month, projects, result, runtime, dateRange }) {
  runtime.stage('overview', 'Writing the report overview');
  const entry = buildEntry({ user, month, projects, reports: result.reports });
  if (dateRange) entry.period = dateRange;
  return scrubDeep(await generateOverview({ entry, run: result.run, ...result.overview, signal: runtime.signal }));
}

async function saveGeneratedReport(panel, data, result, runtime, metadata, evidence) {
  const { provider, cloudProvider, planLabel, model, effort, engine, thinking, context } = result;
  runtime.signal.throwIfAborted();
  const { actualUsage: _prevUsage, ...cleanMetadata } = metadata || {};
  const usageCtx = runtime.usageContext || {
    provider: provider === 'local' ? 'local' : cloudProvider,
    local: provider === 'local',
    cloudState: null,
    before: null,
    startedAt: undefined
  };
  const { actualUsage, usage } = await buildActualUsage({ runtime, ...usageCtx });
  runtime.signal.throwIfAborted();
  runtime.stage('saving', 'Saving the report');
  const run = saveRun(HOME_DIR, data, reportsByProject(data.projects), renderDocument(data), new Date(), {
    metadata: { ...cleanMetadata, provider, ...(cloudProvider ? { cloudProvider, planLabel: planLabel || '' } : {}), model, effort, engine, thinking, context, actualUsage, ...runtime.metadata() }, evidence
  });
  rememberAdvice(data);
  const partial = Boolean(data.failures?.length);
  runtime.stage('done', partial ? 'Partial report saved' : cleanMetadata.pendingOverview ? 'Project drafts saved' : 'Report ready', { month: data.month, run, partial, usage });
  if (partial) vscode.window.showWarningMessage('Report saved, though some projects could not be included.');
  void panel.push(false);
  return run;
}

async function describeAsk(sidebar, ctx) {
  if (localConfig().enabled) {
    return { available: false, reason: 'Ask requires a connected cloud hook. Switch Report model to Cloud in Connect.' };
  }
  const cloudState = sidebar.cloudState || await sidebar.scanCloud();
  const providerId = activeCloudProvider(cloudState);
  const connected = connectedCloudProviders(cloudState).find((p) => p.id === providerId);
  if (!connected) {
    return { available: false, reason: 'Connect a cloud hook in the Connect tab to use Ask.' };
  }
  const route = requireCloudHook(cloudState, providerId);
  const overviewModel = route.models.overview;
  const modelEntry = cloudState.modelsByProvider?.[providerId]?.find((m) => m.id === overviewModel.model);
  const modelLabel = modelEntry?.label || overviewModel.model;
  const detected = cloudState.providers?.find((p) => p.id === providerId);
  const providerLabel = detected?.label || PROVIDERS[providerId]?.label || providerId;
  const planLabel = route.planLabel || '';

  const sampleDraft = toDraft(ctx.record.data, { profiles: ctx.profiles, metadata: ctx.record.metadata });
  const notes = Object.fromEntries((sampleDraft.projects || []).map((p) => [p.key, p.note || '']));
  const evidenceByKey = new Map((ctx.record.evidence || []).map((ev) => [projectKey(ev), ev]));
  const period = ctx.record.data.dateRange || ctx.record.data.month;
  const estimateFor = (promptChars) => buildImpactEstimate({
    provider: providerId,
    cloudState,
    workload: estimateReviseWorkload({
      promptChars,
      provider: providerId,
      model: overviewModel.model,
      effort: overviewModel.effort
    })
  }).summaryLine;

  const estimates = {};
  const reportPrompt = buildRevisePrompt({ scope: 'report', instruction: '', draft: sampleDraft, notes, period });
  estimates.report = { summaryLine: estimateFor(reportPrompt.length) };
  for (const p of ctx.record.data.projects || []) {
    const key = projectKey(p);
    const ev = evidenceByKey.get(key);
    const hasEvidence = Boolean(ev?.prompts?.length);
    if (p.report) {
      const projPrompt = buildRevisePrompt({ scope: 'project', instruction: '', draft: sampleDraft, key, evidence: ev, notes, period });
      estimates[key] = { summaryLine: estimateFor(projPrompt.length), hasEvidence };
    } else {
      estimates[key] = { summaryLine: '', hasEvidence };
    }
  }
  return { available: true, modelLabel, providerLabel, planLabel, estimates };
}

async function askEditor(sidebar, ctx, req, signal) {
  if (localConfig().enabled) {
    throw new Error('Ask requires a connected cloud hook.');
  }
  const cloudState = sidebar.cloudState || await sidebar.scanCloud();
  const route = requireCloudHook(cloudState, activeCloudProvider(cloudState));
  const { model, effort } = route.models.overview;

  const notes = {};
  for (const orig of ctx.record.data.projects || []) {
    const k = projectKey(orig);
    const saved = (orig.id && ctx.profiles?.[orig.id]?.note) || ctx.record.metadata?.projectNotes?.[k] || '';
    if (saved) notes[k] = saved;
  }
  for (const dp of req.draft?.projects || []) {
    if (dp.removed) continue;
    const cleaned = cleanProjectNote(dp.note || '');
    if (cleaned) notes[dp.key] = cleaned;
    else delete notes[dp.key];
  }

  const comments = (Array.isArray(req.comments) ? req.comments : []).filter((c) => String(c?.text ?? '').trim());
  const target = comments.length ? resolveCommentScope(comments, req.draft)
    : { scope: req.scope === 'project' ? 'project' : 'report', key: req.key };
  const scope = target.scope;
  const evidence = scope === 'project'
    ? (ctx.record.evidence || []).find((ev) => projectKey(ev) === target.key)
    : undefined;
  const targetProj = scope === 'project'
    ? (req.draft?.projects || []).find((p) => p.key === target.key)
    : null;
  const requestText = String(req.instruction || '').trim() ||
    comments.map((c) => (c.where ? c.where + ': ' : '') + String(c.text).trim()).join(' · ');
  const prompt = buildRevisePrompt({
    scope,
    instruction: req.instruction,
    comments: comments.map((c) => ({ where: c.where, text: c.text })),
    draft: req.draft,
    key: target.key,
    evidence,
    notes,
    period: ctx.record.data.dateRange || ctx.record.data.month
  });
  signal?.throwIfAborted();
  const tally = createUsageTally();
  let captured = null;
  let raw;
  try {
    raw = await cloudRunnerFor(route)({
      model,
      effort,
      kind: 'revise',
      label: scope === 'project' ? (targetProj?.name || target.key) : 'Report revision',
      prompt,
      signal,
      onTokenUsage: (totalInput, u) => {
        if (u && typeof u === 'object') captured = u;
        else if (Number.isFinite(totalInput) && totalInput > 0) captured = { input: totalInput, output: 0, cacheRead: 0, cacheCreate: 0 };
      }
    });
    tally.add({ provider: route.cloudProvider, model, effort, kind: 'revise', usage: captured, failed: false });
  } catch (err) {
    tally.add({ provider: route.cloudProvider, model, effort, kind: 'revise', usage: captured, failed: true });
    throw err;
  }
  signal?.throwIfAborted();
  const parsed = scrubDeep(parseRevision(raw, { scope, draft: req.draft, key: target.key, exchanges: evidence?.exchanges }));
  const summary = tally.summary();
  const quota = compareRun({ summary, calibration: cloudState?.calibrations?.[route.cloudProvider] });
  const usage = { line: formatUsageLine(summary, quota, { scope: 'ask' }) };
  const revision = {
    scope,
    ...(scope === 'project' ? { project: scrubDeep(String(targetProj?.name || target.key)) } : {}),
    ...(comments.length ? { comments: comments.length } : {}),
    instruction: scrubDeep(requestText).slice(0, 300),
    provider: route.cloudProvider,
    model,
    effort,
    at: new Date().toISOString(),
    usage: {
      model,
      tokens: summary.totals.tokens,
      input: summary.totals.input,
      output: summary.totals.output,
      cacheRead: summary.totals.cacheRead,
      cacheCreate: summary.totals.cacheCreate
    }
  };
  return {
    draft: parsed.draft,
    changed: parsed.changed,
    note: parsed.notes.join(' '),
    notes: parsed.notes,
    revision,
    usage
  };
}

function saveEditedReport(sidebar, ctx, draft, { revisions = [] } = {}) {
  let applied;
  try {
    applied = applyDraft(ctx.record, draft, { profiles: ctx.profiles });
  } catch (err) {
    return { error: err?.message || String(err) };
  }
  const origProjects = new Map((ctx.record.data.projects || []).map((p) => [projectKey(p), p]));
  const nextProjectNotes = {};
  let notesChanged = false;
  const remainingKeys = new Set();
  for (const dp of (draft?.projects || [])) {
    if (dp.removed) continue;
    remainingKeys.add(dp.key);
    const cleaned = cleanProjectNote(dp.note || '');
    if (cleaned) nextProjectNotes[dp.key] = cleaned;
    const orig = origProjects.get(dp.key);
    const prior = cleanProjectNote((orig?.id && ctx.profiles?.[orig.id]?.note) || ctx.record.metadata?.projectNotes?.[dp.key] || '');
    if (cleaned !== prior) notesChanged = true;
  }
  for (const oldKey of Object.keys(ctx.record.metadata?.projectNotes || {})) {
    if (!remainingKeys.has(oldKey)) notesChanged = true;
  }
  if (!applied.changed && !notesChanged && !revisions.length) return { error: 'No changes to save.' };

  const parentExists = fs.existsSync(path.join(reportDir(ctx.month, ctx.run), 'report.json'));
  const notice = parentExists ? 'Revision saved.' : 'Revision saved (the original report was deleted).';
  const nextRevisions = [...(ctx.record.metadata?.revisions || []), ...revisions];
  const metadata = {
    ...ctx.record.metadata,
    cutoff: ctx.cutoff,
    overrides: applied.overrides,
    overviewOverrides: applied.overviewOverrides,
    kind: 'edited',
    parentRun: ctx.run,
    edit: applied.edit
  };
  if (Object.keys(nextProjectNotes).length) metadata.projectNotes = nextProjectNotes;
  else delete metadata.projectNotes;
  if (nextRevisions.length) metadata.revisions = nextRevisions;
  else delete metadata.revisions;
  delete metadata.events;
  delete metadata.durationMs;
  delete metadata.actualUsage;
  if (applied.data.overview?.summary && metadata.pendingOverview) metadata.pendingOverview = false;
  const kept = new Set((applied.data.projects || []).map(projectKey));
  const evidence = ctx.record.evidence?.filter((p) => kept.has(projectKey(p))) ?? null;
  const newRun = saveRun(HOME_DIR, applied.data, reportsByProject(applied.data.projects), renderDocument(applied.data), new Date(), {
    metadata, evidence
  });
  const profilePatches = new Map();
  const ensurePatch = (id, folder) => {
    if (!profilePatches.has(id)) profilePatches.set(id, { folder });
    return profilePatches.get(id);
  };
  for (const r of applied.renames) {
    if (!r.remember || !r.id) continue;
    const orig = origProjects.get(r.key);
    const folderName = orig?.baseName || (r.id && ctx.profiles?.[r.id]?.folder) || r.from;
    ensurePatch(r.id, folderName).name = r.reverted ? '' : r.to;
  }
  for (const dp of (draft?.projects || [])) {
    if (dp.removed || !dp.keepNote) continue;
    const orig = origProjects.get(dp.key);
    if (!orig?.id) continue;
    const cleanedNote = cleanProjectNote(dp.note || '');
    const priorNote = ctx.profiles?.[orig.id]?.note || '';
    if (cleanedNote !== priorNote) {
      const folderName = orig.baseName || ctx.profiles?.[orig.id]?.folder || orig.name;
      ensurePatch(orig.id, folderName).note = cleanedNote;
    }
  }
  for (const [id, patch] of profilePatches) {
    updateProjectProfile(HOME_DIR, id, patch);
  }
  void sidebar.push(false);
  return { run: newRun, notice };
}

function originalCutoff(month, run, record) {
  if (record.metadata.cutoff) return record.metadata.cutoff;
  const savedAt = fs.statSync(path.join(reportDir(month, run), 'report.json')).mtime;
  if (record.data.dateRange) return reportBounds(month, record.data.dateRange, savedAt).to.toISOString();
  const [year, index] = month.split('-').map(Number);
  const through = record.data.through || Number(record.data.days?.at(-1)?.slice(-2));
  const end = through ? new Date(year, index - 1, through + 1) : new Date(year, index, 1);
  return new Date(Math.min(+end, +savedAt)).toISOString();
}

async function deepReport(panel, month, parentRun, record, options = {}) {
  let saved;
  await runReportTask(panel, 'deep prompting review', async (runtime) => {
    const data = record.data;
    let effort = options.effort || (options.failedOnly ? data.promptingReview?.effort : null);
    if (!effort) {
      const picked = await vscode.window.showQuickPick(DEEP_EFFORTS.map((level) => ({
        label: level[0].toUpperCase() + level.slice(1), description: DEEP_SCOPE[level], level
      })), { title: 'Deep review depth' });
      if (!picked) return;
      effort = picked.level;
    }
    const failed = new Set((data.reviewFailures || []).map((item) => item.id));
    const selected = data.projects.filter((project) => !options.failedOnly || failed.has(projectKey(project)));
    if (!selected.length) return;
    const cutoff = originalCutoff(month, parentRun, record);
    panel.post({ type: 'tab', tab: 'report' });
    runtime.start();
    runtime.stage('gathering', 'Counting user messages locally');
    const scan = await runWorker('scan-worker.js', { month, cutoff, deep: true, dateRange: data.dateRange }, runtime.signal);
    const reviewFailures = [];
    const unavailable = (project, error) => {
      const message = scrubDeep(String(error?.message || error)).slice(0, 180);
      reviewFailures.push({ id: projectKey(project), project: project.name, error: message });
      runtime.progress({ project: project.name, status: 'failed', error: message });
    };
    const candidates = [];
    for (const project of selected) {
      try {
        const source = matchLegacyProject(project, scan.projects);
        if (!source.prompts.length) throw new Error('No user messages available in the saved reporting period');
        candidates.push({ ...source, id: projectKey(project), name: project.name });
      } catch (error) { unavailable(project, error); }
    }
    if (effort !== 'low') runtime.stage('gathering', 'Checking project context and changed filenames');
    const git = candidates.length && effort !== 'low' ? await runWorker('scan-worker.js', {
      deepGit: candidates.map(({ id, name, location, repositories }) => ({ id, name, location, repositories })),
      month, cutoff, effort: 'medium', dateRange: data.dateRange
    }, runtime.signal) : {};
    const reviews = candidates.map((project) => prepareReview(project, git[project.id]));
    const inlineProjects = effort === 'high' ? reviews.flatMap((review, index) => {
      const files = selectInlineFiles(review);
      return files.length ? [{ id: review.id, name: review.name, repositories: candidates[index].repositories, files }] : [];
    }) : [];
    if (inlineProjects.length) runtime.stage('gathering', 'Reading selected Git diffs');
    const inline = inlineProjects.length ? await runWorker('scan-worker.js', {
      deepGit: inlineProjects, month, cutoff, effort: 'high', dateRange: data.dateRange
    }, runtime.signal) : {};
    const config = options.route ? options.route.local : localConfig();
    const local = Boolean(options.route ? config : config.enabled);
    const target = local ? await resolveLocal(config, runtime.signal) : null;
    let route = options.route;
    if (!local && !route) {
      const cloudState = await panel.scanCloud();
      route = requireCloudHook(cloudState, activeCloudProvider(cloudState));
    }
    const { cloudState, cloudProvider, planLabel, models } = route || {};
    const model = target ? { model: target.model } : models.project;
    const finalModel = target ? model : models.overview;
    let context = target?.loadedContext || target?.reportContext || (local ? 8192 : cloudReviewContext(cloudProvider, model.model, cloudState));
    let budget = budgetFor(context);
    const cache = reviewCache(HOME_DIR, { period: data.dateRange || month, provider: target?.engine || ('cloud:' + cloudProvider),
      model: model.model, reasoning: target ? Boolean(config.thinking) : model.effort });
    const describe = (plans) => plans.map((item) =>
      item.name + ' · ' + item.prompts + ' messages, ' + item.words.toLocaleString() + ' words, ~' +
      item.tokens.toLocaleString() + ' input tokens' + (item.reused ? ' · cached review' : item.chunks === 1 ? ' · 1 request' : ' · ' + item.chunks + ' batches') +
      (item.diffExcerpts ? ' · ' + item.diffExcerpts + ' diff excerpts' : '')).join('\n');
    const makePlan = () => reviews.map((review) => planProjectReview({ review, level: effort, inline: inline[review.id], budget, context, cache }));
    const summarizePlan = (prepared) => prepared.map(({ plan, cached, details }, index) => {
      const { id, name, stats } = reviews[index];
      return { id, name, ...stats, tokens: plan.tokens, chunks: plan.chunks.length, split: plan.split, fragments: plan.fragments,
        reused: Boolean(cached), diffExcerpts: details.diffExcerpts };
    });
    let prepared = makePlan();
    const initialPlan = summarizePlan(prepared);
    const finalize = Boolean(reviews.length || options.finalizeOverview || record.metadata.pendingOverview);
    const requestCount = plannedRequests(initialPlan).review + Number(finalize);
    const impact = target ? null : buildImpactEstimate({
      provider: cloudProvider,
      cloudState,
      workload: estimateDeepWorkload(initialPlan, {
        provider: cloudProvider,
        projectModel: model.model,
        overviewModel: finalModel.model,
        projectEffort: model.effort,
        overviewEffort: finalModel.effort,
        overviewProjects: data.projects.length,
        finalizer: finalize
      })
    });
    const modalLines = [
      effort[0].toUpperCase() + effort.slice(1) + ' depth · ' + requestCount + (requestCount === 1 ? ' model request planned.' : ' model requests planned.'),
      ...(cloudProvider ? [`Redacted prompts and selected project context are sent through your ${PROVIDERS[cloudProvider].label}.`] : []),
      ...(impact?.detailLines || [])
    ];
    const ok = await vscode.window.showInformationMessage('Run a Deep prompting review?',
      { modal: true, detail: modalLines.join('\n') }, 'Run Deep review');
    runtime.signal.throwIfAborted();
    if (ok !== 'Run Deep review') {
      runtime.stage('cancelled', 'Deep review cancelled');
      return;
    }
    runtime.usageContext = {
      provider: target ? 'local' : cloudProvider,
      local: Boolean(target),
      cloudState,
      before: target ? null : snapshotQuotaWindows(cloudProvider, cloudState),
      startedAt: Date.now()
    };
    let runner;
    if (target) {
      runtime.stage('gathering', 'Preparing the Deep review model');
      const localRunner = await prepareLocal({ ...target, deepEffort: config.thinking ? 'medium' : 'low' }, { signal: runtime.signal });
      runner = localRunner;
      if (localRunner.context) {
        context = localRunner.context;
        budget = budgetFor(context);
      }
      runtime.event('Deep reasoning setting: ' + (localRunner.thinking || 'model default'));
      prepared = makePlan();
    } else {
      runner = cloudRunnerFor(route);
    }
    const plan = summarizePlan(prepared);
    for (const line of describe(plan).split('\n').filter(Boolean)) runtime.event(line);
    runtime.event('Requests for this run: ' + plannedRequests(plan).review + ' project reviews at ' + effort + ' depth' + (finalize ? ', then up to 1 final synthesis.' : '.'));
    runtime.event(model.model + ' · ' + (target ? 'one project at a time' : 'up to ' + Math.min(DEEP_CONCURRENCY, reviews.length) + ' project reviews at once'));
    const reviewing = plan.some((item) => !item.reused && item.chunks > 1)
      ? 'Reviewing larger projects in session batches'
      : 'Reviewing projects at ' + effort + ' depth';
    runtime.stage('working', reviewing);
    // The plan above is a hard cap: a stray request for another depth or past the planned count is refused before it runs.
    const requestGuard = requestBudget({ depth: effort, limits: { 'deep-review': plannedRequests(plan).limit, overview: Number(finalize) } });
    const guarded = requestGuard(runtime.model((request) => runner(request), { provider: target ? 'local' : cloudProvider }));
    const run = (request) => guarded({
      ...request,
      onTokenUsage: (count, usage) => {
        runtime.event(request.label + ' · actual input ' + count.toLocaleString() + ' tokens');
        request.onTokenUsage?.(count, usage);
      }
    });
    const audited = new Map();
    for (const review of reviews) {
      runtime.progress({ project: review.name, status: 'queued' });
    }
    const audit = async (review, index) => {
      try {
        const output = await runProjectReview({ review, level: effort, prepared: prepared[index], run, model, budget, context, cache, signal: runtime.signal,
          onDetail: (detail) => runtime.progress({ project: review.name, status: 'working', detail }) });
        audited.set(review.id, output);
        runtime.progress({ project: review.name, status: 'done' });
      } catch (error) {
        runtime.signal.throwIfAborted();
        unavailable(review, error);
      }
    };
    await mapLimit(reviews, local ? 1 : DEEP_CONCURRENCY, audit);
    const keys = new Set(selected.map(projectKey));
    const revised = {
      ...data, promptingReview: { effort, scope: DEEP_SCOPE[effort], model: model.model, finalizer: finalModel.model },
      projects: data.projects.map((project) => {
        if (!keys.has(projectKey(project))) return project;
        return { ...project, promptReview: audited.get(projectKey(project)) };
      }),
      reviewFailures: [...(data.reviewFailures || []).filter((item) => !keys.has(item.id)), ...reviewFailures]
    };
    if (audited.size || options.finalizeOverview || record.metadata.pendingOverview) {
      runtime.stage('overview', 'Writing the final report with ' + finalModel.model);
      const profiles = readProjectProfiles(HOME_DIR);
      const notes = Object.fromEntries(revised.projects.map((p) => {
        const key = projectKey(p);
        return [key, (p.id && profiles[p.id]?.note) || record.metadata?.projectNotes?.[key] || ''];
      }).filter(([, v]) => v));
      const entry = buildDeepEntry(revised, { notes });
      const overview = scrubDeep(await generateOverview({ entry, run, ...finalModel, signal: runtime.signal, label: finalModel.model + ' final report' }));
      if (overview) {
        const { promptingSummary, ...cards } = overview;
        revised.overview = applyOverviewOverrides(cards, record.metadata.overviewOverrides);
        if (promptingSummary) revised.promptingReview.summary = promptingSummary;
        revised.overviewStale = false;
      } else {
        revised.overviewStale = true;
        vscode.window.showWarningMessage('Project reviews saved without a final summary.');
      }
    }
    runtime.signal.throwIfAborted();
    const { actualUsage, usage } = await buildActualUsage({ runtime, ...runtime.usageContext });
    runtime.signal.throwIfAborted();
    runtime.stage('saving', 'Saving Deep prompting review');
    const { cloudProvider: previousHook, planLabel: previousPlan, estimatedQuota: previousEstimate, actualUsage: _prevUsage, ...priorMetadata } = record.metadata;
    saved = saveRun(HOME_DIR, revised, reportsByProject(revised.projects), renderDocument(revised), new Date(), {
      metadata: { ...priorMetadata, cutoff, parentRun, kind: 'deep', provider: target ? 'local' : 'cloud',
        ...(cloudProvider ? { cloudProvider, planLabel, ...quotaMetadata(impact) } : {}),
        model: model.model, effort, finalizerModel: finalModel.model, pendingOverview: false, deepPlan: plan, actualUsage, ...runtime.metadata() },
      evidence: record.evidence
    });
    rememberAdvice(revised);
    const partial = Boolean(revised.reviewFailures.length || revised.failures?.length);
    runtime.stage('done', partial ? 'Partial Deep report saved' : 'Deep report ready', { month, run: saved, partial, usage });
    void panel.push(false);
  });
  return saved;
}

async function chooseEnhancementRoute(panel) {
  const cloudState = await panel.scanCloud();
  const hook = await vscode.window.showQuickPick([...cloudHookItems(cloudState), { id: 'local', label: 'Local model' }], {
    title: 'Hook for this enhancement'
  });
  if (!hook) return;
  if (hook.id !== 'local') {
    const route = requireCloudHook(cloudState, hook.id);
    const spec = PROVIDERS[hook.id];
    const available = cloudState.modelsByProvider[hook.id];
    const picked = await vscode.window.showQuickPick(available.map((model) => ({
      id: model.id, label: model.label || model.id, description: model.id === route.models.project.model ? 'Report default' : undefined
    })), { title: `${spec.label} model for this enhancement` });
    if (!picked) return;
    const model = picked.id;
    let effort = '';
    const efforts = cloudEfforts(hook.id, model, cloudState);
    if (efforts?.length) {
      effort = await vscode.window.showQuickPick(efforts, { title: `${spec.label} effort for this enhancement` });
      if (!effort) return;
    }
    return {
      ...route,
      models: { project: { model, effort }, overview: { model, effort } },
      description: `${spec.label} · ${picked.label}${effort ? ' · ' + effort : ''}`
    };
  }

  const prefs = localConfig();
  const engine = await vscode.window.showQuickPick([prefs.engine, prefs.engine === 'ollama' ? 'lmstudio' : 'ollama'], {
    title: 'Local engine for this enhancement'
  });
  if (!engine) return;
  const config = { ...prefs, engine, model: engine === prefs.engine ? prefs.model : '' };
  const state = await inspectLocal(config, false);
  if (!state.engines.some((item) => item.engine === engine && item.running)) {
    throw new Error('Start ' + (engine === 'ollama' ? 'Ollama' : 'LM Studio') + ' before enhancing with it.');
  }
  if (!state.models.length) throw new Error('The local server returned no models.');
  const picked = await vscode.window.showQuickPick(state.models.map((item) => ({
    label: item.id, description: item.state === 'loaded' ? 'Loaded' : undefined
  })), { title: 'Local model for this enhancement' });
  if (!picked) return;
  const selection = { ...config, model: picked.label };
  const target = await resolveLocal(selection);
  const reasoning = target.reasoning || [];
  const on = reasoning.includes('low') || reasoning.includes('on');
  const options = [...(on ? ['On'] : []), ...(reasoning.includes('off') ? ['Off'] : [])];
  if (options.length) {
    const setting = await vscode.window.showQuickPick(options, { title: 'Thinking for this enhancement' });
    if (!setting) return;
    target.thinking = setting === 'On';
  } else {
    target.thinking = false;
  }
  return { local: selection, target, description: `${target.model} · ${engine}` };
}

async function enhancementProjects(data, failedOnly) {
  if (failedOnly) return data.projects.filter((p) =>
    (data.failures || []).some((failure) => (failure.id || failure.project) === projectKey(p)));
  if (!data.projects.length) return [];
  const scope = await vscode.window.showQuickPick(['All projects', 'Selected projects'], { title: 'Projects to enhance' });
  if (scope === 'All projects') return data.projects;
  if (scope !== 'Selected projects') return [];
  const selected = await vscode.window.showQuickPick(data.projects.map((project) => ({ label: project.name, project })), {
    title: 'Select projects to enhance', canPickMany: true
  });
  return selected?.map((item) => item.project) || [];
}

async function getEnhancementEvidence(selected, record, month, cutoff, runtime) {
  const captured = new Map((record.evidence || []).map((project) => [projectKey(project), project]));
  const missing = selected.filter((project) => !captured.has(projectKey(project)));
  const rebuilt = new Map();
  if (missing.length) {
    if (runtime.started) runtime.stage('gathering', 'Rebuilding evidence from available history');
    const scan = await runWorker('scan-worker.js', { month, cutoff, dateRange: record.data.dateRange }, runtime.signal);
    const matches = missing.map((project) => {
      const match = matchLegacyProject(project, scan.projects);
      return { ...match, id: projectKey(project), name: project.name, baseName: project.baseName || project.name };
    });
    const withGit = await addGitEvidence(matches, month, cutoff, runtime, record.data.dateRange);
    for (const project of withGit) rebuilt.set(project.id, project);
    for (const project of captureEvidence(withGit)) captured.set(projectKey(project), { ...project, rebuilt: true });
  }
  const profiles = readProjectProfiles(HOME_DIR);
  const projects = selected.map((project) => {
    const key = projectKey(project);
    const note = (project.id && profiles[project.id]?.note) || record.metadata?.projectNotes?.[key] || undefined;
    return { ...captured.get(key), id: key, name: project.name, git: project.git ?? rebuilt.get(key)?.git, ...(note ? { note } : {}) };
  });
  return { projects, evidence: [...captured.values()], rebuilt: missing.length > 0 };
}

function keepReportEdits(next, prior, overrides) {
  const taskKey = (example) => example.task.trim().toLowerCase();
  const generated = new Map(next.examples.map((example) => [taskKey(example), example]));
  const examples = [...(prior?.examples || [])].filter((example) => example.timeSource === 'reported' ||
    (example.timeSource !== 'estimated' && (example.withAI || example.withoutAI))).map((example) => {
    const detail = generated.get(taskKey(example))?.detail;
    return detail && !example.detail ? { ...example, detail } : example;
  });
  const tasks = new Set(examples.map(taskKey));
  return withExampleHours({
    ...next, examples: [...examples, ...next.examples.filter((example) => !tasks.has(taskKey(example)))],
    ...overrides
  });
}

async function enhanceReport(panel, month, parentRun, record, { failedOnly = false } = {}) {
  return runReportTask(panel, failedOnly ? 'retry' : 'enhance', async (runtime) => {
    const { data, metadata } = record;
    const selected = await enhancementProjects(data, failedOnly);
    if (!selected.length) return;
    const route = await chooseEnhancementRoute(panel);
    if (!route) return;
    const { estimateTime } = exportOptions();
    const all = selected.length === data.projects.length;
    const cutoff = originalCutoff(month, parentRun, record);
    const input = await getEnhancementEvidence(selected, record, month, cutoff, runtime);
    const impact = route.local ? null : buildImpactEstimate({
      provider: route.cloudProvider, cloudState: route.cloudState,
      workload: quickWorkload(input.projects, route, { estimateTime, overview: all })
    });
    const detail = [
      selected.length + (selected.length === 1 ? ' project' : ' projects') + ' · ' + route.description + '.',
      ...(impact ? [`Redacted prompts are sent through your ${PROVIDERS[route.cloudProvider].label}.`, ...impact.detailLines] : [])
    ].join('\n');
    if (await vscode.window.showInformationMessage('Enhance this saved report?', { modal: true, detail }, 'Enhance') !== 'Enhance') return;
    runtime.start();
    runtime.usageContext = {
      provider: route.local ? 'local' : route.cloudProvider,
      local: Boolean(route.local),
      cloudState: route.cloudState,
      before: route.local ? null : snapshotQuotaWindows(route.cloudProvider, route.cloudState),
      startedAt: Date.now()
    };
    const result = await runProjectReports(input.projects, { ...route, estimateTime }, runtime);
    if (!Object.keys(result.reports).length) throw new Error('Enhancement failed for every selected project. See the runtime log for details.');
    const evidenceById = new Map(input.projects.map((p) => [p.id, p]));
    const replacements = new Map();
    for (const project of selected) {
      const key = projectKey(project), report = result.reports[key];
      if (!report) continue;
      const git = project.git ?? evidenceById.get(key)?.git;
      replacements.set(key, { ...project, git, report: keepReportEdits(report, project.report, metadata.overrides?.[key]) });
    }
    const revised = reviseProjects(data, replacements);
    const attempted = new Set(selected.map(projectKey));
    revised.failures = [
      ...(data.failures || []).filter((failure) => !attempted.has(failure.id || failure.project)),
      ...result.failures
    ];
    if (all && !revised.failures.length) {
      const reports = Object.fromEntries(revised.projects.map((p) => [projectKey(p), p.report]));
      const projects = revised.projects.map((p) => {
        const note = evidenceById.get(projectKey(p))?.note;
        return {
          ...p, id: projectKey(p), totalTokens: p.tokens, promptCount: p.prompts,
          prompts: evidenceById.get(projectKey(p))?.prompts || [],
          ...(note ? { note } : {})
        };
      });
      revised.overview = applyOverviewOverrides(
        await writeOverview({ user: data.user, month, projects, result: { ...result, reports }, runtime, dateRange: data.dateRange }),
        metadata.overviewOverrides
      );
      revised.overviewStale = !revised.overview;
    } else if (metadata.overviewOverrides && Object.keys(metadata.overviewOverrides).length && data.overview) {
      revised.overview = applyOverviewOverrides(data.overview, metadata.overviewOverrides);
    }
    await saveGeneratedReport(panel, revised, result, runtime, {
      cutoff, parentRun, overrides: metadata.overrides, overviewOverrides: metadata.overviewOverrides,
      ...(metadata.projectNotes ? { projectNotes: metadata.projectNotes } : {}),
      kind: 'enhanced', estimateTime, ...quotaMetadata(impact),
      evidenceKind: input.rebuilt || input.evidence.some((p) => p.rebuilt) ? 'rebuilt' : 'sampled',
    }, input.evidence);
  });
}

function showRuntime(month, run, { metadata }) {
  if (!Array.isArray(metadata.events) || !metadata.events.length) {
    return vscode.window.showInformationMessage('No timing details were recorded for this report.');
  }
  if (!channel) return;
  channel.appendLine('\nClaude Report runtime · ' + (run || month) + ' · ' + formatDuration(metadata.durationMs));
  for (const { atMs, text, durationMs } of metadata.events) {
    channel.appendLine('+' + formatDuration(atMs) + '  ' + text + (durationMs === undefined ? '' : ' (' + formatDuration(durationMs) + ')'));
  }
  if (metadata.actualUsage) {
    const au = metadata.actualUsage;
    for (const line of formatUsageDetail(au.summary, au.quota, { local: au.local })) {
      channel.appendLine(line);
    }
  }
  channel.show();
}

async function compareReport(month, run, record) {
  const original = loadRun(HOME_DIR, month, record.metadata.parentRun);
  const openDocument = ({ data }) => vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify({
    overview: data.overview, projects: data.projects.map(({ name, report, promptReview }) => ({ name, report, promptReview }))
  }, null, 2) });
  const [before, after] = await Promise.all([openDocument(original), openDocument(record)]);
  await vscode.commands.executeCommand('vscode.diff', before.uri, after.uri, 'Claude Report · ' + (run || month));
}

// --- lifecycle ---------------------------------------------------------------

function syncRuntime(context) {
  let settings;
  try { settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8')); } catch { return; }
  if (!isWired(settings)) return; // never connected here: leave settings.json to the Connect command
  let hookPath;
  try { hookPath = installRuntime(context.extensionPath, HOME_DIR); }
  catch (e) { log(`runtime copy failed, status line will not report: ${e.message}`); return; }
  const nodePath = resolveNode();
  if (!nodePath) return;
  const plan = planInstall(settings, hookPath, nodePath);
  if (!plan.error && !plan.already) {
    try {
      applyInstall({ settingsPath: CLAUDE_SETTINGS, hookPath, nodePath, configDir: HOME_DIR });
      log(plan.changes.join('; '));
    } catch (e) { log(`statusLine update failed: ${e.message}`); return; }
  }
  // Drop hook copies older than the one in use; keep this editor's own.
  let inUse = null;
  try { inUse = hookPathOf(JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8')).statusLine.command); } catch { /* unreadable: keep everything */ }
  if (inUse) {
    const removed = pruneRuntimes(HOME_DIR, [inUse, hookPath]);
    if (removed.length) log(`removed old hook copies: ${removed.join(', ')}`);
  }
}

let timer = null;
let activeEditors = null;

function activate(context) {
  migrateLegacy(HOME_DIR);
  channel = vscode.window.createOutputChannel ? vscode.window.createOutputChannel('Claude Report') : null;
  log(`activated ${pkg.version} in ${vscode.env && vscode.env.appName ? vscode.env.appName : 'an editor'}`);

  // Once connected, every editor that runs this extension keeps the hook healthy: it writes its own
  // versioned runtime copy, and moves the statusLine forward only when its build is newer than the one
  // in use or that one's file is gone. Older installs in other editors never downgrade it.
  syncRuntime(context);

  // A higher priority sits further left, so the slots read in order. Left is the default
  // because the right end is often crowded; it can be switched in settings (needs a reload).
  const side = vscode.workspace.getConfiguration('claudeReport').get('statusBarSide') === 'right' ? vscode.StatusBarAlignment.Right : vscode.StatusBarAlignment.Left;
  const slots = Array.from({ length: MAX_ITEMS }, (_, i) => vscode.window.createStatusBarItem(`claudeReport.slot${i}`, side, 100 - i));
  slots.forEach((slot) => { slot.name = 'Claude Report'; }); // lets the user hide it from the status bar menu
  log(`status bar: ${slots.length} slots on the ${side === vscode.StatusBarAlignment.Right ? 'right' : 'left'}`);
  const tick = () => refreshStatus(slots);
  tick();
  timer = setInterval(tick, STATUS_REFRESH_MS);
  if (timer.unref) timer.unref();

  const panel = new Panel(context);
  activeEditors = panel.editors;
  // Refresh is a soft reload of the extension: caches dropped, status bar redrawn, sidebar page rebuilt, data read again.
  panel.reloadAll = async () => {
    Object.keys(scans).forEach((k) => delete scans[k]);
    lastShown = '';
    refreshStatus(slots);
    if (panel.view) panel.reset(); else await panel.push(true);
  };
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  context.subscriptions.push(
    ...slots,
    vscode.window.registerWebviewViewProvider('claudeReport.metrics', panel, { webviewOptions: { retainContextWhenHidden: true } }),
    { dispose: () => panel.editors.dispose() }
  );
  if (vscode.window.onDidCloseTerminal) {
    context.subscriptions.push(vscode.window.onDidCloseTerminal((terminal) => {
      if (panel.signInTerminals.delete(terminal)) void panel.scanCloud(true);
    }));
  }
  reg('claudeReport.openMetrics', () => vscode.commands.executeCommand('workbench.view.extension.claudeReport'));
  reg('claudeReport.diagnose', () => diagnose());
  reg('claudeReport.refresh', () => panel.reloadAll());
  reg('claudeReport.restart', () => vscode.commands.executeCommand('workbench.action.restartExtensionHost'));
  reg('claudeReport.createReport', () => createReport(panel));
  reg('claudeReport.installHook', async () => { await installHook(context); refreshStatus(slots); return panel.push(false); });
  reg('claudeReport.uninstallHook', async () => { await uninstallHook(); refreshStatus(slots); return panel.push(false); });
}

function deactivate() {
  if (timer) clearInterval(timer);
  timer = null;
  activeEditors?.dispose();
  activeEditors = null;
}

module.exports = { activate, deactivate, _sessions: { newSession, resumeSession } };
