'use strict';

// Reads local Claude and Codex transcripts into per-session token/slot summaries
// and aligns them against plan quota windows.
const fs = require('node:fs');
const path = require('node:path');
const { modelWeight, weightedUnits, quotaResetSeconds, risingSpans } = require('./quota-calibration');
const { projectNameOf } = require('./scan');

const SLOT_MS = 15 * 60 * 1000;
const FIVE_HOUR_MINUTES = 300;
const WEEK_MINUTES = 10080;
const EIGHT_DAYS_MS = 8 * 24 * 3600 * 1000;
const REPORT_CWD_RE = /claude-report-work|ide-companio-work/i;

function toMs(value, fallback) {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : fallback;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
  }
  return fallback;
}

function resolveBounds({ from, to } = {}) {
  const now = Date.now();
  const endMs = toMs(to, now);
  const startMs = toMs(from, (to !== undefined ? endMs : now) - EIGHT_DAYS_MS);
  return { fromMs: startMs, toMs: endMs };
}

function estimateRange(units, stats) {
  if (!(units > 0) || !(stats?.p25 > 0 && stats?.p75 > 0)) return null;
  const u = stats.count >= 4 ? 1.25 : 1.5;
  return [units / (stats.p75 * u), (units * u) / stats.p25];
}

function walkFiles(root, match, fromMs) {
  const out = [];
  if (!root) return out;
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && match(entry.name)) {
        try {
          if (fs.statSync(full).mtimeMs >= fromMs) out.push(full);
        } catch { /* vanished during scan */ }
      }
    }
  };
  walk(root);
  return out;
}

function addModelUsage(byModel, model, { input = 0, output = 0, cacheRead = 0, cacheCreate = 0, turns = 0 }) {
  const entry = (byModel[model] ||= { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, turns: 0 });
  entry.input += input;
  entry.output += output;
  entry.cacheRead += cacheRead;
  entry.cacheCreate += cacheCreate;
  entry.turns += turns;
}

function addSlotUnits(slotMap, t, units) {
  if (!(units > 0)) return;
  const slotStart = Math.floor(t / SLOT_MS) * SLOT_MS;
  slotMap.set(slotStart, (slotMap.get(slotStart) || 0) + units);
}

function sortedSlots(slotMap) {
  return [...slotMap.entries()].sort((a, b) => a[0] - b[0]);
}

function claudeFileMeta(projectsDir, file) {
  const parts = path.relative(projectsDir, file).split(path.sep);
  const topDir = parts[0] || '';
  const subIdx = parts.indexOf('subagents');
  const isSub = subIdx !== -1;
  const id = isSub && subIdx >= 1 ? parts[subIdx - 1] : path.basename(file, '.jsonl');
  return { id, topDir, isSub };
}

function cleanClaudeModel(model) {
  const s = typeof model === 'string' ? model.trim() : '';
  return s && !s.startsWith('<') ? s : 'unknown';
}

