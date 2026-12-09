'use strict';

// Live Antigravity quota from the IDE's local language server. All reads stay
// on this machine (127.0.0.1 or a local hub file); nothing is sent anywhere.
// Endpoint names and response shapes were learned from n2ns/antigravity-panel
// (Apache-2.0); the implementation below is our own. Nothing here imports
// vscode, so it stays unit-testable without the editor.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

// promisified execFile resolves with { stdout, stderr } on some runtimes
// and a plain string on others; normalize to a string either way.
async function runOut(exec, cmd, args) {
  const out = await exec(cmd, args, { encoding: 'utf8', timeout: 10000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  if (typeof out === 'string') return out;
  return (out && typeof out.stdout === 'string') ? out.stdout : '';
}
const https = require('https');
const http = require('http');

const STATUS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const SUMMARY_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const REQUEST_BODY = JSON.stringify({ metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' } });
const CSRF_HEADER = 'X-Codeium-Csrf-Token';
const TIMEOUT_MS = 5000;
const HISTORY_DAYS = 8;
const HISTORY_FILE = 'antigravity-history.json';

const GROUP_LABELS = { gemini: 'Gemini', '3p': 'Claude & GPT' };
const groupLabel = (id) => GROUP_LABELS[id] || String(id || '');

// `--name=value`, `--name value`, inner quotes and Windows outer quotes.
// An unquoted value runs to the next flag (values may contain spaces).
function cliArg(cmdline, name) {
  const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = new RegExp('(?:^|\\s)(["\']?)--' + escaped + '(=|\\s+)', 'gi');
  let m;
  while ((m = start.exec(cmdline)) !== null) {
    const outer = m[1];
    const sep = m[2];
    const at = m.index + m[0].length;
    if (outer) {
      if (sep !== '=') continue;
      const close = cmdline.indexOf(outer, at);
      if (close <= at) continue;
      const after = cmdline[close + 1];
      if (after !== undefined && !/\s/.test(after)) continue;
      return cmdline.slice(at, close);
    }
    const first = cmdline[at];
    if (first === '"' || first === "'") {
      const close = cmdline.indexOf(first, at + 1);
      if (close <= at + 1) continue;
      const after = cmdline[close + 1];
      if (after !== undefined && !/\s/.test(after)) continue;
      return cmdline.slice(at + 1, close);
    }
    const tail = cmdline.slice(at);
    const next = /\s+(?:["']?--[a-zA-Z0-9]|-[a-zA-Z](?:[\s=]|$))/.exec(tail);
    const raw = (next ? tail.slice(0, next.index) : tail).trim();
    if (raw) return raw;
  }
  return undefined;
}

// The token must never appear in logs, errors, or posted state. A space-form
// value runs to the next flag, mirroring cliArg.
function redactCli(cmdline) {
  return String(cmdline || '').replace(/--csrf_token(?:\s*=\s*|\s+)(?:"[^"]*"|'[^']*'|[^\s]+(?:\s+(?!--)[^\s]+)*)/gi,
    '--csrf_token=[redacted]');
}

const isServerLine = (line) => /language_server/i.test(line) || /agy\s+--hub/i.test(line);
const appDirOf = (cmdline) => cliArg(cmdline, 'app_data_dir') || '';

// Hub discovery files for an app dir, preferred port first, then newest.
function hubCandidates(appRoot, preferredPort, deps) {
  const dir = path.join(appRoot, 'daemon');
  let names = [];
  try { names = deps.readdir(dir); } catch { return []; }
  const hubs = names.filter((n) => /^hub_\d+\.json$/.test(n));
  const withPort = hubs.map((n) => ({ n, port: Number(n.slice(4, -5)) }));
  const stat = (f) => { try { return deps.statMtimeMs(path.join(dir, f)); } catch { return 0; } };
  withPort.sort((a, b) => {
    if (preferredPort && a.port === preferredPort) return -1;
    if (preferredPort && b.port === preferredPort) return 1;
    return stat(b.n) - stat(a.n);
  });
  return withPort.map((h) => path.join(dir, h.n));
}

function parseHubFile(text) {
  try {
    const token = JSON.parse(text || '').csrfToken;
    return typeof token === 'string' ? token.trim() : '';
  } catch {
    return '';
  }
}

// Hub discovery files also name the server's HTTPS and HTTP ports.
function hubPorts(text) {
  let d = null;
  try { d = JSON.parse(text || ''); } catch { return []; }
  const out = [];
  for (const key of ['httpsPort', 'httpPort']) {
    const p = Number(d && d[key]);
    if (Number.isInteger(p) && p > 0 && !out.includes(p)) out.push(p);
  }
  return out;
}

// Listening ports of one pid from lsof output.
function listenPorts(pid, out) {
  const rows = [];
  for (const line of String(out || '').split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2 || Number(parts[1]) !== Number(pid)) continue;
    if (!/\(LISTEN\)/i.test(line)) continue;
    const m = line.match(/:(\d+)\s+\(LISTEN\)/i);
    if (m) rows.push(Number(m[1]));
  }
  return [...new Set(rows)];
}

function parseTimeMs(value) {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'string') {
    const d = value === 'Ready' ? null : new Date(value);
    if (d && Number.isFinite(+d)) return +d;
  }
  return null;
}

const num01 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : null);

// GetUserStatus → credits, plan tier, per-model rows. Disabled rows are skipped.
function normalizeStatus(data) {
  const d = (data && typeof data === 'object') ? data : {};
  const credits = {
    promptAvailable: typeof d.availablePromptCredits === 'number' ? d.availablePromptCredits : null,
    promptMonthly: typeof d.monthlyPromptCredits === 'number' ? d.monthlyPromptCredits : null,
    subscription: typeof d.availableCredits === 'number' ? d.availableCredits : null,
    flow: null
  };
  // The reference documents prompt and subscription credits; flow credit field
  // names vary by server, so any other top-level numeric *flow* field counts.
  for (const [key, value] of Object.entries(d)) {
    if (typeof value === 'number' && /flow/i.test(key) && !/prompt/i.test(key)) { credits.flow = value; break; }
  }
  const u = (d.userStatus && typeof d.userStatus === 'object') ? d.userStatus : {};
  const planInfo = (u.planStatus && typeof u.planStatus === 'object' ? u.planStatus.planInfo : null) || {};
  const userTier = (u.userTier && typeof u.userTier === 'object') ? u.userTier : {};
  const planTier = (typeof d.planTier === 'string' && d.planTier)
    || (typeof d.tier === 'string' && d.tier)
    || (typeof planInfo.planName === 'string' && planInfo.planName)
    || (typeof userTier.name === 'string' && userTier.name)
    || null;
  const casc = d.userStatus && d.userStatus.cascadeModelConfigData;
  const cfgModels = (casc && Array.isArray(casc.clientModelConfigs) ? casc.clientModelConfigs : [])
    .concat(Array.isArray(casc && casc.models) ? casc.models : []);
  const rows = (d.userStatus && Array.isArray(d.userStatus.models) ? d.userStatus.models : [])
    .concat(Array.isArray(d.models) ? d.models : [])
    .concat(cfgModels);
  const models = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object' || r.disabled) continue;
    const modelId = (r.modelOrAlias && r.modelOrAlias.model) || r.modelId || r.model || '';
    const q = r.quotaInfo || {};
    const remaining = num01(q.remainingFraction);
    models.push({
      label: typeof r.label === 'string' && r.label ? r.label : String(modelId || 'model'),
      modelId: String(modelId || ''),
      remainingPct: remaining == null ? null : Math.round(remaining * 100),
      resetsAtMs: parseTimeMs(q.resetTime)
    });
  }
  return { credits, planTier, models };
}

// RetrieveUserQuotaSummary → one pool per group with 5h and weekly readings.
// Accepts {groups} or the {response: {groups}} envelope some servers send.
// When a group carries no id, it is derived from its bucket ids (gemini-5h → gemini).
function normalizeSummary(data) {
  const d = (data && typeof data === 'object') ? data : {};
  const groups = Array.isArray(d.groups) ? d.groups
    : (d.response && Array.isArray(d.response.groups) ? d.response.groups : []);
  const byId = new Map();
  const poolId = (g) => {
    const id = String((g && (g.id || g.groupId)) || '');
    if (id) return id;
    for (const b of (g && Array.isArray(g.buckets) ? g.buckets : [])) {
      const m = String((b && b.bucketId) || '').match(/^(.+)-(?:5h|weekly)$/);
      if (m) return m[1];
    }
    return '';
  };
  for (const g of groups) {
    if (!g || typeof g !== 'object') continue;
    const id = poolId(g);
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, { id, label: groupLabel(id), fiveHour: null, weekly: null });
    const pools_ = byId.get(id);
    const pick = (win) => {
      const buckets = Array.isArray(g.buckets) ? g.buckets : [];
      const b = buckets.find((x) => x && x.window === win) || null;
      if (!b) return null;
      if (b.remainingAmount != null && num01(b.remainingFraction) == null) return null;
      return {
        remaining: num01(b.remainingFraction) == null ? 0 : Math.round(num01(b.remainingFraction) * 100),
        resetsAtMs: parseTimeMs(b.resetTime),
        disabled: b.disabled === true
      };
    };
    const fiveHour = pick('5h');
    const weekly = pick('weekly');
    if (fiveHour) pools_.fiveHour = fiveHour;
    if (weekly) pools_.weekly = weekly;
  }
  return [...byId.values()];
}

// Pools → gauges in used % (matching our Claude/Codex gauges).
// Disabled 5h falls back to the weekly reading and is labeled weekly.
function poolGauges(pools, models) {
  const gauges = [];
  for (const p of pools || []) {
    let reading = p.fiveHour;
    let fromWeekly = false;
    if (!reading || reading.disabled) {
      if (!p.weekly) continue;
      reading = p.weekly;
      fromWeekly = true;
    }
    gauges.push({
      id: p.id,
      label: p.label,
      usedPct: 100 - (reading.remaining || 0),
      resetsAtMs: reading.resetsAtMs,
      weekly: p.weekly ? { usedPct: 100 - (p.weekly.remaining || 0), resetsAtMs: p.weekly.resetsAtMs } : null,
      fromWeekly
    });
  }
  if (gauges.length || !(models || []).length) return gauges;
  const known = models.filter((m) => m.remainingPct != null);
  if (!known.length) return gauges;
  const lowest = known.sort((a, b) => a.remainingPct - b.remainingPct)[0];
  return [{
    id: 'models', label: 'Models', usedPct: 100 - lowest.remainingPct,
    resetsAtMs: lowest.resetsAtMs, weekly: null, fromWeekly: false
  }];
}

function historyPath(dir) {
  return path.join(dir, HISTORY_FILE);
}

function loadHistory(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(historyPath(dir), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}

function trimHistory(hist, now = Date.now()) {
  const cutoff = now - HISTORY_DAYS * 24 * 3600 * 1000;
  const out = {};
  for (const [id, points] of Object.entries(hist || {})) {
    const kept = (Array.isArray(points) ? points : []).filter((p) => p && p.t >= cutoff);
    if (kept.length) out[id] = kept;
  }
  return out;
}

function appendHistory(hist, gauges, now = Date.now()) {
  const out = {};
  for (const [id, points] of Object.entries(hist || {})) out[id] = Array.isArray(points) ? points.slice() : [];
  for (const g of gauges || []) {
    if (!g || !g.id) continue;
    // Record which window the reading came from: a 5h-disabled gauge reports
    // the weekly reading, and the trend must not mix the two scales.
    // At most one point per 5-minute bucket per pool: readings inside the
    // last point's bucket replace it instead of appending, unless the window
    // changed (that jump is the signal, so it is always appended).
    const w = g.fromWeekly ? 'weekly' : '5h';
    const list = (out[g.id] = out[g.id] || []);
    const last = list[list.length - 1];
    const bucket = Math.floor(now / (5 * 60000));
    if (last && last.w === w && Math.floor(last.t / (5 * 60000)) === bucket) {
      list[list.length - 1] = { t: now, used: g.usedPct, w };
    } else list.push({ t: now, used: g.usedPct, w });
  }
  return trimHistory(out, now);
}

// Directory sizes without following symlinks.
function dirSize(root) {
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const full = path.join(root, e.name);
    try {
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) total += dirSize(full);
      else if (st.isFile()) total += st.size;
    } catch { /* vanished mid-scan */ }
  }
  return total;
}

