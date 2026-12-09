'use strict';

// The Last 7 days digest: a light weekly card between live Metrics and the heavy
// monthly report. Pure computation over a worker scan result, so it is unit-testable.
const { dayKey } = require('./scan');
const { estimateValue } = require('./api-prices');

// File-write tool calls. Only Claude transcripts record tool calls today, so the
// digest labels this count as Claude file writes rather than all-source edits.
const EDIT_TOOLS = new Set(['edit', 'write', 'notebookedit', 'apply_patch', 'create_file', 'edit_file']);
const isEditTool = (name) => EDIT_TOOLS.has(String(name || '').toLowerCase());

function blankTokens() {
  return { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 };
}

function addTokens(into, t) {
  if (!t) return;
  into.input += t.input || 0;
  into.output += t.output || 0;
  into.cacheRead += t.cacheRead || 0;
  into.cacheCreate += t.cacheCreate || 0;
}

const totalOf = (t) => t.input + t.output + t.cacheRead + t.cacheCreate;

function countEdits(projects) {
  let edits = 0;
  for (const p of projects || []) {
    for (const [name, entry] of Object.entries(p.tools || {})) {
      if (isEditTool(name)) edits += (entry && entry.calls) || 0;
    }
  }
  return edits;
}

function sumProjects(projects) {
  const tokens = blankTokens();
  let sessions = 0, prompts = 0, turns = 0;
  for (const p of projects || []) {
    addTokens(tokens, p.tokens);
    sessions += p.sessions || 0;
    prompts += p.promptCount || 0;
    turns += (p.tokens && p.tokens.turns) || 0;
  }
  return { tokens, sessions, prompts, turns };
}

// scan: { projects, sources } from a days scan. days: the YYYY-MM-DD keys covered.
// labels: { [sourceId]: display label } for the by-source rows.
function buildDigest(scan, { days = [], labels = {} } = {}) {
  const projects = Array.isArray(scan && scan.projects) ? scan.projects : [];
  const totals = sumProjects(projects);
  const tokens = totals.tokens;
  const total = totalOf(tokens);

  const daySet = new Set(days);
  const perDay = new Map(days.map((d) => [d, { day: d, tokens: 0, prompts: 0, turns: 0 }]));
  for (const p of projects) {
    for (const [day, n] of Object.entries(p.daily || {})) {
      if (daySet.has(day)) perDay.get(day).tokens += n || 0;
    }
    for (const [day, n] of Object.entries(p.dailyTurns || {})) {
      if (daySet.has(day)) perDay.get(day).turns += n || 0;
    }
    // Prompts carry timestamps even when the scan does not identify projects.
    for (const prompt of Array.isArray(p.prompts) ? p.prompts : []) {
      if (!prompt || !prompt.at) continue;
      const date = new Date(prompt.at);
      if (!Number.isFinite(+date)) continue;
      const row = perDay.get(dayKey(date));
      if (row) row.prompts += 1;
    }
  }
  const daily = [...perDay.values()];
  const activeDays = daily.filter((d) => d.tokens > 0 || d.turns > 0 || d.prompts > 0);
  const heaviest = activeDays.reduce((best, d) => (!best || d.tokens > best.tokens ? d : best), null);

  const bySource = Object.entries((scan && scan.sources) || {})
    .map(([id, list]) => {
      const s = sumProjects(list);
      return { id, label: labels[id] || id, tokens: totalOf(s.tokens), sessions: s.sessions };
    })
    .sort((a, b) => b.tokens - a.tokens);

  const topProjects = projects
    .map((p) => ({ name: p.name, tokens: p.totalTokens || 0, sessions: p.sessions || 0, prompts: p.promptCount || 0 }))
    .sort((a, b) => b.tokens - a.tokens);

  // Hourly prompt histogram for the Today card, session spans for time spent,
  // and top models for chips and API-price valuation.
  const hours = new Array(24).fill(0);
  let spanHours = 0;
  const modelTokens = {};
  for (const p of projects) {
    (p.hours || []).forEach((n, i) => { if (i < 24) hours[i] += n || 0; });
    spanHours += p.sessionSpanHours || 0;
    for (const [model, n] of Object.entries(p.models || {})) modelTokens[model] = (modelTokens[model] || 0) + (n || 0);
  }
  const models = Object.entries(modelTokens)
    .map(([model, n]) => ({ model, tokens: n }))
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 4);
  const apiValue = estimateValue(modelTokens, tokens);

  return {
    days: days.slice(),
    sessions: totals.sessions,
    prompts: totals.prompts,
    turns: totals.turns,
    messages: totals.prompts + totals.turns,
    tokens: { ...tokens, total },
    edits: countEdits(projects),
    activeDays: activeDays.length,
    heaviestDay: heaviest ? { day: heaviest.day, tokens: heaviest.tokens } : null,
    daily,
    bySource,
    projects: topProjects,
    hours,
    spanHours: +spanHours.toFixed(1),
    models,
    apiValue
  };
}

module.exports = { buildDigest, isEditTool };