function readClaudeSessionUsage(projectsDir, { from, to } = {}) {
  const { fromMs, toMs } = resolveBounds({ from, to });
  const files = walkFiles(projectsDir, (name) => name.endsWith('.jsonl'), fromMs)
    .map((file) => ({ file, ...claudeFileMeta(projectsDir, file) }))
    // Main session files precede subagent files so cwd and first-seen message chunks are deterministic.
    .sort((a, b) => (a.isSub - b.isSub) || a.file.localeCompare(b.file));

  const seen = new Map();
  const sessions = new Map();

  for (const { file, id, topDir } of files) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }

    let session = sessions.get(id);
    if (!session) {
      session = { id, topDir, cwd: '', firstAt: null, lastAt: null, byModel: {}, slotMap: new Map() };
      sessions.set(id, session);
    }

    for (const line of raw.split('\n')) {
      if (!line) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      if (typeof r.cwd === 'string' && r.cwd && !session.cwd) session.cwd = r.cwd;

      const t = r.timestamp ? Date.parse(r.timestamp) : NaN;
      if (!Number.isFinite(t) || t < fromMs || t > toMs) continue;
      if (session.firstAt === null || t < session.firstAt) session.firstAt = t;
      if (session.lastAt === null || t > session.lastAt) session.lastAt = t;

      if (r.type !== 'assistant' || !r.message?.usage) continue;
      const u = r.message.usage;
      const msgKey = `${r.message.id || ''}:${r.requestId || ''}`;
      const model = cleanClaudeModel(r.message.model);
      const mw = modelWeight('claude', model);
      const outTok = Math.max(0, Number(u.output_tokens) || 0);

      if (msgKey !== ':' && seen.has(msgKey)) {
        const prevOut = seen.get(msgKey);
        const delta = Math.max(outTok - prevOut, 0);
        if (delta > 0) {
          seen.set(msgKey, prevOut + delta);
          addModelUsage(session.byModel, model, { output: delta });
          addSlotUnits(session.slotMap, t, weightedUnits({ output: delta, modelWeight: mw, effortMultiplier: 1 }));
        }
        continue;
      }

      if (msgKey !== ':') seen.set(msgKey, outTok);
      const inTok = Math.max(0, Number(u.input_tokens) || 0);
      const cacheRead = Math.max(0, Number(u.cache_read_input_tokens) || 0);
      const cacheCreate = Math.max(0, Number(u.cache_creation_input_tokens) || 0);
      addModelUsage(session.byModel, model, { input: inTok, output: outTok, cacheRead, cacheCreate, turns: 1 });
      addSlotUnits(session.slotMap, t, weightedUnits({
        input: inTok, output: outTok, cacheRead, cacheCreate, modelWeight: mw, effortMultiplier: 1
      }));
    }
  }

  const out = [];
  for (const s of sessions.values()) {
    if (s.firstAt === null || Object.keys(s.byModel).length === 0) continue;
    out.push({
      id: s.id,
      source: REPORT_CWD_RE.test(s.cwd) ? 'report' : 'claude',
      cwd: s.cwd,
      project: s.cwd ? projectNameOf(s.cwd) : s.topDir,
      firstAt: s.firstAt,
      lastAt: s.lastAt,
      byModel: s.byModel,
      slots: sortedSlots(s.slotMap)
    });
  }
  return out.sort((a, b) => b.lastAt - a.lastAt);
}

function pickCodexRateWindow(rl, targetMinutes, fallbackWin) {
  const valid = (w) => Number.isFinite(w?.used_percent) && w.used_percent >= 0 && w.used_percent <= 100;
  const list = [rl.primary, rl.secondary].filter(valid);
  const exact = list.find((w) => w.window_minutes === targetMinutes);
  if (exact) return exact;
  return fallbackWin && fallbackWin.window_minutes == null && valid(fallbackWin) ? fallbackWin : null;
}

