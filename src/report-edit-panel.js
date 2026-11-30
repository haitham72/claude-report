'use strict';

// One editor tab per saved report, with two modes. View shows the report as it is exported, plus an
// Edit button. Edit shows the same report page with the in-place edit layer on top: click text to
// change it, hover a section to comment, apply comments with the model, save a revision.
const fs = require('fs');
const path = require('path');
const { wrapForWebview } = require('./webview');
const { renderHtml } = require('./render');
const { defaultTitle, defaultPeriodLabel, toDraft, validateDraft, findMentions, applyDraft } = require('./report-editor');
const { projectKey } = require('./report-revision');
const { LIMITS: PROJECT_LIMITS } = require('./generate');
const { LIMITS: OVERVIEW_LIMITS } = require('./overview');

const DIR = path.join(__dirname, '..', 'template', 'editor');
const asset = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');

// The flag runs before the report script, which then emits its edit hooks and exposes ClaudeReport.render.
function buildEditorHtml(previewData) {
  return '<script>window.CLAUDE_REPORT_EDIT = true;</script>' + renderHtml(previewData) +
    '<style>' + asset('edit-layer.css') + '</style><script>' + asset('edit-layer.js') + '</script>';
}

// The Edit button lives only in this tab: the exported file is renderHtml alone.
const VIEW_CHROME = '<style>.cr-edit{position:fixed;right:18px;bottom:18px;z-index:20;appearance:none;border:1px solid var(--line);' +
  'background:var(--accent);color:var(--bg);font:600 13px/1 var(--font);padding:10px 16px;border-radius:999px;cursor:pointer;' +
  'box-shadow:0 4px 14px rgba(0,0,0,.18)}.cr-edit:hover{filter:brightness(1.08)}.cr-edit:focus-visible{outline:2px solid var(--accent);outline-offset:2px}' +
  '@media print{.cr-edit{display:none}}</style>' +
  '<button type="button" class="cr-edit" id="cr-edit" title="Edit text in place and comment on sections">✎ Edit report</button>' +
  '<script>(function(){var api=typeof acquireVsCodeApi==="function"?acquireVsCodeApi():null;var b=document.getElementById("cr-edit");' +
  'if(b&&api)b.addEventListener("click",function(){api.postMessage({cmd:"edit"});});})();</script>';

function buildViewHtml(data) {
  return renderHtml(data) + VIEW_CHROME;
}

// Leaf fields that differ between two drafts. Flags that only steer a save are not changes by themselves.
const IGNORED_KEYS = new Set(['remember', 'replaceMentions', 'keepNote', 'status', 'id', 'key', 'overviewReviewed']);
function countChanges(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    const x = Array.isArray(a) ? a : [];
    const y = Array.isArray(b) ? b : [];
    let n = 0;
    for (let i = 0; i < Math.max(x.length, y.length); i++) n += countChanges(x[i], y[i]);
    return n;
  }
  const objA = a && typeof a === 'object';
  const objB = b && typeof b === 'object';
  if (objA || objB) {
    if (!objA || !objB) return 1;
    let n = 0;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!IGNORED_KEYS.has(k)) n += countChanges(a[k], b[k]);
    }
    return n;
  }
  return (a ?? '') === (b ?? '') ? 0 : 1;
}

// A comment marked "keep as context" becomes part of its project's note, so it reaches this request
// and, once saved, later reports of that project.
function applyKeepComments(draft, comments) {
  if (!draft || !Array.isArray(comments) || !comments.length) return draft;
  const next = JSON.parse(JSON.stringify(draft));
  for (const c of comments) {
    const key = c?.anchor?.k;
    const text = String(c?.text ?? '').trim();
    if (!c?.keep || !key || !text) continue;
    const project = (next.projects || []).find((p) => p.key === key && !p.removed);
    if (!project) continue;
    const note = String(project.note || '').trim();
    if (!note.includes(text)) project.note = note ? note + ' ' + text : text;
  }
  return next;
}

function projectInfo(data, profiles) {
  const out = {};
  for (const p of data.projects || []) {
    const key = projectKey(p);
    const fail = (data.failures || []).find((f) => (f.id || f.project) === key);
    out[key] = {
      folder: (p.id && profiles?.[p.id]?.folder) || p.baseName || p.name,
      canRemember: Boolean(p.id),
      hasReport: Boolean(p.report),
      ...(fail ? { failure: fail.error || fail.message || String(fail) } : {}),
      mentions: findMentions(data, p.name)
    };
  }
  return out;
}

