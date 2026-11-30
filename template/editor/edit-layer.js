(function () {
  'use strict';

  var vscode = typeof acquireVsCodeApi === 'function'
    ? acquireVsCodeApi()
    : { postMessage: function () {}, getState: function () { return null; }, setState: function () {} };

  var app = document.getElementById('app');
  if (!app) return;

  var commentSeq = 0;
  var askSeq = 0;
  var fadeTimer = null;

  var S = {
    month: '',
    run: '',
    label: '',
    baseline: null,
    draft: null,
    data: null,
    info: null,
    askInfo: null,
    comments: [],
    resolvedComments: [],
    undoStack: [],
    changes: 0,
    errors: [],
    mentions: {},
    changedPaths: [],
    askBanner: null,
    notice: '',
    errorBanner: '',
    asking: false,
    saving: false,
    activeEdit: null,
    hoverAnchor: null,
    popover: null,
    drawerOpen: false,
    removeConfirmKey: '',
    doneConfirm: false,
    _justSaved: false,
    _doneAfterSave: false
  };

  function clone(v) {
    return v == null ? v : JSON.parse(JSON.stringify(v));
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : (many || one + 's'));
  }

  function normaliseDuration(text) {
    var trimmed = String(text == null ? '' : text).trim();
    if (!trimmed) return '';
    return /[a-z]/i.test(trimmed) ? trimmed : trimmed + ' h';
  }

  function isSingleLine(field) {
    return field === 'title' || field === 'periodLabel' || field === 'project.name' ||
      field === 'example.task' || field === 'example.withAI' || field === 'example.withoutAI' ||
      field === 'usedFor' || field === 'didntWork' || field === 'nextMonth';
  }

  function limitFor(field) {
    var L = (S.info && S.info.limits) || {};
    if (field === 'title') return { unit: 'chars', max: 120 };
    if (field === 'periodLabel') return { unit: 'chars', max: 80 };
    if (field === 'overview.summary') return { unit: 'words', max: L.summary || 30 };
    if (field === 'overview.goal') return { unit: 'words', max: L.goal || 25 };
    if (field === 'overview.achievement') return { unit: 'words', max: L.achievement || 30 };
    if (field === 'overview.interaction') return { unit: 'words', max: 25 };
    if (field === 'overview.didntWork' || field === 'overview.nextMonth') return { unit: 'words', max: 22 };
    if (field === 'project.summary') return { unit: 'words', max: L.summaryWords || 35 };
    if (field === 'example.task') return { unit: 'words', max: L.taskWords || 24 };
    if (field === 'example.detail') return { unit: 'words', max: L.detailWords || 52 };
    if (field === 'example.basis') return { unit: 'words', max: L.basisWords || 28 };
    if (field === 'usedFor' || field === 'didntWork' || field === 'nextMonth') {
      return { unit: 'words', max: L.itemWords || 32 };
    }
    return null;
  }

  function placeholderFor(field) {
    if (field === 'example.detail') return 'Add detail…';
    if (field === 'example.basis') return 'Add evidence…';
    if (field === 'example.withAI' || field === 'example.withoutAI') return 'Add time…';
    if (field === 'overview.didntWork' || field === 'overview.nextMonth') return 'Add item…';
    return 'Click to edit';
  }

  function pathOf(el) {
    if (!el || !el.getAttribute) return '';
    var field = el.getAttribute('data-edit');
    if (!field) return '';
    var k = el.getAttribute('data-k');
    var i = el.getAttribute('data-i');
    if (field === 'title' || field === 'periodLabel') return field;
    if (field.indexOf('overview.') === 0) return i == null ? field : field + '.' + i;
    if (field === 'project.name') return 'projects.' + k + '.name';
    if (field === 'project.summary') return 'projects.' + k + '.report.summary';
    if (field === 'usedFor' || field === 'didntWork' || field === 'nextMonth') {
      return 'projects.' + k + '.report.' + field + '.' + i;
    }
    if (field === 'example.task' || field === 'example.detail' || field === 'example.basis' ||
        field === 'example.withAI' || field === 'example.withoutAI') {
      return 'projects.' + k + '.report.examples.' + i + '.' + field.slice(8);
    }
    return '';
  }

  function pathMatches(targetPath, reportedPath) {
    if (!targetPath || !reportedPath) return false;
    if (reportedPath === 'projects') return targetPath === 'projects';
    return targetPath === reportedPath || targetPath.indexOf(reportedPath + '.') === 0;
  }

  function all(sel, root) {
    var base = root || app;
    return base && base.querySelectorAll ? Array.prototype.slice.call(base.querySelectorAll(sel)) : [];
  }

  function findProject(k) {
    if (!S.draft || !Array.isArray(S.draft.projects)) return null;
    for (var i = 0; i < S.draft.projects.length; i++) {
      if (S.draft.projects[i].key === k) return S.draft.projects[i];
    }
    return null;
  }

  function findBaselineProject(k) {
    if (!S.baseline || !Array.isArray(S.baseline.projects)) return null;
    for (var i = 0; i < S.baseline.projects.length; i++) {
      if (S.baseline.projects[i].key === k) return S.baseline.projects[i];
    }
    return null;
  }

  function projName(k) {
    var dp = findProject(k);
    return (dp && dp.name) || k;
  }

  function nextExampleId(dp) {
    var max = -1;
    var exs = (dp && dp.report && dp.report.examples) || [];
    for (var j = 0; j < exs.length; j++) {
      var m = /^e(\d+)$/.exec(String(exs[j].id || ''));
      if (m && Number(m[1]) > max) max = Number(m[1]);
    }
    return 'e' + (max + 1);
  }

  function readField(field, k, i) {
    if (!S.draft) return '';
    if (field === 'title') return S.draft.title || (S.info && S.info.defaultTitle) || '';
    if (field === 'periodLabel') return S.draft.periodLabel || (S.info && S.info.defaultPeriodLabel) || '';
    if (field === 'overview.interaction') return S.draft.monthly?.interaction || '';
    if (field === 'overview.didntWork' || field === 'overview.nextMonth') {
      return S.draft.monthly?.[field.slice(9)]?.[Number(i)] || '';
    }
    if (field.indexOf('overview.') === 0) {
      return (S.draft.overview && S.draft.overview[field.slice(9)]) || '';
    }
    var dp = findProject(k);
    if (!dp) return '';
    if (field === 'project.name') return dp.name || '';
    if (!dp.report) return '';
    if (field === 'project.summary') return dp.report.summary || '';
    if (field === 'usedFor' || field === 'didntWork' || field === 'nextMonth') {
      var arr = dp.report[field];
      return Array.isArray(arr) ? (arr[Number(i)] || '') : '';
    }
    if (field.indexOf('example.') === 0) {
      var ex = Array.isArray(dp.report.examples) ? dp.report.examples[Number(i)] : null;
      return ex ? (ex[field.slice(8)] || '') : '';
    }
    return '';
  }

  function writeField(field, k, i, value) {
    if (!S.draft) return;
    if (field === 'title') {
      var defTitle = (S.info && S.info.defaultTitle) || '';
      S.draft.title = value === defTitle ? '' : value;
      return;
    }
    if (field === 'periodLabel') {
      var defPeriod = (S.info && S.info.defaultPeriodLabel) || '';
      S.draft.periodLabel = value === defPeriod ? '' : value;
      return;
    }
    if (field === 'overview.interaction' || field === 'overview.didntWork' || field === 'overview.nextMonth') {
      S.draft.monthly ||= { interaction: '', didntWork: [], nextMonth: [] };
      var key = field.slice(9);
      if (key === 'interaction') S.draft.monthly[key] = value;
      else S.draft.monthly[key][Number(i)] = value;
      return;
    }
    if (field.indexOf('overview.') === 0) {
      if (!S.draft.overview) S.draft.overview = { summary: '', goal: '', achievement: '' };
      S.draft.overview[field.slice(9)] = value;
      return;
    }
    var dp = findProject(k);
    if (!dp) return;
    if (field === 'project.name') {
      dp.name = value;
      return;
    }
    if (!dp.report) return;
    if (field === 'project.summary') {
      dp.report.summary = value;
      return;
    }
    if (field === 'usedFor' || field === 'didntWork' || field === 'nextMonth') {
      if (Array.isArray(dp.report[field])) dp.report[field][Number(i)] = value;
      return;
    }
    if (field.indexOf('example.') === 0) {
      var ex = Array.isArray(dp.report.examples) ? dp.report.examples[Number(i)] : null;
      if (ex) ex[field.slice(8)] = value;
    }
  }

  function persistState() {
    if (typeof vscode.setState === 'function') {
      vscode.setState({
        month: S.month,
        run: S.run,
        draft: S.draft,
        comments: S.comments,
        resolvedComments: S.resolvedComments
      });
    }
  }

  function pushUndo() {
    if (!S.draft) return;
    S.undoStack.push({
      draft: clone(S.draft),
      comments: clone(S.comments),
      resolvedComments: clone(S.resolvedComments)
    });
    if (S.undoStack.length > 20) S.undoStack.shift();
  }

  function hasDraftDiff() {
    if (!S.draft || !S.baseline) return false;
    return JSON.stringify(S.draft) !== JSON.stringify(S.baseline);
  }

  function isDirty() {
    return S.changes > 0 || S.comments.length > 0 || hasDraftDiff();
  }

  function postPreview() {
    vscode.postMessage({ cmd: 'preview', draft: S.draft });
  }

  // Mount editor chrome outside #app so ClaudeReport.render(data) can safely replace #app.innerHTML.
  var barHost = document.createElement('div');
  barHost.id = 'ce-bar-host';
  barHost.className = 'wrap ce-wrap';
  barHost.innerHTML = '<div class="ce-bar" id="ce-bar"></div>';
  if (app.parentNode && typeof app.parentNode.insertBefore === 'function') {
    app.parentNode.insertBefore(barHost, app);
  } else if (document.body && typeof document.body.appendChild === 'function') {
    document.body.appendChild(barHost);
  }

  var overlay = document.createElement('div');
  overlay.id = 'ce-overlay';
  overlay.innerHTML =
    '<div class="ce-hover-bar" id="ce-hover" hidden></div>' +
    '<div class="ce-popover" id="ce-popover" hidden></div>' +
    '<aside class="ce-drawer" id="ce-drawer" hidden aria-label="Comments"></aside>';
  var overlayParent = document.body || app.parentNode;
  if (overlayParent && typeof overlayParent.appendChild === 'function') {
    overlayParent.appendChild(overlay);
  }

  var barEl = document.getElementById('ce-bar');
  var hoverEl = document.getElementById('ce-hover');
  var popoverEl = document.getElementById('ce-popover');
  var drawerEl = document.getElementById('ce-drawer');

  function findProjectAnchor(k) {
    var anchors = all('[data-anchor="project"]');
    for (var i = 0; i < anchors.length; i++) {
      if (anchors[i].getAttribute('data-k') === k) return anchors[i];
    }
    return null;
  }

  function findAnchorElement(anchor) {
    if (!anchor) return null;
    var anchors = all('[data-anchor]');
    var wantI = anchor.i != null && anchor.i !== '' ? String(anchor.i) : '';
    var wantK = anchor.k || '';
    for (var j = 0; j < anchors.length; j++) {
      var el = anchors[j];
      if (el.getAttribute('data-anchor') !== anchor.kind) continue;
      if ((el.getAttribute('data-k') || '') !== wantK) continue;
      var gotI = el.getAttribute('data-i');
      if ((gotI != null && gotI !== '' ? String(gotI) : '') !== wantI) continue;
      return el;
    }
    return null;
  }

  function whereLabel(anchor) {
    if (!anchor) return 'Report';
    var kind = anchor.kind;
    if (kind === 'header') return 'Header';
    if (kind === 'overview') return 'Overview';
    if (kind === 'overview.summary') return 'Overview › Summary';
    if (kind === 'overview.goal') return 'Overview › Goal';
    if (kind === 'overview.achievement') return 'Overview › Achievement';
    if (kind === 'overview.didntWork') return 'Monthly summary › What didn’t work';
    if (kind === 'overview.nextMonth') return 'Monthly summary › Next month';
    if (kind === 'overview.interaction') return 'Monthly summary › How I work with AI';
    if (kind === 'advice') return 'Advice';
    if (kind === 'prompting') return 'Prompting';
    var pLabel = 'Project ' + projName(anchor.k);
    if (kind === 'project') return pLabel;
    if (kind === 'example') return pLabel + ' › Example ' + (Number(anchor.i) + 1);
    var listName = kind === 'usedFor' ? 'How AI was used' : kind === 'didntWork' ? 'Didn’t work' : 'Next';
    if (anchor.i != null && anchor.i !== '') return pLabel + ' › ' + listName + ' #' + (Number(anchor.i) + 1);
    return pLabel + ' › ' + listName;
  }

  function anchorCommentsScope() {
    if (!S.comments.length) return { scope: 'report', key: '' };
    var keys = {};
    var hasNonProject = false;
    for (var i = 0; i < S.comments.length; i++) {
      var k = S.comments[i].anchor && S.comments[i].anchor.k;
      if (k) keys[k] = true;
      else hasNonProject = true;
    }
    var keyList = Object.keys(keys);
    if (!hasNonProject && keyList.length === 1) return { scope: 'project', key: keyList[0] };
    return { scope: 'report', key: '' };
  }

  function askSubline() {
    var ai = S.askInfo;
    if (!ai) return '';
    if (ai.available === false) {
      return esc(ai.reason || 'Ask is unavailable.') +
        ' <button type="button" class="ce-link" data-ce="connect">Connect</button>';
    }
    var scopeInfo = anchorCommentsScope();
    var est = ai.estimates && ((scopeInfo.scope === 'project' && ai.estimates[scopeInfo.key]) || ai.estimates.report);
    var providerText = [ai.providerLabel, ai.planLabel ? '(' + ai.planLabel + ')' : ''].filter(Boolean).join(' ');
    var prefix = scopeInfo.scope === 'project'
      ? (est && est.hasEvidence ? 'Sends this card + up to 60 saved redacted prompts' : 'Sends this card')
      : 'Sends these report cards';
    var parts = [];
    if (providerText) parts.push(prefix + ' through your ' + providerText);
    if (est && est.summaryLine) parts.push(est.summaryLine);
    return esc(parts.join(' · '));
  }

  function unmatchedErrors() {
    if (!S.errors.length) return [];
    var edits = all('[data-edit]');
    var out = [];
    for (var i = 0; i < S.errors.length; i++) {
      var err = S.errors[i];
      var matched = false;
      for (var j = 0; j < edits.length; j++) {
        if (pathMatches(pathOf(edits[j]), err.path)) {
          matched = true;
          break;
        }
      }
      if (!matched) out.push(err.message);
    }
    return out;
  }

  function renderBar() {
    if (!barEl) return;
    if (!S.draft) {
      barEl.innerHTML = '<div class="ce-bar-row"><span class="ce-status">Loading editor…</span></div>';
      return;
    }
    var changesCount = S.changes || 0;
    var status = 'Editing · ' + plural(changesCount, 'change') + ' · ' + plural(S.comments.length, 'comment');
    var ai = S.askInfo;
    var modelLabel = (ai && ai.modelLabel) || 'Sonnet';
    var askDisabled = !S.comments.length || S.saving || (ai && ai.available === false);
    var applyText = S.comments.length
      ? 'Apply ' + plural(S.comments.length, 'comment') + ' with ' + modelLabel
      : 'Apply comments with ' + modelLabel;

    var askBtnHtml = S.asking
      ? '<button type="button" class="ce-btn" data-ce="cancelAsk">Cancel</button>'
      : '<button type="button" class="ce-btn ce-ask" id="ce-btn-apply" data-ce="applyComments"' + (askDisabled ? ' disabled' : '') + '>' + esc(applyText) + '</button>';

    var dirty = isDirty();
    var canDiscard = dirty || S.resolvedComments.length > 0;
    var sub = askSubline();

    var banners = '';
    if (S.askBanner) {
      var b = S.askBanner;
      var metaParts = [];
      if (b.usageLine) metaParts.push(b.usageLine);
      if (b.notes && b.notes.length) metaParts.push(b.notes.join(' '));
      banners += '<div class="ce-banner ce-ok" id="ce-ask-banner"><span><b>' + esc(b.modelLabel) + ' changed ' + plural(b.count, 'field') + '</b>' +
        (metaParts.length ? ' <span class="ce-banner-meta">· ' + esc(metaParts.join(' · ')) + '</span>' : '') +
        '</span><button type="button" class="ce-btn ce-sm" data-ce="undo">Undo</button></div>';
    }
    if (S.notice) {
      banners += '<div class="ce-banner ce-ok" id="ce-notice-banner"><span>' + esc(S.notice) + '</span></div>';
    }
    var topErrors = [];
    if (S.errorBanner) topErrors.push(S.errorBanner);
    var extra = unmatchedErrors();
    for (var i = 0; i < extra.length; i++) {
      if (topErrors.indexOf(extra[i]) === -1) topErrors.push(extra[i]);
    }
    if (topErrors.length) {
      banners += '<div class="ce-banner ce-warn" id="ce-error-banner" role="alert"><span>' + esc(topErrors.join(' ')) + '</span></div>';
    }
    if (S.doneConfirm) {
      banners += '<div class="ce-confirm" id="ce-done-confirm"><span>You have unsaved changes.</span>' +
        '<span class="ce-confirm-actions">' +
        '<button type="button" class="ce-btn ce-sm ce-pri" data-ce="confirmDoneSave">Save revision</button>' +
        '<button type="button" class="ce-btn ce-sm ce-danger" data-ce="confirmDoneDiscard">Discard</button>' +
        '<button type="button" class="ce-btn ce-sm" data-ce="cancelDone">Cancel</button>' +
        '</span></div>';
    }

    barEl.innerHTML =
      '<div class="ce-bar-row">' +
        '<span class="ce-status" id="ce-status">' + esc(status) + '</span>' +
        // Undo, Discard and Save lead; the model and the comment list sit after them.
        '<div class="ce-actions">' +
          '<button type="button" class="ce-btn" id="ce-btn-undo" data-ce="undo"' + (!S.undoStack.length || S.asking || S.saving ? ' disabled' : '') + '>Undo</button>' +
          '<button type="button" class="ce-btn" id="ce-btn-discard" data-ce="discard"' + (!canDiscard || S.asking || S.saving ? ' disabled' : '') + '>Discard</button>' +
          '<button type="button" class="ce-btn ce-pri" id="ce-btn-save" data-ce="save"' + (!dirty || S.saving || S.asking ? ' disabled' : '') + '>' + (S.saving ? 'Saving…' : 'Save') + '</button>' +
          '<button type="button" class="ce-btn" id="ce-btn-done" data-ce="done"' + (S.saving || S.asking ? ' disabled' : '') + '>Done</button>' +
          '<span class="ce-sep" aria-hidden="true"></span>' +
          askBtnHtml +
          (S.comments.length || S.resolvedComments.length
            ? '<button type="button" class="ce-btn" id="ce-btn-drawer" data-ce="toggleDrawer">Comments (' + S.comments.length + ')</button>'
            : '<span class="ce-hint">Hover a section to comment</span>') +
        '</div>' +
      '</div>' +
      (sub ? '<div class="ce-sub" id="ce-sub">' + sub + '</div>' : '') +
      banners;
    refreshFloating();
  }

  function renderDrawer() {
    if (!drawerEl) return;
    drawerEl.hidden = !S.drawerOpen;
    if (!S.drawerOpen) return;

    var openHtml = S.comments.length
      ? S.comments.map(function (c, idx) {
          return '<div class="ce-comment-item" data-cid="' + esc(c.id) + '">' +
            '<div class="ce-comment-meta"><span class="ce-pin-badge">' + (idx + 1) + '</span><span>' + esc(c.where) + '</span></div>' +
            '<p class="ce-comment-body">' + esc(c.text) + '</p>' +
            (c.keep ? '<span class="ce-muted">Kept as context for future reports</span>' : '') +
            '<div class="ce-comment-actions">' +
              '<button type="button" class="ce-btn ce-sm" data-ce="jumpComment" data-cid="' + esc(c.id) + '">Jump</button>' +
              '<button type="button" class="ce-btn ce-sm" data-ce="editComment" data-cid="' + esc(c.id) + '">Edit</button>' +
              '<button type="button" class="ce-btn ce-sm ce-danger" data-ce="deleteComment" data-cid="' + esc(c.id) + '">Delete</button>' +
            '</div>' +
          '</div>';
        }).join('')
      : '<p class="ce-muted">No open comments. Hover any section to leave a comment.</p>';

    var resolvedHtml = S.resolvedComments.length
      ? '<details class="ce-resolved" open><summary>Resolved (' + S.resolvedComments.length + ')</summary>' +
          S.resolvedComments.map(function (c) {
            return '<div class="ce-comment-item">' +
              '<div class="ce-comment-meta"><span>' + esc(c.where) + '</span></div>' +
              '<p class="ce-comment-body">' + esc(c.text) + '</p>' +
              (c.reply ? '<p class="ce-muted">' + esc(c.reply) + '</p>' : '') +
            '</div>';
          }).join('') +
        '</details>'
      : '';

    drawerEl.innerHTML =
      '<div class="ce-drawer-head"><h3>Comments (' + S.comments.length + ')</h3>' +
        '<button type="button" class="ce-btn ce-sm" data-ce="closeDrawer">Close</button></div>' +
      '<div class="ce-comment-list">' + openHtml + '</div>' +
      resolvedHtml;
  }

  function positionFloating(panel, targetEl, alignRight) {
    if (!panel || !targetEl || typeof targetEl.getBoundingClientRect !== 'function') return;
    var r = targetEl.getBoundingClientRect();
    if (!r) return;
    var bottom = barHost.getBoundingClientRect?.()?.bottom;
    var floor = Number.isFinite(bottom) ? Math.ceil(bottom) + 8 : 56;
    if (alignRight) {
      panel.style.top = Math.max(floor, Math.round(r.top + 4)) + 'px';
      panel.style.right = Math.max(12, Math.round((window.innerWidth || 900) - r.right + 8)) + 'px';
      panel.style.left = 'auto';
    } else {
      panel.style.top = Math.max(floor, Math.round(r.bottom + 6)) + 'px';
      panel.style.left = Math.max(12, Math.min(Math.round(r.left), Math.max(12, (window.innerWidth || 900) - 380))) + 'px';
    }
  }

  function refreshFloating() {
    if (hoverEl && !hoverEl.hidden) positionFloating(hoverEl, findAnchorElement(S.hoverAnchor), true);
    if (popoverEl && !popoverEl.hidden) positionFloating(popoverEl, findAnchorElement(S.popover?.anchor), false);
  }
  window.addEventListener('scroll', refreshFloating);
  window.addEventListener('resize', refreshFloating);

  function renderHoverBar(anchorEl) {
    if (!hoverEl) return;
    if (!S.hoverAnchor || !S.draft) {
      hoverEl.hidden = true;
      return;
    }
    var a = S.hoverAnchor;
    var btns = '<button type="button" data-ce="comment">💬 Comment</button>';
    var isItem = a.kind === 'example' || ((a.kind === 'usedFor' || a.kind === 'didntWork' || a.kind === 'nextMonth') && a.i != null && a.i !== '');
    if (isItem) {
      btns += '<button type="button" data-ce="addBelow" title="Add below">＋</button>';
      btns += '<button type="button" class="ce-danger" data-ce="removeItem" title="Remove">✕</button>';
    }
    if (a.kind === 'project') {
      btns = '<button type="button" data-ce="renameProj">✎ Rename</button>' + btns;
      btns += '<button type="button" class="ce-danger" data-ce="removeProj">✕ Remove project</button>';
    }
    if (a.kind === 'overview') {
      if (!S.draft.overview) {
        btns += '<button type="button" data-ce="addOverview">Add cards</button>';
      } else if (S.info && S.info.overviewStale && !S.draft.overviewReviewed) {
        btns += '<button type="button" data-ce="markUpToDate">Mark up to date</button>';
      }
    }
    hoverEl.innerHTML = btns;
    hoverEl.hidden = false;
    if (anchorEl) positionFloating(hoverEl, anchorEl, true);
  }

  function renderPopover() {
    if (!popoverEl) return;
    if (!S.popover) {
      popoverEl.hidden = true;
      popoverEl.innerHTML = '';
      return;
    }
    var p = S.popover;
    var k = p.anchor && p.anchor.k;
    var projInfo = k && S.info && S.info.projects && S.info.projects[k];
    var canRemember = Boolean(projInfo && projInfo.canRemember);
    var keepHtml = k
      ? '<label class="ce-check"><input type="checkbox" id="ce-comment-keep"' + (p.keep ? ' checked' : '') + (!canRemember ? ' disabled' : '') + '><span>Keep as context for this project\'s future reports</span></label>' +
        (!canRemember ? '<span class="ce-muted">Folder identity unavailable for this legacy project.</span>' : '')
      : '';

    popoverEl.innerHTML =
      '<div class="ce-popover-head">' + esc(p.where) + '</div>' +
      '<textarea id="ce-comment-text" rows="3" placeholder="What should the model change or keep in mind?">' + esc(p.text || '') + '</textarea>' +
      keepHtml +
      '<div class="ce-popover-foot">' +
        '<button type="button" class="ce-btn ce-sm" data-ce="cancelComment">Cancel</button>' +
        '<button type="button" class="ce-btn ce-sm ce-pri" data-ce="saveComment">Save</button>' +
      '</div>';
    popoverEl.hidden = false;
    var anchorEl = findAnchorElement(p.anchor);
    if (anchorEl) positionFloating(popoverEl, anchorEl, false);
    var ta = document.getElementById('ce-comment-text');
    if (ta && typeof ta.focus === 'function') ta.focus();
  }

  function commitPopover() {
    if (!S.popover) return false;
    var ta = document.getElementById('ce-comment-text');
    var keepBox = document.getElementById('ce-comment-keep');
    var text = (ta ? ta.value : S.popover.text || '').trim();
    var keep = keepBox ? Boolean(keepBox.checked && !keepBox.disabled) : Boolean(S.popover.keep);
    var pop = S.popover;
    S.popover = null;
    if (!text) {
      renderPopover();
      return false;
    }
    pushUndo();
    if (pop.editId) {
      for (var j = 0; j < S.comments.length; j++) {
        if (S.comments[j].id === pop.editId) {
          S.comments[j].text = text;
          S.comments[j].keep = keep;
          break;
        }
      }
    } else {
      S.comments.push({
        id: 'c' + (++commentSeq),
        anchor: pop.anchor,
        where: pop.where,
        text: text,
        keep: keep
      });
    }
    persistState();
    renderPopover();
    renderBar();
    renderDrawer();
    syncDecorations();
    return true;
  }

  function removeInjected(cls) {
    var nodes = all(cls);
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].parentNode && typeof nodes[i].parentNode.removeChild === 'function') {
        nodes[i].parentNode.removeChild(nodes[i]);
      } else if (typeof nodes[i].remove === 'function') {
        nodes[i].remove();
      }
    }
  }

  function syncDecorations() {
    if (!S.draft) return;
    removeInjected('.ce-pin');
    removeInjected('.ce-rename-bubble');
    removeInjected('[data-ce-proj-confirm]');
    removeInjected('.ce-err');

    var edits = all('[data-edit]');
    for (var i = 0; i < edits.length; i++) {
      var el = edits[i];
      var field = el.getAttribute('data-edit');
      var p = pathOf(el);
      if (el.setAttribute) el.setAttribute('data-placeholder', placeholderFor(field));
      if (el.classList) {
        var isChanged = S.changedPaths.some(function (cp) { return pathMatches(p, cp); });
        el.classList[isChanged ? 'add' : 'remove']('ce-changed');
        if (!isChanged) el.classList.remove('ce-faded');
      }
      var fieldErrs = [];
      for (var eIdx = 0; eIdx < S.errors.length; eIdx++) {
        if (pathMatches(p, S.errors[eIdx].path)) fieldErrs.push(S.errors[eIdx].message);
      }
      if (el.classList) el.classList[fieldErrs.length ? 'add' : 'remove']('ce-field-err');
      if (fieldErrs.length && el.parentNode && typeof el.parentNode.insertBefore === 'function') {
        var errSpan = document.createElement('span');
        errSpan.className = 'ce-err';
        errSpan.setAttribute('role', 'alert');
        errSpan.textContent = fieldErrs.join(' ');
        el.parentNode.insertBefore(errSpan, el.nextSibling || null);
      }
    }

    // Rename bubbles
    var projects = S.draft.projects || [];
    for (var pIdx = 0; pIdx < projects.length; pIdx++) {
      var dp = projects[pIdx];
      if (dp.removed) continue;
      var bp = findBaselineProject(dp.key);
      var mentionInfo = S.mentions && S.mentions[dp.key];
      var projInfo = (S.info && S.info.projects && S.info.projects[dp.key]) || {};
      var renamed = Boolean((bp && dp.name !== bp.name) || mentionInfo);
      if (!renamed) continue;
      var projEl = findProjectAnchor(dp.key);
      if (!projEl) continue;

      var fromName = (mentionInfo && mentionInfo.from) || (bp && bp.name) || projInfo.folder || dp.name;
      var count = mentionInfo ? mentionInfo.count : (Array.isArray(projInfo.mentions) ? projInfo.mentions.length : 0);
      var bubble = document.createElement('div');
      bubble.className = 'ce-rename-bubble';
      bubble.setAttribute('data-k', dp.key);
      bubble.innerHTML =
        '<label class="ce-check"><input type="checkbox" data-ce="toggleReplaceMentions" data-k="' + esc(dp.key) + '"' + (dp.replaceMentions ? ' checked' : '') + '>' +
          '<span>Replace ' + plural(count, 'mention') + ' of “' + esc(fromName) + '”</span></label>' +
        '<label class="ce-check"><input type="checkbox" data-ce="toggleRemember" data-k="' + esc(dp.key) + '"' + (dp.remember ? ' checked' : '') + (!projInfo.canRemember ? ' disabled' : '') + '>' +
          '<span>Use this name for future reports</span></label>' +
        (!projInfo.canRemember ? '<span class="ce-muted">Folder identity unavailable for this legacy project.</span>' : '');

      var body = projEl.querySelector ? projEl.querySelector('.pbody') : null;
      if (body && typeof body.insertBefore === 'function') {
        body.insertBefore(bubble, body.firstChild || null);
      } else if (typeof projEl.appendChild === 'function') {
        projEl.appendChild(bubble);
      }
    }

    // Remove project inline confirm
    if (S.removeConfirmKey) {
      var targetProj = findProjectAnchor(S.removeConfirmKey);
      var targetDp = findProject(S.removeConfirmKey);
      if (targetProj && targetDp) {
        var box = document.createElement('div');
        box.className = 'ce-confirm';
        box.setAttribute('data-ce-proj-confirm', S.removeConfirmKey);
        box.innerHTML =
          '<span>Remove project “' + esc(targetDp.name) + '” from this revision?</span>' +
          '<span class="ce-confirm-actions">' +
            '<button type="button" class="ce-btn ce-sm ce-danger" data-ce="confirmRemoveProj" data-k="' + esc(S.removeConfirmKey) + '">Confirm remove</button>' +
            '<button type="button" class="ce-btn ce-sm" data-ce="cancelRemoveProj">Cancel</button>' +
          '</span>';
        var pbody = targetProj.querySelector ? targetProj.querySelector('.pbody') : null;
        if (pbody && typeof pbody.insertBefore === 'function') {
          pbody.insertBefore(box, pbody.firstChild || null);
        } else if (typeof targetProj.appendChild === 'function') {
          targetProj.appendChild(box);
        }
      }
    }

    // Comment pins
    for (var cIdx = 0; cIdx < S.comments.length; cIdx++) {
      var c = S.comments[cIdx];
      var aEl = findAnchorElement(c.anchor);
      if (!aEl || typeof aEl.appendChild !== 'function') continue;
      var pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'ce-pin';
      pin.setAttribute('data-ce', 'focusComment');
      pin.setAttribute('data-cid', c.id);
      pin.setAttribute('title', c.where + ': ' + c.text);
      pin.textContent = String(cIdx + 1);
      aEl.appendChild(pin);
    }
  }

  function showWordCount(el, field, text) {
    var old = document.getElementById('ce-wordcount');
    if (old && old.parentNode && typeof old.parentNode.removeChild === 'function') {
      old.parentNode.removeChild(old);
    }
    var lim = limitFor(field);
    if (!lim || !el.parentNode || typeof el.parentNode.insertBefore !== 'function') return;
    var badge = document.createElement('span');
    badge.id = 'ce-wordcount';
    badge.className = 'ce-wordcount';
    el.parentNode.insertBefore(badge, el.nextSibling || null);
    updateWordCountText(badge, lim, text);
  }

  function updateWordCountText(badge, lim, text) {
    if (!badge || !lim) return;
    var count = lim.unit === 'chars'
      ? String(text || '').length
      : (String(text || '').trim() ? String(text || '').trim().split(/\s+/).length : 0);
    badge.textContent = count + ' / ' + lim.max + ' ' + lim.unit;
    if (badge.classList) badge.classList[count > lim.max ? 'add' : 'remove']('ce-over');
  }

  function updateWordCount() {
    if (!S.activeEdit) return;
    var badge = document.getElementById('ce-wordcount');
    var lim = limitFor(S.activeEdit.field);
    if (badge && lim) updateWordCountText(badge, lim, S.activeEdit.el.textContent || '');
  }

  function removeWordCount() {
    var badge = document.getElementById('ce-wordcount');
    if (badge && badge.parentNode && typeof badge.parentNode.removeChild === 'function') {
      badge.parentNode.removeChild(badge);
    } else if (badge && typeof badge.remove === 'function') {
      badge.remove();
    }
  }

  function startEdit(el) {
    if (!S.draft) return;
    var field = el.getAttribute('data-edit');
    var k = el.getAttribute('data-k') || '';
    var i = el.getAttribute('data-i');
    var displayedText = el.textContent != null ? String(el.textContent) : readField(field, k, i);
    var timeField = field === 'example.withAI' || field === 'example.withoutAI';
    var originalText = timeField ? readField(field, k, i) || displayedText : displayedText;
    if (timeField) el.textContent = originalText;

    try {
      el.setAttribute('contenteditable', 'plaintext-only');
    } catch (err) {
      el.setAttribute('contenteditable', 'true');
    }
    if (el.contentEditable !== undefined && el.contentEditable !== 'plaintext-only' && el.contentEditable !== 'true') {
      try { el.setAttribute('contenteditable', 'true'); } catch (err2) {}
    }

    S.activeEdit = { el: el, field: field, k: k, i: i, originalText: originalText, displayedText: displayedText, committing: false };
    showWordCount(el, field, originalText);
    if (typeof el.focus === 'function') el.focus();
  }

  function commitEdit() {
    var active = S.activeEdit;
    if (!active || active.committing) return;
    active.committing = true;

    var raw = active.el.textContent != null ? String(active.el.textContent) : '';
    if (isSingleLine(active.field)) raw = raw.replace(/[\r\n]+/g, ' ');
    var next = raw.trim();
    var prev = active.originalText.trim();
    if (active.field === 'example.withAI' || active.field === 'example.withoutAI') {
      next = normaliseDuration(next);
      prev = normaliseDuration(prev);
    }

    if (active.el.removeAttribute) active.el.removeAttribute('contenteditable');
    removeWordCount();
    S.activeEdit = null;

    if (next === prev) {
      active.el.textContent = active.displayedText;
      return;
    }

    pushUndo();
    writeField(active.field, active.k, active.i, next);
    active.el.textContent = next;
    S.errorBanner = '';
    S.notice = '';
    persistState();
    renderBar();
    postPreview();
  }

  function cancelEdit() {
    var active = S.activeEdit;
    if (!active) return;
    S.activeEdit = null;
    active.el.textContent = active.displayedText;
    if (active.el.removeAttribute) active.el.removeAttribute('contenteditable');
    removeWordCount();
    if (typeof active.el.blur === 'function') active.el.blur();
  }

  function handleAction(act, btn) {
    if (act === 'comment') {
      if (!S.hoverAnchor) return;
      var a = clone(S.hoverAnchor);
      var projInfo = a.k && S.info && S.info.projects && S.info.projects[a.k];
      S.popover = {
        editId: null,
        anchor: a,
        where: whereLabel(a),
        text: '',
        keep: Boolean(a.k && projInfo && projInfo.canRemember)
      };
      renderPopover();
      return;
    }

    if (act === 'saveComment') {
      commitPopover();
      return;
    }

    if (act === 'cancelComment') {
      S.popover = null;
      renderPopover();
      return;
    }

    if (act === 'toggleDrawer') {
      S.drawerOpen = !S.drawerOpen;
      renderDrawer();
      return;
    }

    if (act === 'closeDrawer') {
      S.drawerOpen = false;
      renderDrawer();
      return;
    }

    if (act === 'focusComment' || act === 'jumpComment') {
      var cid = btn.getAttribute('data-cid');
      S.drawerOpen = true;
      renderDrawer();
      for (var cIdx = 0; cIdx < S.comments.length; cIdx++) {
        if (S.comments[cIdx].id === cid) {
          var targetAnchor = findAnchorElement(S.comments[cIdx].anchor);
          if (targetAnchor && typeof targetAnchor.scrollIntoView === 'function') {
            targetAnchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
          break;
        }
      }
      return;
    }

    if (act === 'editComment') {
      var editCid = btn.getAttribute('data-cid');
      for (var eIdx = 0; eIdx < S.comments.length; eIdx++) {
        if (S.comments[eIdx].id === editCid) {
          var existing = S.comments[eIdx];
          S.popover = {
            editId: existing.id,
            anchor: clone(existing.anchor),
            where: existing.where,
            text: existing.text,
            keep: existing.keep
          };
          renderPopover();
          break;
        }
      }
      return;
    }

    if (act === 'deleteComment') {
      var delCid = btn.getAttribute('data-cid');
      pushUndo();
      S.comments = S.comments.filter(function (c) { return c.id !== delCid; });
      persistState();
      renderBar();
      renderDrawer();
      syncDecorations();
      return;
    }

    if (act === 'applyComments') {
      if (S.popover) commitPopover();
      if (!S.comments.length || S.asking || (S.askInfo && S.askInfo.available === false)) return;
      var reqId = 'ask-' + (++askSeq);
      S.asking = reqId;
      S.errorBanner = '';
      renderBar();
      vscode.postMessage({
        cmd: 'ask',
        requestId: reqId,
        comments: clone(S.comments),
        draft: clone(S.draft)
      });
      return;
    }

    if (act === 'cancelAsk') {
      vscode.postMessage({ cmd: 'cancelAsk' });
      return;
    }

    if (act === 'connect') {
      vscode.postMessage({ cmd: 'connect' });
      return;
    }

    if (act === 'openReport') {
      vscode.postMessage({ cmd: 'openReport' });
      return;
    }

    if (act === 'addBelow') {
      if (!S.hoverAnchor) return;
      var ha = S.hoverAnchor;
      var dpAdd = findProject(ha.k);
      if (!dpAdd || !dpAdd.report) return;
      pushUndo();
      var at = Number(ha.i) + 1;
      if (ha.kind === 'example') {
        dpAdd.report.examples.splice(at, 0, {
          id: nextExampleId(dpAdd),
          task: '',
          detail: '',
          basis: '',
          withAI: '',
          withoutAI: '',
          status: 'recorded'
        });
      } else if (Array.isArray(dpAdd.report[ha.kind])) {
        dpAdd.report[ha.kind].splice(at, 0, '');
      }
      S.notice = '';
      persistState();
      postPreview();
      return;
    }

    if (act === 'removeItem') {
      if (!S.hoverAnchor) return;
      var hr = S.hoverAnchor;
      var dpRem = findProject(hr.k);
      if (!dpRem || !dpRem.report) return;
      pushUndo();
      var idx = Number(hr.i);
      if (hr.kind === 'example') {
        dpRem.report.examples.splice(idx, 1);
      } else if (Array.isArray(dpRem.report[hr.kind])) {
        dpRem.report[hr.kind].splice(idx, 1);
      }
      S.hoverAnchor = null;
      renderHoverBar(null);
      S.notice = '';
      persistState();
      postPreview();
      return;
    }

    if (act === 'renameProj') {
      if (!S.hoverAnchor || !S.hoverAnchor.k) return;
      var nameEls = all('[data-edit="project.name"]');
      for (var ni = 0; ni < nameEls.length; ni++) {
        if (nameEls[ni].getAttribute('data-k') === S.hoverAnchor.k) {
          startEdit(nameEls[ni]);
          break;
        }
      }
      return;
    }

    if (act === 'removeProj') {
      if (!S.hoverAnchor || !S.hoverAnchor.k) return;
      S.removeConfirmKey = S.hoverAnchor.k;
      syncDecorations();
      return;
    }

    if (act === 'confirmRemoveProj') {
      var rk = btn.getAttribute('data-k');
      var rdp = findProject(rk);
      if (!rdp) return;
      pushUndo();
      rdp.removed = true;
      S.removeConfirmKey = '';
      S.hoverAnchor = null;
      renderHoverBar(null);
      S.notice = '';
      persistState();
      postPreview();
      return;
    }

    if (act === 'cancelRemoveProj') {
      S.removeConfirmKey = '';
      syncDecorations();
      return;
    }

    if (act === 'addOverview') {
      if (!S.draft || S.draft.overview) return;
      pushUndo();
      S.draft.overview = { summary: '', goal: '', achievement: '' };
      S.hoverAnchor = null;
      renderHoverBar(null);
      persistState();
      postPreview();
      return;
    }

    if (act === 'markUpToDate') {
      if (!S.draft) return;
      pushUndo();
      S.draft.overviewReviewed = true;
      S.hoverAnchor = null;
      renderHoverBar(null);
      persistState();
      postPreview();
      return;
    }

    if (act === 'undo') {
      if (!S.undoStack.length) return;
      if (S.activeEdit) cancelEdit();
      var snap = S.undoStack.pop();
      S.draft = snap.draft;
      S.comments = snap.comments;
      S.resolvedComments = snap.resolvedComments || [];
      S.askBanner = null;
      S.changedPaths = [];
      S.errorBanner = '';
      S.notice = '';
      persistState();
      renderBar();
      renderDrawer();
      postPreview();
      return;
    }

    if (act === 'discard') {
      if (S.activeEdit) cancelEdit();
      pushUndo();
      S.draft = clone(S.baseline);
      S.comments = [];
      S.resolvedComments = [];
      S.askBanner = null;
      S.changedPaths = [];
      S.errorBanner = '';
      S.notice = '';
      S.doneConfirm = false;
      persistState();
      renderBar();
      renderDrawer();
      postPreview();
      return;
    }

    if (act === 'save') {
      if (S.activeEdit) commitEdit();
      if (S.popover) commitPopover();
      if (!isDirty() || S.saving) return;
      S.saving = true;
      S.errorBanner = '';
      renderBar();
      vscode.postMessage({ cmd: 'save', draft: clone(S.draft), comments: clone(S.comments) });
      return;
    }

    if (act === 'done') {
      if (S.activeEdit) commitEdit();
      if (S.popover) commitPopover();
      if (isDirty()) {
        S.doneConfirm = true;
        renderBar();
      } else {
        vscode.postMessage({ cmd: 'done', dirty: false });
      }
      return;
    }

    if (act === 'confirmDoneSave') {
      S.doneConfirm = false;
      S._doneAfterSave = true;
      S.saving = true;
      S.errorBanner = '';
      renderBar();
      vscode.postMessage({ cmd: 'save', draft: clone(S.draft), comments: clone(S.comments) });
      return;
    }

    if (act === 'confirmDoneDiscard') {
      S.doneConfirm = false;
      S.draft = clone(S.baseline);
      S.comments = [];
      S.resolvedComments = [];
      persistState();
      vscode.postMessage({ cmd: 'done', dirty: false });
      return;
    }

    if (act === 'cancelDone') {
      S.doneConfirm = false;
      renderBar();
    }
  }

  function onOverlayClick(e) {
    var t = e.target;
    var btn = t && t.closest ? t.closest('[data-ce]') : null;
    if (!btn) return;
    handleAction(btn.getAttribute('data-ce'), btn);
  }

  barHost.addEventListener('click', onOverlayClick);
  overlay.addEventListener('click', onOverlayClick);

  app.addEventListener('click', function (e) {
    var t = e.target;
    var ceBtn = t && t.closest ? t.closest('[data-ce]') : null;
    if (ceBtn) {
      if (e.preventDefault) e.preventDefault();
      handleAction(ceBtn.getAttribute('data-ce'), ceBtn);
      return;
    }
    var addBtn = t && t.closest ? t.closest('[data-add]') : null;
    if (addBtn) {
      var kind = addBtn.getAttribute('data-add');
      var k = addBtn.getAttribute('data-k');
      var dp = findProject(k);
      if (dp && dp.report) {
        pushUndo();
        if (kind === 'example') {
          dp.report.examples.push({
            id: nextExampleId(dp),
            task: '',
            detail: '',
            basis: '',
            withAI: '',
            withoutAI: '',
            status: 'recorded'
          });
        } else if (Array.isArray(dp.report[kind])) {
          dp.report[kind].push('');
        }
        S.notice = '';
        persistState();
        postPreview();
      }
      return;
    }
    var editEl = t && t.closest ? t.closest('[data-edit]') : null;
    if (editEl) {
      if (S.activeEdit && S.activeEdit.el === editEl) return;
      if (S.activeEdit) commitEdit();
      startEdit(editEl);
    }
  });

  app.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    var ce = t.getAttribute('data-ce');
    if (ce !== 'toggleReplaceMentions' && ce !== 'toggleRemember') return;
    var k = t.getAttribute('data-k');
    var dp = findProject(k);
    if (!dp) return;
    pushUndo();
    if (ce === 'toggleReplaceMentions') dp.replaceMentions = Boolean(t.checked);
    if (ce === 'toggleRemember') dp.remember = Boolean(t.checked);
    persistState();
    postPreview();
  });

  app.addEventListener('keydown', function (e) {
    if (!S.activeEdit) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      if (e.preventDefault) e.preventDefault();
      cancelEdit();
      return;
    }
    if (e.key === 'Enter' && (isSingleLine(S.activeEdit.field) || !e.shiftKey)) {
      if (e.preventDefault) e.preventDefault();
      commitEdit();
    }
  });

  app.addEventListener('input', function () {
    if (S.activeEdit) updateWordCount();
  });

  app.addEventListener('focusout', function () {
    if (S.activeEdit && !S.activeEdit.committing) commitEdit();
  });

  app.addEventListener('paste', function (e) {
    if (!S.activeEdit) return;
    if (!e.clipboardData || typeof e.clipboardData.getData !== 'function') return;
    if (e.preventDefault) e.preventDefault();
    var text = e.clipboardData.getData('text/plain') || '';
    if (isSingleLine(S.activeEdit.field)) text = text.replace(/[\r\n]+/g, ' ');
    if (typeof document.execCommand === 'function') {
      document.execCommand('insertText', false, text);
    } else if (typeof window.getSelection === 'function' && window.getSelection().rangeCount) {
      var range = window.getSelection().getRangeAt(0);
      range.deleteContents();
      range.insertNode(document.createTextNode(text));
    } else {
      S.activeEdit.el.textContent = (S.activeEdit.el.textContent || '') + text;
    }
    updateWordCount();
  });

  function updateHoverFromTarget(t) {
    if (!t) return;
    if (t.closest && t.closest('#ce-hover')) return;
    var anchorEl = t.closest ? t.closest('[data-anchor]') : null;
    if (!anchorEl) {
      if (S.hoverAnchor) {
        S.hoverAnchor = null;
        renderHoverBar(null);
      }
      return;
    }
    var kind = anchorEl.getAttribute('data-anchor');
    var k = anchorEl.getAttribute('data-k') || '';
    var i = anchorEl.getAttribute('data-i');
    S.hoverAnchor = {
      kind: kind,
      k: k,
      i: i != null && i !== '' ? Number(i) : null
    };
    renderHoverBar(anchorEl);
  }

  document.addEventListener('mouseover', function (e) {
    updateHoverFromTarget(e.target);
  });

  app.addEventListener('focusin', function (e) {
    updateHoverFromTarget(e.target);
  });

  function renderAll() {
    if (S.data && window.ClaudeReport && typeof window.ClaudeReport.render === 'function') {
      window.ClaudeReport.render(S.data);
    }
    renderBar();
    renderDrawer();
    renderPopover();
    syncDecorations();
  }

  function scheduleFade() {
    if (fadeTimer) clearTimeout(fadeTimer);
    fadeTimer = setTimeout(function () {
      var changed = all('.ce-changed');
      for (var i = 0; i < changed.length; i++) {
        if (changed[i].classList) changed[i].classList.add('ce-faded');
      }
    }, 4000);
    if (fadeTimer && typeof fadeTimer.unref === 'function') fadeTimer.unref();
  }

  window.addEventListener('message', function (event) {
    var m = event && event.data;
    if (!m || typeof m !== 'object') return;

    if (m.type === 'init') {
      var keepNotice = S._justSaved;
      S._justSaved = false;
      S.month = m.month || '';
      S.run = m.run || '';
      S.label = m.label || '';
      S.baseline = clone(m.draft);
      S.draft = clone(m.draft);
      S.data = m.data || null;
      S.info = m.info || null;
      S.undoStack = [];
      S.changes = 0;
      S.errors = [];
      S.mentions = {};
      S.changedPaths = [];
      S.askBanner = null;
      if (!keepNotice) S.notice = '';
      S.errorBanner = '';
      S.asking = false;
      S.saving = false;
      S.activeEdit = null;
      S.popover = null;
      S.removeConfirmKey = '';
      S.doneConfirm = false;

      var restored = typeof vscode.getState === 'function' ? vscode.getState() : null;
      var restoredDiffers = false;
      if (restored && restored.month === S.month && restored.run === S.run && restored.draft) {
        var hasSavedComments = (Array.isArray(restored.comments) && restored.comments.length > 0) ||
          (Array.isArray(restored.resolvedComments) && restored.resolvedComments.length > 0);
        restoredDiffers = JSON.stringify(restored.draft) !== JSON.stringify(S.baseline);
        if (restoredDiffers || hasSavedComments) {
          S.draft = clone(restored.draft);
          S.comments = clone(restored.comments || []);
          S.resolvedComments = clone(restored.resolvedComments || []);
        }
      }
      persistState();
      renderAll();
      if (restoredDiffers) postPreview();
      return;
    }

    if (m.type === 'preview') {
      if (m.data !== undefined) S.data = m.data;
      S.changes = typeof m.changes === 'number' ? m.changes : (hasDraftDiff() ? 1 : 0);
      S.errors = Array.isArray(m.errors) ? m.errors : [];
      S.mentions = (m.mentions && typeof m.mentions === 'object') ? m.mentions : {};
      S.activeEdit = null;
      if (m.data && window.ClaudeReport && typeof window.ClaudeReport.render === 'function') {
        window.ClaudeReport.render(S.data);
      }
      renderBar();
      renderDrawer();
      syncDecorations();
      return;
    }

    if (m.type === 'askInfo') {
      S.askInfo = m;
      renderBar();
      return;
    }

    if (m.type === 'askStarted') {
      S.asking = m.requestId || true;
      renderBar();
      return;
    }

    if (m.type === 'askResult') {
      S.asking = false;
      pushUndo();
      S.draft = clone(m.draft);
      if (m.data !== undefined) S.data = m.data;
      var replies = Array.isArray(m.replies) ? m.replies : [];
      for (var i = 0; i < S.comments.length; i++) {
        var c = S.comments[i];
        var replyObj = null;
        for (var r = 0; r < replies.length; r++) {
          if (replies[r] && (replies[r].id === c.id || replies[r].n === i + 1)) {
            replyObj = replies[r];
            break;
          }
        }
        S.resolvedComments.push({
          id: c.id,
          where: c.where,
          text: c.text,
          reply: replyObj ? (replyObj.note || '') : ''
        });
      }
      S.comments = [];
      S.changedPaths = Array.isArray(m.changed) ? m.changed : [];
      if (typeof m.changes === 'number') S.changes = m.changes;
      else if (hasDraftDiff() && S.changes === 0) S.changes = Math.max(1, S.changedPaths.length);
      S.askBanner = {
        count: S.changedPaths.length,
        modelLabel: (S.askInfo && S.askInfo.modelLabel) || 'Sonnet',
        usageLine: (m.usage && m.usage.line) || '',
        notes: Array.isArray(m.notes) ? m.notes : (m.note ? [m.note] : [])
      };
      S.errorBanner = '';
      persistState();
      renderAll();
      scheduleFade();
      return;
    }

    if (m.type === 'askError') {
      S.asking = false;
      if (!m.cancelled) S.errorBanner = m.message || 'Could not apply comments.';
      renderBar();
      return;
    }

    if (m.type === 'saving') {
      S.saving = true;
      S.errorBanner = '';
      renderBar();
      return;
    }

    if (m.type === 'saved') {
      S.saving = false;
      S.notice = m.notice || 'Saved revision.';
      S._justSaved = true;
      S.doneConfirm = false;
      S.askBanner = null;
      S.changedPaths = [];
      S.comments = [];
      S.resolvedComments = [];
      S.undoStack = [];
      persistState();
      renderBar();
      renderDrawer();
      syncDecorations();
      if (S._doneAfterSave) {
        S._doneAfterSave = false;
        vscode.postMessage({ cmd: 'done', dirty: false });
      }
      return;
    }

    if (m.type === 'saveError') {
      S.saving = false;
      S._doneAfterSave = false;
      S.errorBanner = m.message || 'Could not save revision.';
      S.errors = Array.isArray(m.errors) ? m.errors : [];
      renderBar();
      syncDecorations();
    }
  });

  window.__ClaudeEditDebug = {
    pathOf: pathOf,
    state: function () { return S; }
  };

  vscode.postMessage({ cmd: 'ready' });
})();