function readCodexSessionUsage(sessionsDir, { from, to } = {}) {
  const { fromMs, toMs } = resolveBounds({ from, to });
  const files = walkFiles(sessionsDir, (name) => /^rollout-.*\.jsonl$/.test(name), fromMs);
  const out = [];

  for (const file of files) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }

    let id = path.basename(file, '.jsonl');
    let cwd = '';
    let model = '';
    let prevTotals = null;
    let firstAt = null;
    let lastAt = null;
    const byModel = {};
    const slotMap = new Map();
    const readings = { fiveHour: [], sevenDay: [] };

    for (const line of raw.split('\n')) {
      if (!line) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      const payload = rec?.payload;
      if (!payload || typeof payload !== 'object') continue;

      if (rec.type === 'session_meta' && typeof payload.id === 'string' && payload.id.trim()) {
        id = payload.id.trim();
      }
      if ((rec.type === 'session_meta' || rec.type === 'turn_context') && typeof payload.cwd === 'string' && payload.cwd) {
        cwd = payload.cwd;
      }
      if (typeof payload.model === 'string' && payload.model.trim()) {
        model = payload.model.trim();
      }
      if (payload.type !== 'token_count') continue;

      const t = rec.timestamp ? Date.parse(rec.timestamp) : NaN;
      if (!Number.isFinite(t) || t > toMs) continue;

      const totals = payload.info?.total_token_usage;
      const last = payload.info?.last_token_usage;
      let deltaInput = 0;
      let cacheRead = 0;
      let cacheCreate = 0;
      let output = 0;
      let input = 0;

      if (totals) {
        deltaInput = Math.max(0, (totals.input_tokens || 0) - (prevTotals?.input_tokens || 0));
        cacheRead = Math.max(0, (totals.cached_input_tokens || 0) - (prevTotals?.cached_input_tokens || 0));
        cacheCreate = Math.max(0, (totals.cache_write_input_tokens || 0) - (prevTotals?.cache_write_input_tokens || 0));
        output = Math.max(0, (totals.output_tokens || 0) - (prevTotals?.output_tokens || 0));
        input = Math.max(0, deltaInput - cacheRead - cacheCreate);
        prevTotals = totals;
      } else if (last) {
        cacheRead = Math.max(0, last.cached_input_tokens || 0);
        cacheCreate = Math.max(0, last.cache_write_input_tokens || 0);
        output = Math.max(0, last.output_tokens || 0);
        input = Math.max(0, (last.input_tokens || 0) - cacheRead - cacheCreate);
      }

      if (t < fromMs) continue;
      if (firstAt === null || t < firstAt) firstAt = t;
      if (lastAt === null || t > lastAt) lastAt = t;

      if (input > 0 || output > 0 || cacheRead > 0 || cacheCreate > 0) {
        const m = (typeof payload.info?.model === 'string' && payload.info.model.trim()) || model || 'unknown';
        addModelUsage(byModel, m, { input, output, cacheRead, cacheCreate, turns: 1 });
        addSlotUnits(slotMap, t, weightedUnits({
          input, output, cacheRead, cacheCreate, modelWeight: modelWeight('codex', m), effortMultiplier: 1
        }));
      }

      const rl = payload.rate_limits;
      if (rl && (rl.limit_id == null || rl.limit_id === 'codex')) {
        const five = pickCodexRateWindow(rl, FIVE_HOUR_MINUTES, rl.primary);
        const seven = pickCodexRateWindow(rl, WEEK_MINUTES, rl.secondary);
        if (five) readings.fiveHour.push({ t, pct: five.used_percent, resetsAt: quotaResetSeconds(five.resets_at ?? five.resetsAt) });
        if (seven) readings.sevenDay.push({ t, pct: seven.used_percent, resetsAt: quotaResetSeconds(seven.resets_at ?? seven.resetsAt) });
      }
    }

    if (firstAt === null || (Object.keys(byModel).length === 0 && !readings.fiveHour.length && !readings.sevenDay.length)) {
      continue;
    }
    readings.fiveHour.sort((a, b) => a.t - b.t);
    readings.sevenDay.sort((a, b) => a.t - b.t);
    out.push({
      id,
      source: 'codex',
      cwd,
      project: cwd ? projectNameOf(cwd) : '',
      firstAt,
      lastAt,
      byModel,
      slots: sortedSlots(slotMap),
      readings
    });
  }

  return out.sort((a, b) => b.lastAt - a.lastAt);
}

function slotOverlaps(slotStart, from, to) {
  if (from === to) return slotStart <= from && from < slotStart + SLOT_MS;
  return slotStart + SLOT_MS > from && slotStart <= to;
}

function roundTenth(n) {
  return Math.round(n * 10) / 10;
}