function baselineDraft(ctx) {
  return toDraft(ctx.record.data, { profiles: ctx.profiles, metadata: ctx.record.metadata });
}

function buildInitPayload(ctx) {
  const data = ctx.record.data;
  return {
    type: 'init',
    month: ctx.month,
    run: ctx.run,
    label: data.label || ctx.month,
    draft: baselineDraft(ctx),
    data,
    info: {
      defaultTitle: defaultTitle(data.projects),
      defaultPeriodLabel: defaultPeriodLabel(data),
      limits: { ...PROJECT_LIMITS, ...OVERVIEW_LIMITS },
      deep: Boolean(data.promptingReview || ctx.record.metadata?.deepPlan || ctx.record.metadata?.pendingOverview),
      overviewStale: Boolean(data.overviewStale),
      projects: projectInfo(data, ctx.profiles)
    }
  };
}

// What the report would look like if the draft were saved now, without saving it.
function buildPreview(ctx, draft) {
  const errors = validateDraft(draft);
  let data = ctx.record.data;
  try {
    data = applyDraft(ctx.record, draft, { profiles: ctx.profiles }).data;
  } catch (err) {
    errors.push({ path: '', message: err?.message || String(err) });
  }
  const mentions = {};
  const originals = new Map((ctx.record.data.projects || []).map((p) => [projectKey(p), p]));
  for (const dp of draft?.projects || []) {
    const orig = originals.get(dp.key);
    if (dp.removed || !orig) continue;
    if (String(dp.name || '').trim() !== orig.name) {
      mentions[dp.key] = { from: orig.name, count: findMentions(ctx.record.data, orig.name).length };
    }
  }
  return { data, changes: countChanges(baselineDraft(ctx), draft), errors, mentions };
}

