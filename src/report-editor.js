'use strict';

const { hours, withExampleHours } = require('./render');
const { projectKey } = require('./report-revision');
const { scrubDeep } = require('./scan');
const { onePage, evidenceStatus } = require('./one-page');

const DURATION = /^~?\s*\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?\s*(?:h|hrs?|hours?|days?|mins?|minutes?)?$/i;

function cleanText(value) {
  return scrubDeep(String(value ?? '').trim());
}

function cleanName(value) {
  return scrubDeep(String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim()).slice(0, 80);
}

function durationError(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return undefined;
  if (DURATION.test(trimmed) && Number.isFinite(hours(/[a-z]/i.test(trimmed) ? trimmed : `${trimmed} h`))) return undefined;
  return 'Enter hours or a duration such as 45 min or 2–3 h.';
}

function normaliseDuration(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return '';
  return /[a-z]/i.test(trimmed) ? trimmed : `${trimmed} h`;
}

function rawExample(example) {
  const { a, b, ...raw } = example;
  if (typeof raw.withoutAI !== 'string' || !raw.withoutAI) {
    const withoutAI = Number.isFinite(raw.withoutAI) ? raw.withoutAI : a;
    raw.withoutAI = Number.isFinite(withoutAI) ? `${withoutAI} h` : '';
  }
  if (typeof raw.withAI !== 'string' || !raw.withAI) {
    const withAI = Number.isFinite(raw.withAI) ? raw.withAI : b;
    raw.withAI = Number.isFinite(withAI) ? `${withAI} h` : '';
  }
  return raw;
}

function defaultTitle() { return 'Monthly AI achievement report'; }

function defaultPeriodLabel(data) {
  return [data?.label, data?.dateRange ? '' : data?.range].filter(Boolean).join(' · ');
}

function toDraft(data, { profiles = {}, metadata = {} } = {}) {
  const { didntWork, nextMonth, interaction } = onePage(data, evidenceStatus);
  return {
    title: data.title || '',
    periodLabel: data.periodLabel || '',
    overview: data.overview && ['summary', 'goal', 'achievement'].some((field) => data.overview[field]) ? {
      summary: data.overview.summary || '',
      goal: data.overview.goal || '',
      achievement: data.overview.achievement || ''
    } : null,
    monthly: { didntWork, nextMonth, interaction },
    overviewReviewed: false,
    projects: (data.projects || []).map((p) => {
      const key = projectKey(p);
      return {
        key,
        name: p.name || '',
        remember: true,
        replaceMentions: true,
        removed: false,
        note: (p.id && profiles?.[p.id]?.note) || metadata?.projectNotes?.[key] || '',
        keepNote: Boolean(p.id),
        report: p.report ? {
          summary: p.report.summary || '',
          usedFor: [...(p.report.usedFor || [])],
          didntWork: [...(p.report.didntWork || [])],
          nextMonth: [...(p.report.nextMonth || [])],
          examples: (p.report.examples || []).map((ex, i) => {
            const r = rawExample(ex);
            return {
              id: `e${i}`,
              task: r.task || '',
              detail: r.detail || '',
              basis: r.basis || '',
              withAI: r.withAI || '',
              withoutAI: r.withoutAI || '',
              status: r.status || ''
            };
          })
        } : null
      };
    })
  };
}