function codexSpans(sessions, winKey) {
  const readings = [];
  for (const s of sessions) {
    for (const r of s.readings?.[winKey] || []) {
      if (Number.isFinite(r?.t) && Number.isFinite(r?.pct)) readings.push(r);
    }
  }
  readings.sort((a, b) => a.t - b.t);

  const spans = [];
  let cur = null;
  for (const r of readings) {
    const reset = r.resetsAt ?? null;
    if (!cur || reset !== cur.resetsAt || r.pct < cur.endPct) {
      if (cur) spans.push(cur);
      cur = { resetsAt: reset, from: r.t, to: r.t, startPct: r.pct, endPct: r.pct, count: 1 };
    } else {
      cur.to = r.t;
      cur.endPct = r.pct;
      cur.count += 1;
    }
  }
  if (cur) spans.push(cur);
  return spans;
}

function buildPlanWindow({ provider, winKey, resetsAt, from, to, startPct, endPct, multiReading, sessions, calibration }) {
  let totalCodingUnits = 0;
  let reportUnits = 0;
  const activeCoding = [];

  for (const s of sessions) {
    let sUnits = 0;
    for (const [slotStart, u] of s.slots || []) {
      if (slotOverlaps(slotStart, from, to)) sUnits += u;
    }
    if (!(sUnits > 0)) continue;
    if (s.source === 'report') reportUnits += sUnits;
    else {
      totalCodingUnits += sUnits;
      activeCoding.push({ session: s, units: sUnits });
    }
  }

  const totalLocalUnits = totalCodingUnits + reportUnits;
  if (!(endPct > startPct) && !multiReading && !(totalLocalUnits > 0)) return null;

  const deltaPct = Math.max(0, roundTenth(endPct - startPct));
  const stats = calibration?.[winKey];
  const estimatedLocal = estimateRange(totalLocalUnits, stats);
  const reportRuns = {
    units: Math.round(reportUnits),
    estimated: estimateRange(reportUnits, stats)
  };

  let unexplained = null;
  if (deltaPct > 0) {
    if (estimatedLocal && deltaPct > estimatedLocal[1]) unexplained = roundTenth(deltaPct - estimatedLocal[1]);
    else if (totalLocalUnits === 0) unexplained = deltaPct;
  }
  const attributableDelta = unexplained != null ? Math.max(0, roundTenth(deltaPct - unexplained)) : deltaPct;

  const sessionEntries = activeCoding
    .map(({ session, units: sUnits }) => ({
      id: session.id,
      project: session.project,
      units: Math.round(sUnits),
      estimated: estimateRange(sUnits, stats),
      attributed: totalLocalUnits > 0 && attributableDelta > 0
        ? roundTenth((attributableDelta * sUnits) / totalLocalUnits)
        : 0
    }))
    .sort((a, b) => b.units - a.units);

  return {
    provider,
    window: winKey,
    resetsAt,
    from,
    to,
    startPct,
    endPct,
    deltaPct,
    estimatedLocal,
    reportRuns,
    unexplained,
    sessions: sessionEntries
  };
}

function planWindows({ history = [], sessions = [], calibration = {}, provider = 'claude' } = {}) {
  const windows = [];
  const matching = sessions.filter((s) => (
    provider === 'codex' ? s.source === 'codex' : (s.source === 'claude' || s.source === 'report')
  ));

  if (provider === 'codex') {
    for (const winKey of ['fiveHour', 'sevenDay']) {
      for (const span of codexSpans(matching, winKey)) {
        const w = buildPlanWindow({
          provider: 'codex',
          winKey,
          resetsAt: span.resetsAt,
          from: span.from,
          to: span.to,
          startPct: span.startPct,
          endPct: span.endPct,
          multiReading: span.count > 1,
          sessions: matching,
          calibration
        });
        if (w) windows.push(w);
      }
    }
  } else {
    const sortedHistory = [...history].filter((p) => Number.isFinite(p?.t)).sort((a, b) => a.t - b.t);
    for (const [winKey, histKey] of [['fiveHour', 's'], ['sevenDay', 'w']]) {
      for (const span of risingSpans(sortedHistory, histKey, 0)) {
        const w = buildPlanWindow({
          provider: 'claude',
          winKey,
          resetsAt: span.reset,
          from: span.startT,
          to: span.endT,
          startPct: span.startVal,
          endPct: span.endVal,
          multiReading: span.endT > span.startT,
          sessions: matching,
          calibration
        });
        if (w) windows.push(w);
      }
    }
  }

  return windows.sort((a, b) => (b.to - a.to) || a.window.localeCompare(b.window));
}