const GEMINI_HOME = () => process.env.ANTIGRAVITY_HOME || path.join(os.homedir(), '.gemini');

// Cache directory sizes, memoized per home dir for ten minutes: the poller
// calls this every poll and the trees rarely change between polls.
const CACHE_TTL_MS = 10 * 60 * 1000;
let sizeCache = { at: 0, home: '', value: null };

function cacheSizes(home = GEMINI_HOME(), now = Date.now()) {
  if (sizeCache.value && sizeCache.home === home && now - sizeCache.at < CACHE_TTL_MS) return sizeCache.value;
  let value = { app: '', brain: 0, conversations: 0 };
  for (const app of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
    const brain = path.join(home, app, 'brain');
    const conv = path.join(home, app, 'conversations');
    let brainSize = 0, convSize = 0, found = false;
    try { if (fs.statSync(brain).isDirectory()) { found = true; brainSize = dirSize(brain); } } catch { /* absent */ }
    try { if (fs.statSync(conv).isDirectory()) { found = true; convSize = dirSize(conv); } } catch { /* absent */ }
    if (found) { value = { app, brain: brainSize, conversations: convSize }; break; }
  }
  sizeCache = { at: now, home, value };
  return value;
}

// --- I/O layer (thin; injected for tests where it matters) ---