function createReportEditors({ vscode, load, save, ask, describeAsk, onConnect, log } = {}) {
  const panels = new Map();
  const note = (text) => { if (typeof log === 'function') log(text); };

  function mount(month, run, loaded, mode) {
    let ctx = { month, run, ...loaded };
    const panel = vscode.window.createWebviewPanel(
      'claudeReportReport',
      'AI report ' + month,
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] }
    );
    const entry = {
      panel,
      mode: 'view',
      abortController: null,
      askHistory: new Map(),
      disposed: false,
      get key() { return `${ctx.month}/${ctx.run}`; },
      setMode
    };
    panels.set(entry.key, entry);

    function abortAsk() {
      if (entry.abortController) {
        entry.abortController.abort();
        entry.abortController = null;
      }
    }

    function setMode(next) {
      if (entry.disposed) return;
      const data = ctx.record.data;
      entry.mode = next === 'edit' ? 'edit' : 'view';
      if (entry.mode === 'edit') {
        panel.title = 'Edit · ' + (data.title || data.label || ctx.month);
        panel.webview.html = wrapForWebview(buildEditorHtml(data));
      } else {
        abortAsk();
        panel.title = data.title || 'AI report ' + ctx.month;
        panel.webview.html = wrapForWebview(buildViewHtml(data));
      }
    }

    function rekey(newRun) {
      const oldKey = entry.key;
      ctx = { ...ctx, run: newRun };
      if (oldKey !== entry.key) {
        panels.delete(oldKey);
        panels.set(entry.key, entry);
      }
    }

    async function sendAskInfo() {
      if (typeof describeAsk !== 'function') return;
      try {
        const info = await describeAsk(ctx);
        if (!entry.disposed && info && typeof info === 'object') panel.webview.postMessage({ type: 'askInfo', ...info });
      } catch (err) {
        note(`report-edit askInfo error: ${err?.message || err}`);
      }
    }

    async function onAsk(msg) {
      abortAsk();
      const controller = new AbortController();
      entry.abortController = controller;
      panel.webview.postMessage({ type: 'askStarted', requestId: msg.requestId });
      try {
        if (typeof ask !== 'function') throw new Error('Ask is not available.');
        const draft = applyKeepComments(msg.draft, msg.comments);
        const res = await ask(ctx, { ...msg, draft }, controller.signal);
        if (entry.disposed || controller.signal.aborted) return;
        if (res?.revision) entry.askHistory.set(msg.requestId, res.revision);
        const preview = buildPreview(ctx, res.draft);
        const notes = Array.isArray(res.notes) ? res.notes : (res.note ? [res.note] : []);
        panel.webview.postMessage({
          type: 'askResult',
          requestId: msg.requestId,
          draft: res.draft,
          data: preview.data,
          changes: preview.changes,
          changed: res.changed || [],
          note: notes.join(' '),
          notes,
          ...(Array.isArray(res.replies) ? { replies: res.replies } : {}),
          ...(res.usage ? { usage: res.usage } : {})
        });
      } catch (err) {
        if (entry.disposed) return;
        const cancelled = controller.signal.aborted || err?.name === 'AbortError';
        panel.webview.postMessage({
          type: 'askError',
          requestId: msg.requestId,
          message: cancelled ? 'Cancelled.' : (err?.message || 'Ask failed.'),
          cancelled
        });
      } finally {
        if (entry.abortController === controller) entry.abortController = null;
      }
    }

    async function onSave(msg) {
      panel.webview.postMessage({ type: 'saving' });
      const draft = applyKeepComments(msg.draft, msg.comments);
      const errors = validateDraft(draft);
      if (errors.length) {
        panel.webview.postMessage({ type: 'saveError', message: errors[0].message, errors });
        return;
      }
      let res;
      try {
        res = await save(ctx, draft, { revisions: [...entry.askHistory.values()] });
      } catch (err) {
        note(`report-edit save error: ${err?.message || err}`);
        if (!entry.disposed) panel.webview.postMessage({ type: 'saveError', message: err?.message || 'Could not save the revision.', errors: [] });
        return;
      }
      if (entry.disposed) return;
      if (res?.error) {
        panel.webview.postMessage({ type: 'saveError', message: res.error, errors: res.errors || [] });
        return;
      }
      const newRun = String(res?.run ?? ctx.run);
      rekey(newRun);
      try {
        const fresh = await load(ctx.month, newRun);
        if (fresh?.record) ctx = { month: ctx.month, run: newRun, ...fresh };
      } catch (err) {
        note(`report-edit reload error: ${err?.message || err}`);
      }
      if (entry.disposed) return;
      entry.askHistory.clear();
      panel.title = 'Edit · ' + (ctx.record.data.title || ctx.record.data.label || ctx.month);
      panel.webview.postMessage({ type: 'saved', run: newRun, notice: res?.notice || 'Revision saved.' });
      panel.webview.postMessage(buildInitPayload(ctx));
      void sendAskInfo();
    }

    panel.webview.onDidReceiveMessage(async (msg) => {
      if (entry.disposed || !msg || typeof msg !== 'object') return;
      switch (msg.cmd) {
        case 'edit': return setMode('edit');
        case 'done':
        case 'openReport': return setMode('view');
        case 'ready':
          if (entry.mode !== 'edit') return;
          panel.webview.postMessage(buildInitPayload(ctx));
          return sendAskInfo();
        case 'preview':
          if (entry.mode !== 'edit' || !msg.draft) return;
          return panel.webview.postMessage({ type: 'preview', ...buildPreview(ctx, msg.draft) });
        case 'connect':
          if (typeof onConnect === 'function') onConnect();
          return;
        case 'cancelAsk': return abortAsk();
        case 'ask': return onAsk(msg);
        case 'save': return onSave(msg);
        default:
      }
    });

    panel.onDidDispose(() => {
      entry.disposed = true;
      abortAsk();
      panels.delete(entry.key);
    });

    setMode(mode);
    return entry;
  }

  // Opens the run's tab, or reveals it when it is already open, in view or edit mode.
  function open(month, run = '', { edit = false } = {}) {
    const normalizedRun = String(run || '');
    const existing = panels.get(`${month}/${normalizedRun}`);
    if (existing) {
      existing.panel.reveal();
      if (edit && existing.mode !== 'edit') existing.setMode('edit');
      return existing.panel;
    }
    return mount(month, normalizedRun, load(month, normalizedRun), edit ? 'edit' : 'view').panel;
  }

  function dispose() {
    for (const entry of [...panels.values()]) entry.panel.dispose();
    panels.clear();
  }

  return { open, dispose };
}

module.exports = { buildEditorHtml, buildViewHtml, buildPreview, countChanges, applyKeepComments, createReportEditors };