function groupByReset(points) {
  const groups = new Map();
  for (const p of points) {
    const key = p.resetsAt ?? null;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(p);
  }
  const out = [];
  for (const [resetsAt, pts] of groups.entries()) {
    pts.sort((a, b) => a.t - b.t);
    const first = pts[0];
    const last = pts[pts.length - 1];
    out.push({
      resetsAt,
      from: first.t,
      to: last.t,
      startPct: first.pct,
      endPct: last.pct,
      deltaPct: Math.max(0, roundTenth(last.pct - first.pct))
    });
  }
  return out;
}

function collectProviderReadings(history, sessions, provider) {
  const fiveHour = [];
  const sevenDay = [];
  if (provider === 'codex') {
    for (const s of sessions) {
      for (const r of s.readings?.fiveHour || []) {
        if (!Number.isFinite(r?.t) || !Number.isFinite(r?.pct)) continue;
        fiveHour.push({ t: r.t, pct: r.pct, resetsAt: quotaResetSeconds(r.resetsAt) });
      }
      for (const r of s.readings?.sevenDay || []) {
        if (!Number.isFinite(r?.t) || !Number.isFinite(r?.pct)) continue;
        sevenDay.push({ t: r.t, pct: r.pct, resetsAt: quotaResetSeconds(r.resetsAt) });
      }
    }
    return { fiveHour, sevenDay };
  }

  const fiveMs = FIVE_HOUR_MINUTES * 60 * 1000;
  const weekMs = WEEK_MINUTES * 60 * 1000;
  for (const p of history || []) {
    if (!Number.isFinite(p?.t)) continue;
    const sr = quotaResetSeconds(p?.sr);
    if (Number.isFinite(p?.s) && sr && sr * 1000 > p.t - fiveMs) {
      fiveHour.push({ t: p.t, pct: p.s, resetsAt: sr });
    }
    const wr = quotaResetSeconds(p?.wr);
    if (Number.isFinite(p?.w) && wr && wr * 1000 > p.t - weekMs) {
      sevenDay.push({ t: p.t, pct: p.w, resetsAt: wr });
    }
  }
  return { fiveHour, sevenDay };
}

function aggregateProjects(activeCoding, totalLocalUnits, attributableDelta, stats) {
  const byProject = new Map();
  for (const { session, units } of activeCoding) {
    const name = session.project || 'Unknown';
    let entry = byProject.get(name);
    if (!entry) {
      entry = { name, units: 0, chats: 0 };
      byProject.set(name, entry);
    }
    entry.units += units;
    entry.chats += 1;
  }

  const list = [...byProject.values()]
    .map((entry) => ({
      name: entry.name,
      chats: entry.chats,
      attributed: totalLocalUnits > 0 && attributableDelta > 0
        ? roundTenth((attributableDelta * entry.units) / totalLocalUnits)
        : 0,
      estimated: estimateRange(entry.units, stats),
      _units: entry.units
    }))
    .sort((a, b) => (b._units - a._units) || (b.attributed - a.attributed) || a.name.localeCompare(b.name));

  const stripUnits = ({ _units, ...rest }) => rest;
  if (list.length <= 3) return list.map(stripUnits);

  const top = list.slice(0, 3).map(stripUnits);
  const tail = list.slice(3);
  const sumUnits = tail.reduce((acc, p) => acc + p._units, 0);
  const sumChats = tail.reduce((acc, p) => acc + p.chats, 0);
  const sumAttributed = roundTenth(tail.reduce((acc, p) => acc + p.attributed, 0));
  top.push({
    name: 'Other',
    chats: sumChats,
    attributed: sumAttributed,
    estimated: estimateRange(sumUnits, stats)
  });
  return top;
}