async function psOutput(exec = execFileAsync, platform = process.platform) {
  try {
    return await runOut(exec, platform === 'win32' ? 'powershell' : 'ps', platform === 'win32'
      ? ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress']
      : ['-A', '-ww', '-o', 'pid,ppid,args']);
  } catch {
    return '';
  }
}

function psRows(out, platform = process.platform) {
  if (platform === 'win32') {
    let arr = [];
    try {
      const j = JSON.parse(out || 'null');
      arr = Array.isArray(j) ? j : (j ? [j] : []);
    } catch { return []; }
    return arr.map((r) => ({ pid: Number(r.ProcessId), cmdline: String(r.CommandLine || '') }))
      .filter((r) => Number.isInteger(r.pid));
  }
  return String(out || '').split('\n').map((line) => {
    const m = line.match(/^\s*(\d+)\s+\d+\s+(.*)$/);
    return m ? { pid: Number(m[1]), cmdline: m[2] } : null;
  }).filter(Boolean);
}

// `netstat -ano -p TCP` LISTENING rows for one pid (Windows).
function parseNetstat(pid, out) {
  const rows = [];
  for (const line of String(out || '').split('\n')) {
    const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
    if (m && Number(m[2]) === Number(pid)) rows.push(Number(m[1]));
  }
  return [...new Set(rows)];
}