function validateDraft(draft) {
  const errors = [];
  const remaining = (draft?.projects || []).filter((p) => !p.removed);
  if (!remaining.length) {
    errors.push({ path: 'projects', message: 'Keep at least one project.' });
  }

  const seenNames = new Set();
  for (const p of remaining) {
    const trimmed = String(p.name || '').trim();
    if (trimmed) {
      const lower = trimmed.toLowerCase();
      if (seenNames.has(lower)) {
        errors.push({ path: `projects.${p.key}.name`, message: 'Another project already uses that name.' });
      } else {
        seenNames.add(lower);
      }
    }
    if (!p.report) continue;
    (p.report.examples || []).forEach((ex, i) => {
      if (!String(ex.task || '').trim()) {
        errors.push({ path: `projects.${p.key}.report.examples.${i}.task`, message: 'Enter an example task.' });
      }
      const withErr = durationError(ex.withAI);
      if (withErr) errors.push({ path: `projects.${p.key}.report.examples.${i}.withAI`, message: withErr });
      const withoutErr = durationError(ex.withoutAI);
      if (withoutErr) errors.push({ path: `projects.${p.key}.report.examples.${i}.withoutAI`, message: withoutErr });
    });
  }

  if (draft?.overview) {
    for (const field of ['summary', 'goal', 'achievement']) {
      if (!String(draft.overview[field] || '').trim()) {
        errors.push({ path: `overview.${field}`, message: 'Enter a value.' });
      }
    }
  }
  for (const field of ['didntWork', 'nextMonth']) {
    const items = draft?.monthly?.[field];
    if (!Array.isArray(items)) continue;
    items.forEach((item, index) => {
      if (index >= 3 || String(item || '').trim().split(/\s+/).length > 22) {
        errors.push({ path: `overview.${field}.${index}`, message: 'Use up to three items of 22 words each.' });
      }
    });
  }
  if (String(draft?.monthly?.interaction || '').trim().split(/\s+/).length > 25) {
    errors.push({ path: 'overview.interaction', message: 'Use 25 words or fewer.' });
  }

  return errors;
}