function buildFiveHourUsageWindow(group, sessions, calibration) {
  const { resetsAt, from, to, startPct, endPct, deltaPct } = group;
  const fiveMs = FIVE_HOUR_MINUTES * 60 * 1000;
  const windowStart = resetsAt ? resetsAt * 1000 - fiveMs : from;
  const windowEnd = resetsAt ? resetsAt * 1000 : to;
  const matchEnd = resetsAt && windowStart < windowEnd ? windowEnd - 1 : windowEnd;

  let totalCodingUnits = 0;
  let reportUnits = 0;
  const activeCoding = [];

  for (const s of sessions) {
    let sUnits = 0;
    for (const [slotStart, u] of s.slots || []) {
      if (slotOverlaps(slotStart, windowStart, matchEnd)) sUnits += u;
    }
    if (!(sUnits > 0)) continue;
    if (s.source === 'report') reportUnits += sUnits;
    else {
      totalCodingUnits += sUnits;
      activeCoding.push({ session: s, units: sUnits });
    }
  }

  const totalLocalUnits = totalCodingUnits + reportUnits;
  const stats = calibration?.fiveHour;
  const estimatedLocal = estimateRange(totalLocalUnits, stats);
  const notSeen = deltaPct > 0
    ? (estimatedLocal && deltaPct > estimatedLocal[1]
      ? roundTenth(deltaPct - estimatedLocal[1])
      : (totalLocalUnits === 0 ? deltaPct : null))
    : null;
  const attributableDelta = notSeen != null ? Math.max(0, roundTenth(deltaPct - notSeen)) : deltaPct;
  const reportRuns = reportUnits > 0 && totalLocalUnits > 0 && attributableDelta > 0
    ? roundTenth((attributableDelta * reportUnits) / totalLocalUnits)
    : (reportUnits > 0 ? 0 : null);

  return {
    start: windowStart,
    resetsAt,
    startPct,
    endPct,
    deltaPct,
    projects: aggregateProjects(activeCoding, totalLocalUnits, attributableDelta, stats),
    reportRuns,
    notSeen,
    _hasLocal: totalLocalUnits > 0,
    _to: to
  };
}

function stripWindowMeta(win) {
  if (!win) return null;
  const { _hasLocal, _to, ...clean } = win;
  return clean;
}

function planUsageForProvider({ history = [], sessions = [], calibration = {}, provider, label, now = Date.now() }) {
  const matching = (sessions || []).filter((s) => (
    provider === 'codex' ? s.source === 'codex' : (s.source === 'claude' || s.source === 'report')
  ));
  const { fiveHour, sevenDay } = collectProviderReadings(history, matching, provider);
  const fiveGroups = groupByReset(fiveHour);
  const windows = fiveGroups.map((g) => buildFiveHourUsageWindow(g, matching, calibration));

  const active = windows
    .filter((w) => w.resetsAt && w.resetsAt * 1000 > now)
    .sort((a, b) => ((b.start <= now ? 1 : 0) - (a.start <= now ? 1 : 0)) || (b.resetsAt - a.resetsAt));
  const current = stripWindowMeta(active[0] || null);

  const earlier = windows
    .filter((w) => (!w.resetsAt || w.resetsAt * 1000 <= now) && (w.deltaPct >= 1 || w._hasLocal))
    .sort((a, b) => ((b.resetsAt ? b.resetsAt * 1000 : b._to) - (a.resetsAt ? a.resetsAt * 1000 : a._to)) || (b.start - a.start))
    .slice(0, 5)
    .map(stripWindowMeta);

  const weekGroups = groupByReset(sevenDay).sort((a, b) => (
    ((b.resetsAt && b.resetsAt * 1000 > now ? 1 : 0) - (a.resetsAt && a.resetsAt * 1000 > now ? 1 : 0))
    || ((b.resetsAt || 0) - (a.resetsAt || 0))
    || (b.to - a.to)
  ));
  const wTop = weekGroups[0];
  const week = wTop ? {
    startPct: wTop.startPct,
    endPct: wTop.endPct,
    deltaPct: wTop.deltaPct,
    resetsAt: wTop.resetsAt
  } : null;

  if (!current && !earlier.length && !week) return null;
  return { provider, label, current, earlier, week };
}