async function listenOutput(pid, exec = execFileAsync, platform = process.platform) {
  try {
    if (platform === 'win32') {
      return await runOut(exec, 'netstat', ['-ano', '-p', 'TCP']);
    }
    return await runOut(exec, 'lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-p', String(pid)]);
  } catch {
    return '';
  }
}

function requestJson({ host, port, path: apiPath, token, body, httpsFirst = true, timeoutMs = TIMEOUT_MS }) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body || {});
  const attempt = (secure) => new Promise((resolve) => {
    const lib = secure ? https : http;
    let req = null;
    const done = (result) => { try { req && req.destroy(); } catch { /* done */ } resolve(result); };
    try {
      req = lib.request({
        host, port, path: apiPath, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), [CSRF_HEADER]: token },
        timeout: timeoutMs,
        ...(secure ? { rejectUnauthorized: false } : {})
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let data = null;
          try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
          done({ status: res.statusCode || 0, data });
        });
      });
      req.on('timeout', () => done({ status: 0, data: null, error: 'timeout' }));
      req.on('error', (e) => done({ status: 0, data: null, error: String((e && e.message) || e) }));
      req.write(payload);
      req.end();
    } catch (e) {
      done({ status: 0, data: null, error: String((e && e.message) || e) });
    }
  });
  const run = async () => {
    const order = httpsFirst ? [true, false] : [false];
    let last = { status: 0, data: null, error: 'unreachable' };
    for (const secure of order) {
      last = await attempt(secure); // eslint-disable-line no-await-in-loop
      if (last.status) return last;
    }
    return last;
  };
  return run();
}

