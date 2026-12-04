'use strict';

// Tracks actual per-model token usage, converts it to weighted quota units,
// and compares estimated vs measured plan window movement.
const {
  modelWeight,
  effortMultiplier,
  weightedUnits,
  quotaResetSeconds
} = require('./quota-calibration');
const { formatPctRange } = require('./quota-estimate');

const USAGE_CAVEAT = 'Plan % counts all use of your account, including claude.ai and other devices. Readings are whole percents and refresh when the status line or usage poll runs. Model weights are approximate.';

function cleanCount(value) {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function kfmt(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(Math.round(v));
}

function friendlyModel(model, provider) {
  const raw = String(model || '').trim();
  const s = raw.toLowerCase();
  if (s.includes('haiku')) return 'Haiku';
  if (s.includes('sonnet')) return 'Sonnet';
  if (s.includes('opus')) return 'Opus';
  return raw || String(provider || '').trim();
}

function createUsageTally() {
  const rows = new Map();
  const totals = {
    requests: 0,
    failed: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheCreate: 0,
    units: 0,
    unreported: 0
  };

  function add(entry = {}) {
    const provider = entry?.provider || '';
    const model = entry?.model || '';
    const effort = entry?.effort || '';
    const kind = entry?.kind || '';
    const failed = Boolean(entry?.failed);
    const usage = entry?.usage;

    const key = `${provider}|${model}|${effort}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        provider,
        model,
        effort,
        requests: 0,
        failed: 0,
        kinds: {},
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheCreate: 0,
        units: 0
      };
      rows.set(key, row);
    }

    row.requests += 1;
    totals.requests += 1;

    if (failed) {
      row.failed += 1;
      totals.failed += 1;
    }

    if (kind) {
      row.kinds[kind] = (row.kinds[kind] || 0) + 1;
    }

    if (usage && typeof usage === 'object') {
      const input = cleanCount(usage.input);
      const output = cleanCount(usage.output);
      const cacheRead = cleanCount(usage.cacheRead);
      const cacheCreate = cleanCount(usage.cacheCreate);

      if (input + output + cacheRead + cacheCreate > 0) {
        const u = weightedUnits({
          input,
          output,
          cacheRead,
          cacheCreate,
          modelWeight: modelWeight(provider, model),
          effortMultiplier: effort ? effortMultiplier(effort) : 1
        });
        row.input += input;
        row.output += output;
        row.cacheRead += cacheRead;
        row.cacheCreate += cacheCreate;
        row.units += u;

        totals.input += input;
        totals.output += output;
        totals.cacheRead += cacheRead;
        totals.cacheCreate += cacheCreate;
        totals.units += u;
        return;
      }
    }

    totals.unreported += 1;
  }

  function summary() {
    const byModel = [...rows.values()].map((r) => ({
      ...r,
      kinds: { ...r.kinds },
      units: Math.round(r.units)
    }));
    const tokens = totals.input + totals.output + totals.cacheRead + totals.cacheCreate;
    return {
      byModel,
      totals: {
        requests: totals.requests,
        failed: totals.failed,
        input: totals.input,
        output: totals.output,
        cacheRead: totals.cacheRead,
        cacheCreate: totals.cacheCreate,
        tokens,
        units: Math.round(totals.units),
        unreported: totals.unreported
      }
    };
  }

  return { add, summary };
}

function estimatePct(units, calibrationWindow) {
  if (!(units > 0) || !(calibrationWindow?.p25 > 0 && calibrationWindow?.p75 > 0)) return null;
  const uncertainty = calibrationWindow.count >= 4 ? 1.25 : 1.5;
  return [
    units / (calibrationWindow.p75 * uncertainty),
    (units * uncertainty) / calibrationWindow.p25
  ];
}

function measureWindow(before, after, { endedAt } = {}) {
  const beforePct = Number.isFinite(before?.pct) ? before.pct : null;
  const afterPct = Number.isFinite(after?.pct) ? after.pct : null;
  if (beforePct == null || afterPct == null) {
    return { before: beforePct, after: afterPct, delta: null, reliable: false, reason: 'missing' };
  }

  const br = quotaResetSeconds(before.resetsAt);
  const ar = quotaResetSeconds(after.resetsAt);
  if ((br && ar && br !== ar) || afterPct < beforePct) {
    return { before: beforePct, after: afterPct, delta: null, reliable: false, reason: 'reset' };
  }

  if (Number.isFinite(endedAt) && (!Number.isFinite(after.seenAt) || after.seenAt < endedAt)) {
    return { before: beforePct, after: afterPct, delta: null, reliable: false, reason: 'stale' };
  }

  const delta = Math.round((afterPct - beforePct) * 10) / 10;
  if (delta <= 1) {
    return { before: beforePct, after: afterPct, delta, reliable: true, reason: 'granularity' };
  }
  return { before: beforePct, after: afterPct, delta, reliable: true };
}

function attribute(delta, ownUnits, otherUnits = 0) {
  if (!Number.isFinite(delta) || delta <= 0 || !(ownUnits > 0)) return 0;
  const denom = ownUnits + Math.max(0, Number(otherUnits) || 0);
  return denom > 0 ? Math.round((delta * ownUnits / denom) * 10) / 10 : 0;
}

function compareRun({ summary, before, after, calibration, otherUnits = 0, startedAt: _startedAt, endedAt } = {}) {
  const ownUnits = summary?.totals?.units || 0;
  const cleanOther = Math.round(Math.max(0, Number(otherUnits) || 0));
  const out = {};

  for (const win of ['fiveHour', 'sevenDay']) {
    const m = measureWindow(before?.[win], after?.[win], { endedAt });
    const est = estimatePct(ownUnits, calibration?.[win]);
    const attr = m.reliable && m.delta != null ? attribute(m.delta, ownUnits, cleanOther) : null;
    out[win] = {
      before: m.before,
      after: m.after,
      estimated: est,
      measured: m.delta,
      attributed: attr,
      reliable: m.reliable,
      ...(m.reason ? { reason: m.reason } : {}),
      otherUnits: cleanOther
    };
  }

  return out;
}

function formatModels(byModel, scope) {
  const grouped = new Map();
  for (const r of Array.isArray(byModel) ? byModel : []) {
    const name = friendlyModel(r.model, r.provider);
    if (!name) continue;
    grouped.set(name, (grouped.get(name) || 0) + (r.requests || 0));
  }
  const parts = [];
  for (const [name, count] of grouped.entries()) {
    parts.push(scope !== 'ask' || count > 1 ? `${name} ×${count}` : name);
  }
  return parts.join(' · ');
}

function formatEstimateRange(est) {
  if (!est) return 'quota impact unavailable';
  return 'tokens suggest ' + formatPctRange(est).replace(/~/g, '');
}

function formatWindowComparison(label, c, { detail = false } = {}) {
  const estStr = detail
    ? (c?.estimated ? 'estimated ' + formatPctRange(c.estimated) : 'quota impact unavailable')
    : formatEstimateRange(c?.estimated);
  const sep = detail ? ': ' : ' ';
  if (c?.reason === 'reset') {
    return `${label}${sep}window reset during run (${estStr})`;
  }
  if (c?.reliable) {
    const deltaStr = c.reason === 'granularity' ? '<1%' : `+${c.measured}%`;
    const attrStr = c.otherUnits > 0 && c.attributed != null
      ? (detail
        ? `; ~${c.attributed}% ours, ${kfmt(c.otherUnits)} other units during run`
        : `; ~${c.attributed}% ours, other activity during run`)
      : '';
    return `${label}${sep}${Math.round(c.before)}% → ${Math.round(c.after)}% (${deltaStr}; ${estStr}${attrStr})`;
  }
  if (c?.reason === 'stale') {
    return `${label}${sep}reading stale (${estStr})`;
  }
  return `${label}${sep}measured unavailable — connect the status line (${estStr})`;
}

function formatUsageLine(summary, comparison, { local = false, cancelled = false, scope = 'run' } = {}) {
  const totals = summary?.totals || { requests: 0, tokens: 0, unreported: 0 };
  const modelsStr = formatModels(summary?.byModel, scope);

  if (totals.tokens === 0 && totals.unreported > 0) {
    const reqLabel = `${totals.requests} ${totals.requests === 1 ? 'request' : 'requests'}`;
    const parts = [
      reqLabel,
      modelsStr,
      'tokens not reported',
      ...(local ? ['runs on this computer — no plan usage'] : []),
      ...(cancelled ? ['cancelled'] : [])
    ].filter(Boolean);
    return scope === 'ask' ? `This ask: ${parts.join(' · ')}` : parts.join(' · ');
  }

  const tokLabel = kfmt(totals.tokens);

  if (local) {
    return [
      `${tokLabel} tokens`,
      modelsStr,
      'runs on this computer — no plan usage',
      ...(cancelled ? ['cancelled'] : [])
    ].filter(Boolean).join(' · ');
  }

  if (scope === 'ask') {
    const est = comparison?.fiveHour?.estimated;
    const estText = est
      ? `${formatPctRange(est).replace(/^~/, '≈').replace(/~/g, '≈')} of 5-hour`
      : 'quota impact unavailable';
    return [
      `This ask: ${tokLabel} tokens`,
      modelsStr,
      estText,
      ...(cancelled ? ['cancelled'] : [])
    ].filter(Boolean).join(' · ');
  }

  const fiveHourStr = formatWindowComparison('5-hour', comparison?.fiveHour);
  return [
    `${tokLabel} tokens`,
    modelsStr,
    fiveHourStr,
    ...(cancelled ? ['cancelled'] : [])
  ].filter(Boolean).join(' · ');
}

function formatUsageDetail(summary, comparison, { local = false } = {}) {
  const lines = [];
  const byModel = Array.isArray(summary?.byModel) ? summary.byModel : [];
  const totals = summary?.totals || { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, unreported: 0 };

  for (const r of byModel) {
    const name = friendlyModel(r.model, r.provider) || 'Model';
    const effortTag = r.effort ? ` (${r.effort})` : '';
    const reqPart = `${r.requests} ${r.requests === 1 ? 'request' : 'requests'}${r.failed ? ` (${r.failed} failed)` : ''}`;
    const tokParts = [`in ${kfmt(r.input)}`, `out ${kfmt(r.output)}`];
    if (r.cacheRead > 0) tokParts.push(`cache read ${kfmt(r.cacheRead)}`);
    if (r.cacheCreate > 0) tokParts.push(`cache write ${kfmt(r.cacheCreate)}`);
    lines.push(`${name}${effortTag}: ${reqPart} · ${tokParts.join(', ')} · ${r.units} units`);
  }

  if (totals.unreported > 0) {
    lines.push(`${totals.unreported} ${totals.unreported === 1 ? 'request' : 'requests'} did not report token usage (not estimated).`);
  }

  if (local) {
    lines.push('Runs on this computer — no plan usage.');
  } else if (comparison) {
    if (comparison.fiveHour) {
      lines.push(formatWindowComparison('5-hour', comparison.fiveHour, { detail: true }));
    }
    if (comparison.sevenDay) {
      lines.push(formatWindowComparison('Weekly', comparison.sevenDay, { detail: true }));
    }
  }

  if (totals.cacheRead > (totals.input + totals.output) * 2) {
    lines.push('Cache reads weigh 0.1×, so a large token count can still mean a small %.');
  }

  if (!local) {
    lines.push(USAGE_CAVEAT);
  }

  return lines;
}

module.exports = {
  USAGE_CAVEAT,
  createUsageTally,
  estimatePct,
  measureWindow,
  attribute,
  compareRun,
  formatUsageLine,
  formatUsageDetail
};