function buildPlanUsage({ history = [], claudeSessions = [], codexSessions = [], calibrations = {}, now = Date.now() } = {}) {
  const providers = [
    planUsageForProvider({
      history,
      sessions: claudeSessions,
      calibration: calibrations?.claude || {},
      provider: 'claude',
      label: 'Claude',
      now
    }),
    planUsageForProvider({
      history: [],
      sessions: codexSessions,
      calibration: calibrations?.codex || {},
      provider: 'codex',
      label: 'Codex',
      now
    })
  ].filter(Boolean);
  return { providers };
}

function sumAttributed(windows, sessionId, provider, winKey) {
  let sum = 0;
  let found = false;
  for (const w of windows) {
    if (w.window !== winKey) continue;
    if (w.provider && w.provider !== provider) continue;
    const entry = (w.sessions || []).find((e) => e.id === sessionId);
    if (!entry) continue;
    sum += entry.attributed || 0;
    found = true;
  }
  return found ? roundTenth(sum) : null;
}

function sessionUsageRows(sessions, windows = [], calibration = {}) {
  const rows = {};
  for (const s of sessions || []) {
    if (!s || s.source === 'report') continue;
    const provider = s.source === 'codex' ? 'codex' : 'claude';
    let tokens = 0;
    let totalUnits = 0;
    const models = [];

    for (const [model, counts] of Object.entries(s.byModel || {})) {
      const input = counts.input || 0;
      const output = counts.output || 0;
      const cacheRead = counts.cacheRead || 0;
      const cacheCreate = counts.cacheCreate || 0;
      const turns = counts.turns || 0;
      const units = weightedUnits({
        input, output, cacheRead, cacheCreate,
        modelWeight: modelWeight(provider, model),
        effortMultiplier: 1
      });
      tokens += input + output + cacheRead + cacheCreate;
      totalUnits += units;
      models.push({ model, input, output, cacheRead, cacheCreate, turns, units });
    }
    models.sort((a, b) => b.units - a.units);

    const fiveEst = estimateRange(totalUnits, calibration?.fiveHour);
    const sevenEst = estimateRange(totalUnits, calibration?.sevenDay);
    const fiveAttributed = sumAttributed(windows, s.id, provider, 'fiveHour');
    const sevenAttributed = sumAttributed(windows, s.id, provider, 'sevenDay');
    const confidence = (fiveAttributed != null || sevenAttributed != null)
      ? 'measured'
      : (fiveEst || sevenEst) ? 'estimated' : 'tokens-only';

    rows[s.id] = {
      provider,
      tokens,
      models,
      fiveHour: { estimated: fiveEst, attributed: fiveAttributed },
      sevenDay: { estimated: sevenEst, attributed: sevenAttributed },
      confidence
    };
  }
  return rows;
}

module.exports = {
  SLOT_MS,
  FIVE_HOUR_MINUTES,
  WEEK_MINUTES,
  estimateRange,
  readClaudeSessionUsage,
  readCodexSessionUsage,
  planWindows,
  buildPlanUsage,
  sessionUsageRows
};