// Locate running servers without executing anything from them. The process must
// carry an --app_data_dir marker naming antigravity (other vendors ship a
// binary with the same name and must never match). Hub discovery files also
// name the hub's HTTPS and HTTP ports, which lead the probe order.
async function findServers({ exec = execFileAsync, readHub = null, platform = process.platform } = {}) {
  const found = [];
  const rows = psRows(await psOutput(exec, platform), platform);
  for (const { pid, cmdline } of rows) {
    if (!isServerLine(cmdline)) continue;
    const marker = appDirOf(cmdline);
    if (!marker || !/antigravity/i.test(marker)) continue;
    const appDataDir = marker.toLowerCase();
    const portArg = Number(cliArg(cmdline, 'extension_server_port') || cliArg(cmdline, 'hub-port') || 0) || 0;
    let token = cliArg(cmdline, 'csrf_token') || '';
    let hubText = '';
    if (!token) {
      const hubDir = readHub || ((app, port) => hubCandidates(path.join(GEMINI_HOME(), app), port, fsDeps()));
      for (const file of hubDir(appDataDir, portArg)) {
        try { hubText = fs.readFileSync(file, 'utf8'); token = parseHubFile(hubText); } catch { token = ''; hubText = ''; }
        if (token) break;
      }
    }
    const ports = [];
    for (const p of hubPorts(hubText)) if (!ports.includes(p)) ports.push(p);
    if (portArg) ports.push(portArg);
    const listen = platform === 'win32' ? parseNetstat(pid, await listenOutput(pid, exec, platform)) : listenPorts(pid, await listenOutput(pid, exec, platform));
    for (const p of listen) if (!ports.includes(p)) ports.push(p);
    if (!token || !ports.length) continue;
    found.push({ pid, appDataDir, token, ports });
  }
  return found;
}

async function findServer(opts = {}) {
  const found = await findServers(opts);
  return found.length ? found[0] : null;
}

const fsDeps = () => ({
  readdir: (d) => fs.readdirSync(d),
  statMtimeMs: (f) => fs.statSync(f).mtimeMs
});

// One poll: status, optional summary, normalized pools and credits. Only 2xx
// counts as success. Every candidate is probed; ranked best answer wins:
// pools first, then any other success, then auth, then error.
async function pollQuota({ find = findServers, request = requestJson } = {}) {
  const found = await find();
  const list = Array.isArray(found) ? found : (found ? [found] : []);
  if (!list.length) return { state: 'not-found' };
  const ok = (status) => Number.isInteger(status) && status >= 200 && status < 300;
  let best = null;
  const consider = (rank, result) => { if (!best || rank > best.rank) best = { rank, result }; };
  for (const server of list) {
    for (const port of server.ports || []) {
      let res;
      try {
        res = await request({ host: '127.0.0.1', port, path: STATUS_PATH, token: server.token, body: REQUEST_BODY });
      } catch { continue; }
      if (res && (res.status === 401 || res.status === 403)) { consider(1, { state: 'auth' }); break; }
      if (!(res && ok(res.status) && res.data)) continue;
      const status = normalizeStatus(res.data);
      let pools = [];
      try {
        const sum = await request({ host: '127.0.0.1', port, path: SUMMARY_PATH, token: server.token, body: REQUEST_BODY });
        if (sum && ok(sum.status) && sum.data) pools = normalizeSummary(sum.data);
      } catch { /* summary is optional */ }
      const out = { state: 'ok', pools, models: status.models, credits: status.credits, planTier: status.planTier };
      if (pools.length) return out;
      consider(2, out);
    }
  }
  return best ? best.result : { state: 'error' };
}

module.exports = {
  STATUS_PATH, SUMMARY_PATH, CSRF_HEADER, HISTORY_FILE,
  cliArg, redactCli, hubCandidates, parseHubFile, hubPorts, listenPorts, parseNetstat, appDirOf,
  normalizeStatus, normalizeSummary, poolGauges, loadHistory, appendHistory, trimHistory,
  dirSize, cacheSizes, psRows, findServer, findServers, pollQuota, requestJson
};