function mentionRegex(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_\\-/\\\\])${escaped}(?![\\p{L}\\p{N}_\\-/\\\\])`, 'gu');
}

function snippetOf(text, index, length) {
  const pad = 28;
  const from = Math.max(0, index - pad);
  const to = Math.min(text.length, index + length + pad);
  const slice = text.slice(from, to).replace(/\s+/g, ' ').trim();
  return `${from > 0 ? '…' : ''}${slice}${to < text.length ? '…' : ''}`;
}

function visitStringField(obj, key, path, visit) {
  if (obj && typeof obj[key] === 'string') {
    const next = visit(obj[key], path);
    if (next !== obj[key]) obj[key] = next;
  }
}

function visitStringArray(obj, key, path, visit) {
  if (!obj || !Array.isArray(obj[key])) return;
  let changed = false;
  const nextArr = obj[key].map((item, j) => {
    if (typeof item !== 'string') return item;
    const next = visit(item, `${path}.${j}`);
    if (next !== item) changed = true;
    return next;
  });
  if (changed) obj[key] = nextArr;
}

function visitPromptReviewItems(review, key, path, visit) {
  if (!review || !Array.isArray(review[key])) return;
  let changed = false;
  const nextArr = review[key].map((item, j) => {
    if (!item || typeof item.text !== 'string') return item;
    const next = visit(item.text, `${path}.${j}.text`);
    if (next === item.text) return item;
    changed = true;
    return { ...item, text: next };
  });
  if (changed) review[key] = nextArr;
}

// Single traversal for both findMentions and replaceMentionsInData; never touches quote or rewrite.
function walkMentionFields(data, visit, mutate = false) {
  if (!data || typeof data !== 'object') return data;
  const out = mutate ? { ...data } : data;

  visitStringField(out, 'title', 'title', visit);
  visitStringField(out, 'periodLabel', 'periodLabel', visit);

  if (out.overview && typeof out.overview === 'object') {
    const ov = mutate ? { ...out.overview } : out.overview;
    for (const f of ['summary', 'goal', 'achievement', 'promptingSummary', 'interaction']) {
      visitStringField(ov, f, `overview.${f}`, visit);
    }
    for (const field of ['didntWork', 'nextMonth']) {
      if (!Array.isArray(ov[field])) continue;
      if (mutate) ov[field] = ov[field].slice();
      ov[field].forEach((_, index) => visitStringField(ov[field], index, `overview.${field}.${index}`, visit));
    }
    if (ov.advice && typeof ov.advice === 'object') {
      const advice = mutate ? { ...ov.advice } : ov.advice;
      for (const k of ['strength', 'watch', 'habit']) {
        if (advice[k] && typeof advice[k] === 'object') {
          const card = mutate ? { ...advice[k] } : advice[k];
          visitStringField(card, 'text', `overview.advice.${k}.text`, visit);
          visitStringField(card, 'evidence', `overview.advice.${k}.evidence`, visit);
          if (mutate) advice[k] = card;
        }
      }
      if (mutate) ov.advice = advice;
    }
    if (mutate) out.overview = ov;
  }

  if (out.promptingReview && typeof out.promptingReview === 'object') {
    const pr = mutate ? { ...out.promptingReview } : out.promptingReview;
    visitStringField(pr, 'summary', 'promptingReview.summary', visit);
    if (mutate) out.promptingReview = pr;
  }

  if (Array.isArray(out.projects)) {
    const projects = out.projects.map((p, i) => {
      if (!p || typeof p !== 'object') return p;
      const key = projectKey(p) || String(i);
      const proj = mutate ? { ...p } : p;
      if (proj.report && typeof proj.report === 'object') {
        const rep = mutate ? { ...proj.report } : proj.report;
        visitStringField(rep, 'summary', `projects.${key}.report.summary`, visit);
        visitStringField(rep, 'promptNote', `projects.${key}.report.promptNote`, visit);
        visitStringArray(rep, 'usedFor', `projects.${key}.report.usedFor`, visit);
        visitStringArray(rep, 'didntWork', `projects.${key}.report.didntWork`, visit);
        visitStringArray(rep, 'nextMonth', `projects.${key}.report.nextMonth`, visit);
        if (Array.isArray(rep.examples)) {
          let exChanged = false;
          const nextExamples = rep.examples.map((ex, j) => {
            if (!ex || typeof ex !== 'object') return ex;
            const nextEx = mutate ? { ...ex } : ex;
            for (const f of ['task', 'detail', 'basis']) {
              visitStringField(nextEx, f, `projects.${key}.report.examples.${j}.${f}`, visit);
            }
            if (mutate && (nextEx.task !== ex.task || nextEx.detail !== ex.detail || nextEx.basis !== ex.basis)) exChanged = true;
            return nextEx;
          });
          if (mutate && exChanged) rep.examples = nextExamples;
        }
        if (mutate) proj.report = rep;
      }
      if (proj.promptReview && typeof proj.promptReview === 'object') {
        const rv = mutate ? { ...proj.promptReview } : proj.promptReview;
        visitStringField(rv, 'summary', `projects.${key}.promptReview.summary`, visit);
        visitStringArray(rv, 'strengths', `projects.${key}.promptReview.strengths`, visit);
        visitStringArray(rv, 'opportunities', `projects.${key}.promptReview.opportunities`, visit);
        visitPromptReviewItems(rv, 'strengthItems', `projects.${key}.promptReview.strengthItems`, visit);
        visitPromptReviewItems(rv, 'opportunityItems', `projects.${key}.promptReview.opportunityItems`, visit);
        visitPromptReviewItems(rv, 'items', `projects.${key}.promptReview.items`, visit);
        if (mutate) proj.promptReview = rv;
      }
      return proj;
    });
    if (mutate) out.projects = projects;
  }

  return out;
}

function findMentions(data, name) {
  if (typeof name !== 'string' || !name) return [];
  const re = mentionRegex(name);
  const mentions = [];
  walkMentionFields(data, (text, path) => {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      mentions.push({ path, snippet: snippetOf(text, m.index, m[0].length) });
    }
    return text;
  }, false);
  return mentions;
}

function replaceStringMentions(text, re, to) {
  let count = 0;
  const next = text.replace(re, () => {
    count += 1;
    return to;
  });
  return { text: next, count };
}

function replaceMentionsInData(data, from, to) {
  if (typeof from !== 'string' || !from || typeof to !== 'string' || from === to) return { data, count: 0 };
  const re = mentionRegex(from);
  let count = 0;
  const next = walkMentionFields(data, (text) => {
    const res = replaceStringMentions(text, re, to);
    count += res.count;
    return res.text;
  }, true);
  return { data: count ? next : data, count };
}

function replaceMentionsInOverrides(overrides, from, to) {
  if (!overrides || typeof from !== 'string' || !from || typeof to !== 'string' || from === to) return overrides;
  const re = mentionRegex(from);
  const replace = (text) => typeof text === 'string' ? replaceStringMentions(text, re, to).text : text;
  const next = {};
  for (const [key, ov] of Object.entries(overrides)) {
    if (!ov || typeof ov !== 'object') { next[key] = ov; continue; }
    const copy = { ...ov };
    if (typeof copy.summary === 'string') copy.summary = replace(copy.summary);
    for (const f of ['usedFor', 'didntWork', 'nextMonth']) {
      if (Array.isArray(copy[f])) copy[f] = copy[f].map(replace);
    }
    if (Array.isArray(copy.examples)) {
      copy.examples = copy.examples.map((ex) => {
        if (!ex || typeof ex !== 'object') return ex;
        const nextEx = { ...ex };
        for (const f of ['task', 'detail', 'basis']) {
          if (typeof nextEx[f] === 'string') nextEx[f] = replace(nextEx[f]);
        }
        return nextEx;
      });
    }
    next[key] = copy;
  }
  return next;
}

function replaceMentionsInOverviewOverrides(overviewOverrides, from, to) {
  if (!overviewOverrides || typeof overviewOverrides !== 'object' || typeof from !== 'string' || !from || typeof to !== 'string' || from === to) {
    return overviewOverrides;
  }
  const re = mentionRegex(from);
  const next = { ...overviewOverrides };
  for (const f of ['summary', 'goal', 'achievement', 'interaction']) {
    if (typeof next[f] === 'string') {
      next[f] = replaceStringMentions(next[f], re, to).text;
    }
  }
  for (const field of ['didntWork', 'nextMonth']) {
    if (Array.isArray(next[field])) next[field] = next[field].map((text) => replaceStringMentions(text, re, to).text);
  }
  return next;
}

function diffProjectReport(origReport, draftReport) {
  const projOverrides = {};
  const nextReport = { ...origReport };
  let reportChanged = false;

  const nextSummary = cleanText(draftReport.summary);
  if (nextSummary !== (origReport.summary || '')) {
    projOverrides.summary = nextSummary;
    nextReport.summary = nextSummary;
    reportChanged = true;
  }

  for (const field of ['usedFor', 'didntWork', 'nextMonth']) {
    const origArr = origReport[field] || [];
    const nextArr = (draftReport[field] || []).map(cleanText).filter(Boolean);
    if (JSON.stringify(nextArr) !== JSON.stringify(origArr)) {
      projOverrides[field] = nextArr;
      nextReport[field] = nextArr;
      reportChanged = true;
    }
  }

  const origExamples = origReport.examples || [];
  const origById = new Map(origExamples.map((ex, i) => [`e${i}`, ex]));
  const draftExamples = draftReport.examples || [];
  let examplesChanged = draftExamples.length !== origExamples.length;
  const rawExamples = draftExamples.map((dex, i) => {
    const origEx = dex.id ? origById.get(dex.id) : undefined;
    const origRaw = origEx ? rawExample(origEx) : null;
    if (!origRaw || dex.id !== `e${i}`) examplesChanged = true;

    const task = cleanText(dex.task);
    const detail = cleanText(dex.detail);
    const basis = cleanText(dex.basis);
    const nextWithRaw = cleanText(dex.withAI);
    const nextWithoutRaw = cleanText(dex.withoutAI);

    const origWithAI = origRaw ? (origRaw.withAI || '') : '';
    const origWithoutAI = origRaw ? (origRaw.withoutAI || '') : '';
    const withEdited = !origRaw || (nextWithRaw !== origWithAI && normaliseDuration(nextWithRaw) !== normaliseDuration(origWithAI));
    const withoutEdited = !origRaw || (nextWithoutRaw !== origWithoutAI && normaliseDuration(nextWithoutRaw) !== normaliseDuration(origWithoutAI));
    const withAI = withEdited ? normaliseDuration(nextWithRaw) : origWithAI;
    const withoutAI = withoutEdited ? normaliseDuration(nextWithoutRaw) : origWithoutAI;

    if (origRaw && (task !== (origRaw.task || '') || detail !== (origRaw.detail || '') || basis !== (origRaw.basis || '') || withEdited || withoutEdited)) {
      examplesChanged = true;
    }

    if (origRaw && !examplesChanged) return origRaw;

    const base = origRaw ? { ...origRaw } : {};
    base.task = task;
    if (detail) base.detail = detail;
    else delete base.detail;
    if (basis || (origRaw && 'basis' in origRaw)) base.basis = basis;
    base.withAI = withAI;
    base.withoutAI = withoutAI;
    if (!origRaw && dex.status) base.status = cleanText(dex.status);

    if (withEdited || withoutEdited) {
      if (withAI || withoutAI) base.timeSource = 'reported';
      else delete base.timeSource;
    }
    return base;
  });

  if (examplesChanged) {
    projOverrides.examples = rawExamples;
    nextReport.examples = rawExamples;
    reportChanged = true;
  }

  return {
    projOverrides,
    nextReport: examplesChanged ? withExampleHours(nextReport) : nextReport,
    reportChanged
  };
}

function applyOverviewOverrides(overview, overviewOverrides) {
  if (!overview || !overviewOverrides) return overview;
  return {
    ...overview,
    ...(overviewOverrides.summary ? { summary: overviewOverrides.summary } : {}),
    ...(overviewOverrides.goal ? { goal: overviewOverrides.goal } : {}),
    ...(overviewOverrides.achievement ? { achievement: overviewOverrides.achievement } : {}),
    ...Object.fromEntries(['didntWork', 'nextMonth', 'interaction']
      .filter((field) => Object.hasOwn(overviewOverrides, field)).map((field) => [field, overviewOverrides[field]]))
  };
}

function applyDraft(record, draft, { profiles = {} } = {}) {
  const originalData = record.data;
  const priorMeta = record.metadata || {};

  // Step 1 & 2: Diff draft against original before replacing mentions.
  let nextOverrides = {};
  for (const [k, v] of Object.entries(priorMeta.overrides || {})) {
    nextOverrides[k] = v && typeof v === 'object' ? { ...v } : v;
  }

  const draftByKey = new Map((draft.projects || []).map((dp) => [dp.key, dp]));
  const removedKeys = new Set();
  const renames = [];
  let contentChanged = false;
  let nextFailures = originalData.failures ? originalData.failures.map((f) => ({ ...f })) : undefined;
  let nextReviewFailures = originalData.reviewFailures ? originalData.reviewFailures.map((f) => ({ ...f })) : undefined;

  const nextProjects = [];
  for (const origProject of originalData.projects || []) {
    const key = projectKey(origProject);
    const dp = draftByKey.get(key);
    if (dp && dp.removed) {
      removedKeys.add(key);
      continue;
    }

    let nextProj = { ...origProject };
    if (dp && origProject.report && dp.report) {
      const { projOverrides, nextReport, reportChanged } = diffProjectReport(origProject.report, dp.report);
      if (reportChanged) {
        contentChanged = true;
        nextProj.report = nextReport;
        nextOverrides[key] = { ...(nextOverrides[key] || {}), ...projOverrides };
      }
    }

    // Step 3: Rename / revert to folder name.
    if (dp) {
      const cleaned = cleanName(dp.name);
      const reverted = !cleaned;
      const finalName = cleaned || (origProject.id && profiles?.[origProject.id]?.folder) || origProject.baseName || origProject.name;
      if (finalName !== origProject.name) {
        nextProj.name = finalName;
        nextProj.baseName = origProject.baseName || origProject.name;
        if (nextProj.report) nextProj.report = { ...nextProj.report, project: finalName };
        if (nextFailures) {
          nextFailures = nextFailures.map((f) => (f.id || f.project) === key ? { ...f, id: key, project: finalName } : f);
        }
        if (nextReviewFailures) {
          nextReviewFailures = nextReviewFailures.map((f) => (f.id || f.project) === key ? { ...f, id: key, project: finalName } : f);
        }
        renames.push({
          key,
          ...(origProject.id ? { id: origProject.id } : {}),
          from: origProject.name,
          to: finalName,
          remember: Boolean(dp.remember),
          reverted
        });
      }
    }

    nextProjects.push(nextProj);
  }

  // Step 4: Filter out removed projects from failures, reviewFailures, and overrides.
  const removed = removedKeys.size > 0;
  if (removed) {
    for (const key of removedKeys) delete nextOverrides[key];
    if (nextFailures) nextFailures = nextFailures.filter((f) => !removedKeys.has(f.id || f.project));
    if (nextReviewFailures) nextReviewFailures = nextReviewFailures.filter((f) => !removedKeys.has(f.id || f.project));
  }

  // Step 1 & 5: Overview diff and overviewStale.
  const origOv = originalData.overview;
  let nextOverview = origOv;
  let overviewEdited = false;
  let nextOverviewOverrides = priorMeta.overviewOverrides ? { ...priorMeta.overviewOverrides } : undefined;

  if (draft.overview) {
    const cards = {
      summary: cleanText(draft.overview.summary),
      goal: cleanText(draft.overview.goal),
      achievement: cleanText(draft.overview.achievement)
    };
    const ovDiff = {};
    for (const f of ['summary', 'goal', 'achievement']) {
      if (cards[f] !== (origOv?.[f] || '')) ovDiff[f] = cards[f];
    }
    overviewEdited = Object.keys(ovDiff).length > 0;
    if (overviewEdited) {
      nextOverview = { ...(origOv || {}), ...cards };
      nextOverviewOverrides = { ...(nextOverviewOverrides || {}), ...ovDiff };
    }
  }
  if (draft.monthly) {
    const prior = onePage(originalData, evidenceStatus);
    const changes = {};
    for (const field of ['didntWork', 'nextMonth']) {
      if (!Array.isArray(draft.monthly[field])) continue;
      const items = draft.monthly[field].slice(0, 3).map(cleanText).filter(Boolean);
      if (JSON.stringify(items) !== JSON.stringify(prior[field])) changes[field] = items;
    }
    if (typeof draft.monthly.interaction === 'string') {
      const line = cleanText(draft.monthly.interaction);
      if (line !== prior.interaction) changes.interaction = line;
    }
    if (Object.keys(changes).length) {
      nextOverview = { ...nextOverview, ...changes };
      nextOverviewOverrides = { ...nextOverviewOverrides, ...changes };
      overviewEdited = true;
    }
  }

  let nextData = {
    ...originalData,
    projects: nextProjects,
    overview: nextOverview,
    ...(nextFailures !== undefined ? { failures: nextFailures } : {}),
    ...(nextReviewFailures !== undefined ? { reviewFailures: nextReviewFailures } : {})
  };

  if (draft.overviewReviewed || overviewEdited) {
    nextData.overviewStale = false;
  } else if (contentChanged || removed) {
    nextData.overviewStale = true;
  }

  // Headline title & periodLabel.
  const rawTitle = cleanText(draft.title).slice(0, 120);
  if (rawTitle && rawTitle !== defaultTitle(nextData.projects)) nextData.title = rawTitle;
  else delete nextData.title;

  const rawPeriod = cleanText(draft.periodLabel).slice(0, 80);
  if (rawPeriod && rawPeriod !== defaultPeriodLabel(nextData)) nextData.periodLabel = rawPeriod;
  else delete nextData.periodLabel;

  const titleChanged = (nextData.title || '') !== (originalData.title || '');
  const periodLabelChanged = (nextData.periodLabel || '') !== (originalData.periodLabel || '');
  const overviewStaleChanged = Boolean(nextData.overviewStale) !== Boolean(originalData.overviewStale);

  // Step 6: Mention replacement in data and stored overrides.
  let replacedMentions = 0;
  for (const r of renames) {
    const dp = draftByKey.get(r.key);
    if (!dp?.replaceMentions || r.from === r.to) continue;
    const res = replaceMentionsInData(nextData, r.from, r.to);
    nextData = res.data;
    replacedMentions += res.count;
    nextOverrides = replaceMentionsInOverrides(nextOverrides, r.from, r.to);
    if (nextOverviewOverrides) {
      nextOverviewOverrides = replaceMentionsInOverviewOverrides(nextOverviewOverrides, r.from, r.to);
    }
  }

  const edit = {
    renamed: renames.map(({ key, from, to }) => ({ key, from, to })),
    replacedMentions
  };

  const changed = Boolean(
    titleChanged || periodLabelChanged || overviewEdited || overviewStaleChanged ||
    renames.length || removed || contentChanged
  );

  return {
    data: nextData,
    overrides: nextOverrides,
    overviewOverrides: nextOverviewOverrides,
    edit,
    renames,
    changed
  };
}

module.exports = {
  DURATION,
  rawExample,
  durationError,
  normaliseDuration,
  defaultTitle,
  defaultPeriodLabel,
  toDraft,
  validateDraft,
  findMentions,
  replaceMentionsInData,
  applyDraft,
  applyOverviewOverrides
};
