'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const { buildEditorHtml, buildViewHtml, countChanges, applyKeepComments, createReportEditors } = require('../src/report-edit-panel');
const { wrapForWebview } = require('../src/webview');
const { renderHtml } = require('../src/render');

function makeSampleRecord(overrides = {}) {
  const data = {
    schemaVersion: 1,
    month: '2026-10',
    label: 'October 2026',
    range: '1 Oct to 31 Oct',
    user: 'Ada',
    overview: {
      summary: 'Shipped Alpha and 2026-folder.',
      goal: 'Stabilize 2026-folder workflows.',
      achievement: 'Cut review time on Alpha.'
    },
    projects: [
      {
        id: 'id-folder',
        name: '2026-folder',
        baseName: '2026-folder',
        tokens: 1000,
        report: {
          project: '2026-folder',
          summary: 'Built 2026-folder core.',
          usedFor: ['Refactored 2026-folder.'],
          didntWork: ['Flaky test run.'],
          nextMonth: ['Ship v2.'],
          examples: [
            {
              task: '2026-folder parser',
              detail: 'Updated schema.',
              basis: 'Tests pass.',
              withAI: '30 min',
              withoutAI: '2 h',
              a: 2,
              b: 0.5,
              status: 'verified'
            }
          ]
        }
      },
      {
        id: 'id-alpha',
        name: 'Alpha',
        baseName: 'Alpha',
        tokens: 800,
        report: {
          project: 'Alpha',
          summary: 'Integrated Alpha with 2026-folder.',
          usedFor: ['Connected Alpha.'],
          didntWork: [],
          nextMonth: [],
          examples: [{ task: 'Bridge Alpha', detail: '', basis: 'Tests pass', withoutAI: '4 h', withAI: '1 h', a: 4, b: 1, status: 'recorded' }]
        }
      }
    ],
    ...overrides.data
  };
  return {
    data,
    metadata: overrides.metadata || { overrides: {} }
  };
}

function createFakeVscode() {
  const panels = [];
  const vscode = {
    ViewColumn: { Active: 1 },
    window: {
      createWebviewPanel(viewType, title, showOptions, options) {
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
          reveal() { reveals++; },
          dispose() {
            if (disposed) return;
            disposed = true;
            if (disposeListener) disposeListener();
          },
          emitMessage(msg) { return messageListener(msg); }
        };
        panels.push(panel);
        return panel;
      }
    }
  };
  return { vscode, panels };
}

function makeHarness({ loadRecord, saveImpl, askImpl } = {}) {
  const { vscode, panels } = createFakeVscode();
  const record = loadRecord ? loadRecord() : makeSampleRecord();
  const saves = [];
  const asks = [];
  const editors = createReportEditors({
    vscode,
    load: (month, run) => ({
      record: run === 'r2' ? { ...record, data: { ...record.data, label: 'Saved revision' } } : record,
      cutoff: '2026-11-01T00:00:00.000Z',
      profiles: {}
    }),
    save: async (ctx, draft, opts) => {
      saves.push({ ctx, draft, opts });
      return saveImpl ? saveImpl(ctx, draft, opts) : { run: 'r2', notice: 'Revision saved.' };
    },
    ask: async (ctx, req, signal) => {
      asks.push({ ctx, req, signal });
      return askImpl ? askImpl(ctx, req, signal) : { draft: req.draft, changed: [], notes: [] };
    },
    describeAsk: async () => ({ available: true, modelLabel: 'Sonnet' }),
    log() {}
  });
  return { vscode, panels, editors, saves, asks };
}

const isEditPage = (html) => /window\.CLAUDE_REPORT_EDIT = true;/.test(html) && /ce-bar/.test(html);
const isViewPage = (html) => /id="cr-edit"/.test(html);
const flush = () => new Promise((resolve) => setImmediate(resolve));
const initOf = (panel) => panel.posted.find((m) => m.type === 'init');

test('buildEditorHtml puts the edit flag before the report script and inlines the edit layer, with no inline handlers', () => {
  const html = buildEditorHtml(makeSampleRecord().data);
  assert.ok(html.indexOf('window.CLAUDE_REPORT_EDIT = true;') < html.indexOf('id="report-data"'));
  assert.match(html, /ce-bar/);
  assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i);
  const wrapped = wrapForWebview(html, 'N0NCE');
  const scripts = [...wrapped.matchAll(/<script(?![^>]*application\/json)[^>]*>/g)].map((m) => m[0]);
  assert.ok(scripts.length >= 3);
  for (const tag of scripts) assert.match(tag, /nonce="N0NCE"/);
});

test('buildViewHtml adds an Edit button the exported file never has', () => {
  const data = makeSampleRecord().data;
  const view = buildViewHtml(data);
  assert.match(view, /id="cr-edit"/);
  assert.doesNotMatch(view, /window\.CLAUDE_REPORT_EDIT = true;/);
  assert.doesNotMatch(renderHtml(data), /cr-edit/);
  assert.doesNotMatch(view, /\son[a-z]+\s*=\s*["']/i);
});

test('one tab per report switches between reading and editing in place', async () => {
  const h = makeHarness();
  h.editors.open('2026-10', 'r1');
  assert.equal(h.panels.length, 1);
  const panel = h.panels[0];
  assert.equal(panel.viewType, 'claudeReportReport');
  assert.ok(isViewPage(panel.webview.html));
  assert.equal(panel.title, 'AI report 2026-10');

  await panel.emitMessage({ cmd: 'ready' });
  assert.equal(panel.posted.length, 0, 'a reading tab does not start the editor');

  await panel.emitMessage({ cmd: 'edit' });
  assert.ok(isEditPage(panel.webview.html));
  assert.match(panel.title, /^Edit · /);

  await panel.emitMessage({ cmd: 'ready' });
  await flush();
  const init = initOf(panel);
  assert.equal(init.data.projects.length, 2, 'init carries the preview data');
  assert.equal(init.info.projects['id-folder'].canRemember, true);
  assert.ok(panel.posted.some((m) => m.type === 'askInfo'));

  await panel.emitMessage({ cmd: 'done', dirty: false });
  assert.ok(isViewPage(panel.webview.html));

  h.editors.open('2026-10', 'r1', { edit: true });
  assert.equal(h.panels.length, 1, 'the open tab is reused');
  assert.equal(panel.reveals, 1);
  assert.ok(isEditPage(panel.webview.html));

  h.editors.open('2026-10', 'other');
  assert.equal(h.panels.length, 2);
  h.editors.dispose();
  assert.ok(h.panels.every((p) => p.disposed));
});

test('preview after a rename returns data with mentions replaced and the mention count, without saving', async () => {
  const h = makeHarness();
  h.editors.open('2026-10', 'r1', { edit: true });
  const panel = h.panels[0];
  await panel.emitMessage({ cmd: 'ready' });
  const draft = structuredClone(initOf(panel).draft);
  draft.projects[0].name = 'Course Platform';
  await panel.emitMessage({ cmd: 'preview', draft });
  const preview = panel.posted.find((m) => m.type === 'preview');
  assert.equal(preview.mentions['id-folder'].from, '2026-folder');
  assert.ok(preview.mentions['id-folder'].count >= 3);
  assert.equal(preview.data.projects[0].name, 'Course Platform');
  assert.match(preview.data.overview.summary, /Course Platform/);
  assert.doesNotMatch(preview.data.overview.summary, /2026-folder/);
  assert.ok(preview.changes >= 1);
  assert.deepEqual(preview.errors, []);
  assert.equal(h.saves.length, 0);

  draft.projects[0].report.examples[0].withAI = 'soon';
  await panel.emitMessage({ cmd: 'preview', draft });
  const bad = panel.posted.filter((m) => m.type === 'preview').at(-1);
  assert.ok(bad.errors.some((e) => e.path === 'projects.id-folder.report.examples.0.withAI'));
});

test('ask sends the comments, keeps marked comments as the project note, and returns preview data', async () => {
  const h = makeHarness({
    askImpl: (ctx, req) => {
      const next = structuredClone(req.draft);
      next.projects[1].report.summary = 'Alpha now leads with the bridge.';
      return { draft: next, changed: ['projects.id-alpha.report.summary'], notes: ['Shortened'], usage: { line: '2k tokens' } };
    }
  });
  h.editors.open('2026-10', 'r1', { edit: true });
  const panel = h.panels[0];
  await panel.emitMessage({ cmd: 'ready' });
  const draft = structuredClone(initOf(panel).draft);
  const comments = [
    { id: 'c1', anchor: { kind: 'project', k: 'id-alpha' }, where: 'Project Alpha', text: 'Alpha is the bridge service.', keep: true },
    { id: 'c2', anchor: { kind: 'example', k: 'id-alpha', i: '0' }, where: 'Project Alpha › Example 1', text: 'Shorten this.', keep: false }
  ];
  await panel.emitMessage({ cmd: 'ask', requestId: 'ask-1', comments, draft });
  assert.equal(h.asks.length, 1);
  assert.equal(h.asks[0].req.comments.length, 2);
  assert.equal(h.asks[0].req.draft.projects[1].note, 'Alpha is the bridge service.');
  const result = panel.posted.find((m) => m.type === 'askResult');
  assert.deepEqual(result.changed, ['projects.id-alpha.report.summary']);
  assert.equal(result.data.projects[1].report.summary, 'Alpha now leads with the bridge.');
  assert.deepEqual(result.notes, ['Shortened']);
  assert.equal(result.usage.line, '2k tokens');

  await panel.emitMessage({ cmd: 'save', draft: result.draft, comments: [] });
  assert.equal(h.saves.at(-1).draft.projects[1].note, 'Alpha is the bridge service.');
  const types = panel.posted.map((m) => m.type);
  assert.ok(types.indexOf('saved') > types.indexOf('saving'));
  assert.equal(panel.posted.filter((m) => m.type === 'init').length, 2, 'the tab rebinds to the saved revision');
  assert.match(panel.title, /Saved revision/);
});

test('saving keeps an unapplied "keep" comment as the project note', async () => {
  const h = makeHarness();
  h.editors.open('2026-10', 'r1', { edit: true });
  const panel = h.panels[0];
  await panel.emitMessage({ cmd: 'ready' });
  const draft = structuredClone(initOf(panel).draft);
  await panel.emitMessage({ cmd: 'save', draft, comments: [
    { id: 'c1', anchor: { kind: 'project', k: 'id-folder' }, where: 'Project 2026-folder', text: 'This is the course platform.', keep: true }
  ] });
  assert.equal(h.saves[0].draft.projects[0].note, 'This is the course platform.');
});

test('save errors, thrown saves, cancelled asks and closing the tab are handled', async () => {
  let fail = 'error';
  const h = makeHarness({
    saveImpl: () => {
      if (fail === 'throw') throw new Error('disk full');
      return { error: 'No changes to save.' };
    },
    askImpl: (ctx, req, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })
  });
  h.editors.open('2026-10', 'r1', { edit: true });
  const panel = h.panels[0];
  await panel.emitMessage({ cmd: 'ready' });
  const draft = structuredClone(initOf(panel).draft);

  await panel.emitMessage({ cmd: 'save', draft });
  assert.equal(panel.posted.at(-1).type, 'saveError');
  assert.equal(panel.posted.at(-1).message, 'No changes to save.');
  fail = 'throw';
  await panel.emitMessage({ cmd: 'save', draft });
  assert.equal(panel.posted.at(-1).message, 'disk full');

  const bad = structuredClone(draft);
  bad.projects[0].report.examples[0].task = '';
  await panel.emitMessage({ cmd: 'save', draft: bad });
  assert.ok(panel.posted.at(-1).errors.some((e) => e.path === 'projects.id-folder.report.examples.0.task'));

  const pending = panel.emitMessage({ cmd: 'ask', requestId: 'a1', comments: [{ anchor: {}, where: 'Overview', text: 'Tighten.' }], draft });
  await flush();
  await panel.emitMessage({ cmd: 'cancelAsk' });
  await pending;
  assert.equal(panel.posted.find((m) => m.type === 'askError').cancelled, true);

  const second = panel.emitMessage({ cmd: 'ask', requestId: 'a2', comments: [{ anchor: {}, where: 'Overview', text: 'Again.' }], draft });
  await flush();
  const { signal } = h.asks.at(-1);
  panel.dispose();
  await second;
  assert.equal(signal.aborted, true, 'closing the tab aborts the request');
});

test('a legacy report with no ids or overview opens in both modes', async () => {
  const legacy = makeSampleRecord({ data: { overview: null } });
  legacy.data.projects = legacy.data.projects.map(({ id, baseName, ...rest }) => rest);
  const h = makeHarness({ loadRecord: () => legacy });
  h.editors.open('2026-10', '');
  const panel = h.panels[0];
  assert.ok(isViewPage(panel.webview.html));
  await panel.emitMessage({ cmd: 'edit' });
  await panel.emitMessage({ cmd: 'ready' });
  const init = initOf(panel);
  assert.equal(init.draft.overview, null);
  assert.equal(init.info.projects['2026-folder'].canRemember, false);
});

test('countChanges ignores save-only flags', () => {
  const a = { projects: [{ key: 'k', name: 'A', remember: true, report: { summary: 'x', examples: [{ id: 'e0', task: 't' }] } }] };
  const b = structuredClone(a);
  b.projects[0].remember = false;
  assert.equal(countChanges(a, b), 0);
  b.projects[0].report.summary = 'y';
  b.projects[0].report.examples[0].task = 'u';
  assert.equal(countChanges(a, b), 2);
});

test('applyKeepComments joins kept comments into the project note once', () => {
  const draft = { projects: [{ key: 'k', note: 'Known.' }] };
  const comments = [{ anchor: { k: 'k' }, text: 'Extra.', keep: true }, { anchor: { k: 'k' }, text: 'One-off.', keep: false }];
  const once = applyKeepComments(draft, comments);
  assert.equal(once.projects[0].note, 'Known. Extra.');
  assert.equal(applyKeepComments(once, comments).projects[0].note, 'Known. Extra.');
  assert.equal(draft.projects[0].note, 'Known.');
});


test.describe('in-place edit layer (edit-layer.css + edit-layer.js)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { renderHtml } = require('../src/render');
  const { toDraft, defaultTitle, defaultPeriodLabel, findMentions } = require('../src/report-editor');

  const cssPath = path.join(__dirname, '..', 'template', 'editor', 'edit-layer.css');
  const jsPath = path.join(__dirname, '..', 'template', 'editor', 'edit-layer.js');

  function createMiniDom() {
    const VOID = new Set(['input', 'br', 'hr', 'img', 'meta', 'link']);
    const decode = (s) => String(s)
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    const encode = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

    function matchSingle(node, sel) {
      if (!node || node.nodeType !== 1) return false;
      let rest = sel.trim();
      if (!rest) return false;
      const tagMatch = /^[a-zA-Z0-9]+/.exec(rest);
      if (tagMatch) {
        if (node.tagName !== tagMatch[0].toUpperCase()) return false;
        rest = rest.slice(tagMatch[0].length);
      }
      while (rest.length) {
        if (rest[0] === '#') {
          const m = /^#([A-Za-z0-9_-]+)/.exec(rest);
          if (!m || node.getAttribute('id') !== m[1]) return false;
          rest = rest.slice(m[0].length);
        } else if (rest[0] === '.') {
          const m = /^\.([A-Za-z0-9_-]+)/.exec(rest);
          if (!m || !node.classList.contains(m[1])) return false;
          rest = rest.slice(m[0].length);
        } else if (rest[0] === '[') {
          const m = /^\[([A-Za-z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
          if (!m) return false;
          const attrVal = node.getAttribute(m[1]);
          if (attrVal === null) return false;
          const expected = m[2] ?? m[3] ?? m[4];
          if (expected !== undefined && attrVal !== expected) return false;
          rest = rest.slice(m[0].length);
        } else {
          return false;
        }
      }
      return true;
    }

    function matches(node, selector) {
      return selector.split(',').some((part) => {
        const chain = part.trim().split(/\s+/).filter(Boolean);
        if (!chain.length || !matchSingle(node, chain[chain.length - 1])) return false;
        let cur = node.parentNode;
        for (let idx = chain.length - 2; idx >= 0; idx--) {
          while (cur && !matchSingle(cur, chain[idx])) cur = cur.parentNode;
          if (!cur) return false;
          cur = cur.parentNode;
        }
        return true;
      });
    }

    function makeNode(tag) {
      const attrs = Object.create(null);
      const listeners = Object.create(null);
      const classes = new Set();
      let children = [];
      let _value = '';
      let _checked = false;
      let _disabled = false;
      let _hidden = false;

      const syncClassesFromAttr = () => {
        classes.clear();
        String(attrs.class || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
      };

      const node = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        parentNode: null,
        style: {},
        clientWidth: 600,
        offsetWidth: 40,
        get children() { return children.filter((c) => c.nodeType === 1); },
        get childNodes() { return children; },
        get firstChild() { return children[0] || null; },
        get nextSibling() {
          if (!this.parentNode) return null;
          const siblings = this.parentNode.childNodes;
          const idx = siblings.indexOf(this);
          return idx >= 0 ? (siblings[idx + 1] || null) : null;
        },
        get id() { return attrs.id || ''; },
        set id(v) { this.setAttribute('id', v); },
        get className() { return attrs.class || ''; },
        set className(v) { this.setAttribute('class', v); },
        get value() { return tag === 'textarea' ? this.textContent : _value; },
        set value(v) {
          _value = String(v ?? '');
          if (tag === 'textarea') this.textContent = _value;
          else attrs.value = _value;
        },
        get checked() { return _checked; },
        set checked(v) {
          _checked = Boolean(v);
          if (_checked) attrs.checked = '';
          else delete attrs.checked;
        },
        get disabled() { return _disabled; },
        set disabled(v) {
          _disabled = Boolean(v);
          if (_disabled) attrs.disabled = '';
          else delete attrs.disabled;
        },
        get hidden() { return _hidden; },
        set hidden(v) {
          _hidden = Boolean(v);
          if (_hidden) attrs.hidden = '';
          else delete attrs.hidden;
        },
        get type() { return attrs.type || ''; },
        set type(v) { this.setAttribute('type', v); },
        classList: {
          add(...names) { names.forEach((n) => classes.add(n)); attrs.class = [...classes].join(' '); },
          remove(...names) { names.forEach((n) => classes.delete(n)); attrs.class = [...classes].join(' '); },
          contains(n) { return classes.has(n); },
          toggle(n, force) {
            if (force === undefined ? !classes.has(n) : force) classes.add(n);
            else classes.delete(n);
            attrs.class = [...classes].join(' ');
          }
        },
        getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
        setAttribute(name, val) {
          attrs[name] = String(val);
          if (name === 'class') syncClassesFromAttr();
          if (name === 'value') _value = String(val);
          if (name === 'checked') _checked = true;
          if (name === 'disabled') _disabled = true;
          if (name === 'hidden') _hidden = true;
        },
        removeAttribute(name) {
          delete attrs[name];
          if (name === 'class') classes.clear();
          if (name === 'checked') _checked = false;
          if (name === 'disabled') _disabled = false;
          if (name === 'hidden') _hidden = false;
        },
        appendChild(child) {
          if (child.parentNode) child.parentNode.removeChild(child);
          child.parentNode = this;
          children.push(child);
          return child;
        },
        insertBefore(newChild, refChild) {
          if (!refChild) return this.appendChild(newChild);
          if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
          const idx = children.indexOf(refChild);
          newChild.parentNode = this;
          if (idx < 0) children.push(newChild);
          else children.splice(idx, 0, newChild);
          return newChild;
        },
        removeChild(child) {
          const idx = children.indexOf(child);
          if (idx >= 0) {
            children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        remove() {
          if (this.parentNode) this.parentNode.removeChild(this);
        },
        get textContent() {
          return children.map((c) => (c.nodeType === 3 ? c.textContent : c.textContent)).join('');
        },
        set textContent(v) {
          children = [];
          if (v !== '' && v != null) children.push({ nodeType: 3, textContent: String(v), parentNode: this });
        },
        get innerHTML() {
          return children.map((c) => {
            if (c.nodeType === 3) return encode(c.textContent);
            const t = c.tagName.toLowerCase();
            const attrStr = Object.keys(c._attrs).map((k) => {
              const v = c._attrs[k];
              return v === '' && (k === 'open' || k === 'hidden' || k === 'disabled' || k === 'checked')
                ? ` ${k}`
                : ` ${k}="${encode(v)}"`;
            }).join('');
            if (VOID.has(t)) return `<${t}${attrStr}>`;
            return `<${t}${attrStr}>${c.innerHTML}</${t}>`;
          }).join('');
        },
        set innerHTML(html) {
          children = [];
          const stack = [this];
          const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
          let m;
          while ((m = re.exec(String(html || ''))) !== null) {
            const top = stack[stack.length - 1];
            if (m[4] !== undefined) {
              const txt = decode(m[4]);
              top.appendChild({ nodeType: 3, textContent: txt, parentNode: top });
            } else if (m[1]) {
              const closeTag = m[2].toUpperCase();
              for (let s = stack.length - 1; s >= 1; s--) {
                if (stack[s].tagName === closeTag) {
                  stack.length = s;
                  break;
                }
              }
            } else if (m[2]) {
              const childTag = m[2].toLowerCase();
              const el = makeNode(childTag);
              const attrRe = /([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
              let am;
              while ((am = attrRe.exec(m[3] || '')) !== null) {
                el.setAttribute(am[1], decode(am[2] ?? am[3] ?? am[4] ?? ''));
              }
              top.appendChild(el);
              if (!VOID.has(childTag) && !/\/\s*$/.test(m[3] || '')) {
                stack.push(el);
              }
            }
          }
        },
        querySelectorAll(sel) {
          const out = [];
          const walk = (n) => {
            for (const c of n.children) {
              if (matches(c, sel)) out.push(c);
              walk(c);
            }
          };
          walk(this);
          return out;
        },
        querySelector(sel) {
          return this.querySelectorAll(sel)[0] || null;
        },
        closest(sel) {
          for (let cur = this; cur && cur.nodeType === 1; cur = cur.parentNode) {
            if (matches(cur, sel)) return cur;
          }
          return null;
        },
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        _listeners: listeners,
        _attrs: attrs,
        focus() { doc.activeElement = this; },
        blur() {
          if (doc.activeElement === this) doc.activeElement = null;
          dispatch(this, 'focusout', { target: this });
        },
        getBoundingClientRect() { return { top: 80, left: 40, right: 640, bottom: 120, width: 600, height: 40 }; },
        scrollIntoView() {}
      };
      return node;
    }

    function dispatch(target, type, extra = {}) {
      let stopped = false;
      const evt = {
        type,
        target,
        currentTarget: target,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        ...extra
      };
      for (let cur = target; cur && !stopped; cur = cur.parentNode) {
        evt.currentTarget = cur;
        const fns = cur._listeners?.[type] || [];
        for (const fn of fns) fn(evt);
      }
      if (!stopped) {
        for (const fn of doc._listeners[type] || []) fn(evt);
      }
      return evt;
    }

    const body = makeNode('body');
    const app = makeNode('div');
    app.id = 'app';
    app.className = 'wrap';
    const dataScript = makeNode('script');
    dataScript.id = 'report-data';
    dataScript.setAttribute('type', 'application/json');
    body.appendChild(app);
    body.appendChild(dataScript);

    const docListeners = Object.create(null);
    const doc = {
      body,
      activeElement: null,
      documentElement: makeNode('html'),
      _listeners: docListeners,
      createElement: (tag) => makeNode(tag),
      createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null }),
      getElementById(id) {
        if (id === 'app') return app;
        if (id === 'report-data') return dataScript;
        return body.querySelector('#' + id);
      },
      querySelector: (sel) => body.querySelector(sel),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); }
    };
    return { doc, app, dataScript, dispatch };
  }

  function bootInPlaceEditor(initialData, { persistedState = null } = {}) {
    const html = renderHtml(initialData);
    const [dataJson, reportScript] = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const editLayerCode = fs.readFileSync(jsPath, 'utf8');

    const { doc, app, dataScript, dispatch } = createMiniDom();
    dataScript.textContent = dataJson;

    const sent = [];
    let vsState = persistedState ? JSON.parse(JSON.stringify(persistedState)) : null;
    const winListeners = Object.create(null);
    const win = {
      CLAUDE_REPORT_EDIT: true,
      innerWidth: 1024,
      scrollY: 0,
      scrollTo() {},
      addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); }
    };

    const sandbox = {
      window: win,
      document: doc,
      location: { hash: '' },
      acquireVsCodeApi: () => ({
        postMessage: (m) => sent.push(JSON.parse(JSON.stringify(m))),
        getState: () => vsState ? JSON.parse(JSON.stringify(vsState)) : null,
        setState: (s) => { vsState = JSON.parse(JSON.stringify(s)); }
      }),
      setTimeout,
      clearTimeout,
      console
    };

    vm.runInNewContext(reportScript, sandbox);
    vm.runInNewContext(editLayerCode, sandbox);

    const msg = (m) => (winListeners.message || []).forEach((fn) => fn({ data: m }));
    const click = (el) => dispatch(el, 'click');
    const hover = (el) => dispatch(el, 'mouseover');
    const keydown = (el, key, extra = {}) => dispatch(el, 'keydown', { key, ...extra });
    const paste = (el, text) => dispatch(el, 'paste', { clipboardData: { getData: () => text } });
    const change = (el) => dispatch(el, 'change');

    return {
      doc,
      app,
      sent,
      getState: () => vsState,
      debug: win.__ClaudeEditDebug,
      msg,
      click,
      hover,
      keydown,
      paste,
      change
    };
  }

  test('edit-layer.css uses only report tokens (zero --vscode) and edit-layer.js has zero inline handlers', () => {
    const css = fs.readFileSync(cssPath, 'utf8');
    const js = fs.readFileSync(jsPath, 'utf8');

    assert.doesNotMatch(css, /vscode/i, 'edit-layer.css must contain zero vscode references');
    for (const tok of ['--bg', '--card', '--fg', '--sec', '--line', '--fill', '--accent', '--ok', '--warn']) {
      assert.ok(css.includes(tok), `edit-layer.css should reference ${tok}`);
    }
    assert.doesNotMatch(js, /\son[a-z]+\s*=/i, 'edit-layer.js must contain zero inline event handlers');
  });

  test('Contract K2 pathOf maps all 15 data-edit fields and preserves dots in project keys', () => {
    const rec = makeSampleRecord();
    const ed = bootInPlaceEditor(rec.data);
    const makeEl = (field, k, i) => ({
      getAttribute: (name) => name === 'data-edit' ? field : name === 'data-k' ? (k ?? null) : name === 'data-i' ? (i ?? null) : null
    });

    assert.equal(ed.debug.pathOf(makeEl('title')), 'title');
    assert.equal(ed.debug.pathOf(makeEl('periodLabel')), 'periodLabel');
    assert.equal(ed.debug.pathOf(makeEl('overview.summary')), 'overview.summary');
    assert.equal(ed.debug.pathOf(makeEl('overview.goal')), 'overview.goal');
    assert.equal(ed.debug.pathOf(makeEl('overview.achievement')), 'overview.achievement');
    assert.equal(ed.debug.pathOf(makeEl('project.name', '2026.folder')), 'projects.2026.folder.name');
    assert.equal(ed.debug.pathOf(makeEl('project.summary', '2026.folder')), 'projects.2026.folder.report.summary');
    assert.equal(ed.debug.pathOf(makeEl('usedFor', '2026.folder', '1')), 'projects.2026.folder.report.usedFor.1');
    assert.equal(ed.debug.pathOf(makeEl('didntWork', '2026.folder', '0')), 'projects.2026.folder.report.didntWork.0');
    assert.equal(ed.debug.pathOf(makeEl('nextMonth', '2026.folder', '2')), 'projects.2026.folder.report.nextMonth.2');
    assert.equal(ed.debug.pathOf(makeEl('example.task', '2026.folder', '0')), 'projects.2026.folder.report.examples.0.task');
    assert.equal(ed.debug.pathOf(makeEl('example.detail', '2026.folder', '0')), 'projects.2026.folder.report.examples.0.detail');
    assert.equal(ed.debug.pathOf(makeEl('example.basis', '2026.folder', '0')), 'projects.2026.folder.report.examples.0.basis');
    assert.equal(ed.debug.pathOf(makeEl('example.withAI', '2026.folder', '0')), 'projects.2026.folder.report.examples.0.withAI');
    assert.equal(ed.debug.pathOf(makeEl('example.withoutAI', '2026.folder', '0')), 'projects.2026.folder.report.examples.0.withoutAI');
  });

  test('WP-K2 acceptance: inline edit + Enter/Esc + rename bubble + batch comments + askResult + undo + remove confirm + done confirm', () => {
    const rec = makeSampleRecord({
      data: {
        projects: [
          ...makeSampleRecord().data.projects,
          { id: '', name: 'LegacyFolder', tokens: 120, report: null }
        ]
      }
    });
    const draft = toDraft(rec.data);
    const ed = bootInPlaceEditor(rec.data);
    assert.deepEqual(ed.sent[0], { cmd: 'ready' });

    const info = {
      defaultTitle: defaultTitle(rec.data.projects),
      defaultPeriodLabel: defaultPeriodLabel(rec.data),
      limits: { summary: 30, goal: 25, achievement: 30, summaryWords: 35 },
      deep: false,
      overviewStale: false,
      projects: {
        'id-folder': { folder: '2026-folder', canRemember: true, hasReport: true, mentions: findMentions(rec.data, '2026-folder') },
        'id-alpha': { folder: 'Alpha', canRemember: true, hasReport: true, mentions: findMentions(rec.data, 'Alpha') },
        LegacyFolder: { folder: 'LegacyFolder', canRemember: false, hasReport: false, mentions: [] }
      }
    };

    ed.msg({ type: 'init', month: '2026-10', run: 'r1', label: 'October 2026', draft, data: rec.data, info });
    ed.msg({
      type: 'askInfo',
      available: true,
      modelLabel: 'Sonnet',
      providerLabel: 'Claude Code',
      planLabel: 'Pro',
      estimates: {
        report: { summaryLine: '~1.2k tokens · 1 request' },
        'id-folder': { summaryLine: '~800 tokens · 1 request', hasEvidence: true }
      }
    });

    // 1. Clicking a [data-edit] and committing with Enter posts preview with edited draft.
    const goalSpan = ed.app.querySelector('[data-edit="overview.goal"]');
    assert.ok(goalSpan);
    ed.click(goalSpan);
    assert.equal(goalSpan.getAttribute('contenteditable'), 'plaintext-only');
    assert.ok(ed.app.querySelector('#ce-wordcount'), 'word counter should display while editing');

    goalSpan.textContent = 'Ship reliable 2026-folder workflows.';
    ed.keydown(goalSpan, 'Enter');
    assert.equal(goalSpan.getAttribute('contenteditable'), null);
    assert.equal(ed.sent.at(-1).cmd, 'preview');
    assert.equal(ed.sent.at(-1).draft.overview.goal, 'Ship reliable 2026-folder workflows.');

    // Duration normalisation & single-line paste stripping newlines
    const withAiSpan = ed.app.querySelectorAll('[data-edit="example.withAI"]').find((el) => el.getAttribute('data-k') === 'id-folder');
    ed.click(withAiSpan);
    ed.paste(withAiSpan, '2\n');
    withAiSpan.textContent = '2';
    ed.keydown(withAiSpan, 'Enter');
    assert.equal(ed.sent.at(-1).cmd, 'preview');
    assert.equal(ed.sent.at(-1).draft.projects[0].report.examples[0].withAI, '2 h');

    // 2. Pressing Escape reverts the field without posting preview.
    const sentBeforeEsc = ed.sent.length;
    const sumSpan = ed.app.querySelector('[data-edit="overview.summary"]');
    const originalSummary = sumSpan.textContent;
    ed.click(sumSpan);
    sumSpan.textContent = 'Accidental wipe';
    ed.keydown(sumSpan, 'Escape');
    assert.equal(sumSpan.textContent, originalSummary);
    assert.equal(sumSpan.getAttribute('contenteditable'), null);
    assert.equal(ed.sent.length, sentBeforeEsc);

    // 3. Renaming shows the rename bubble with mention count from preview.mentions.
    const projNameSpan = ed.app.querySelectorAll('[data-edit="project.name"]').find((el) => el.getAttribute('data-k') === 'id-folder');
    ed.click(projNameSpan);
    projNameSpan.textContent = 'Course Platform';
    ed.keydown(projNameSpan, 'Enter');
    const renamePreviewReq = ed.sent.at(-1);
    assert.equal(renamePreviewReq.cmd, 'preview');
    assert.equal(renamePreviewReq.draft.projects[0].name, 'Course Platform');

    const previewDataAfterRename = JSON.parse(JSON.stringify(rec.data));
    previewDataAfterRename.projects[0].name = 'Course Platform';
    ed.msg({
      type: 'preview',
      data: previewDataAfterRename,
      changes: 3,
      errors: [],
      mentions: { 'id-folder': { from: '2026-folder', count: 4 } }
    });
    const bubble = ed.app.querySelector('.ce-rename-bubble[data-k="id-folder"]');
    assert.ok(bubble, 'rename bubble should render under renamed project');
    assert.match(bubble.textContent, /Replace 4 mentions of “2026-folder”/);
    assert.match(bubble.textContent, /Use this name for future reports/);

    // Legacy project without id disables remember checkbox with reason
    const legacySpan = ed.app.querySelectorAll('[data-edit="project.name"]').find((el) => el.getAttribute('data-k') === 'LegacyFolder');
    ed.click(legacySpan);
    legacySpan.textContent = 'Legacy Renamed';
    ed.keydown(legacySpan, 'Enter');
    ed.msg({
      type: 'preview',
      data: previewDataAfterRename,
      changes: 4,
      errors: [],
      mentions: {
        'id-folder': { from: '2026-folder', count: 4 },
        LegacyFolder: { from: 'LegacyFolder', count: 0 }
      }
    });
    const legacyBubble = ed.app.querySelector('.ce-rename-bubble[data-k="LegacyFolder"]');
    assert.ok(legacyBubble);
    assert.match(legacyBubble.textContent, /Folder identity unavailable for this legacy project\./);
    assert.equal(legacyBubble.querySelector('[data-ce="toggleRemember"]').disabled, true);

    // 4. Adding 2 comments and pressing Apply posts ONE ask carrying both with their where labels.
    const projAnchor = ed.app.querySelectorAll('[data-anchor="project"]').find((el) => el.getAttribute('data-k') === 'id-folder');
    ed.hover(projAnchor);
    ed.click(ed.doc.querySelector('#ce-hover [data-ce="comment"]'));
    ed.doc.getElementById('ce-comment-text').value = 'Lead with the launch.';
    ed.click(ed.doc.querySelector('#ce-popover [data-ce="saveComment"]'));

    const exAnchor = ed.app.querySelectorAll('[data-anchor="example"]').find((el) => el.getAttribute('data-k') === 'id-folder' && el.getAttribute('data-i') === '0');
    ed.hover(exAnchor);
    ed.click(ed.doc.querySelector('#ce-hover [data-ce="comment"]'));
    ed.doc.getElementById('ce-comment-text').value = 'Shorten this example.';
    ed.click(ed.doc.querySelector('#ce-popover [data-ce="saveComment"]'));

    assert.equal(ed.app.querySelectorAll('.ce-pin').length, 2);
    assert.match(ed.doc.getElementById('ce-btn-apply').textContent, /Apply 2 comments with Sonnet/);

    const sentBeforeAsk = ed.sent.length;
    ed.click(ed.doc.getElementById('ce-btn-apply'));
    assert.equal(ed.sent.length, sentBeforeAsk + 1);
    const askReq = ed.sent.at(-1);
    assert.equal(askReq.cmd, 'ask');
    assert.equal(askReq.comments.length, 2);
    assert.equal(askReq.comments[0].where, 'Project Course Platform');
    assert.equal(askReq.comments[0].text, 'Lead with the launch.');
    assert.equal(askReq.comments[0].keep, true);
    assert.equal(askReq.comments[1].where, 'Project Course Platform › Example 1');
    assert.equal(askReq.comments[1].text, 'Shorten this example.');

    // askError keeps open comments intact
    ed.msg({ type: 'askError', requestId: askReq.requestId, message: 'Network hiccup' });
    assert.match(ed.doc.getElementById('ce-error-banner').textContent, /Network hiccup/);
    assert.equal(ed.app.querySelectorAll('.ce-pin').length, 2);

    // 5. askResult highlights changed fields and Undo restores previous draft & comments.
    ed.click(ed.doc.getElementById('ce-btn-apply'));
    const askReq2 = ed.sent.at(-1);
    const revisedDraft = JSON.parse(JSON.stringify(askReq2.draft));
    revisedDraft.projects[0].report.examples[0].detail = 'Tightened detail.';
    const revisedData = JSON.parse(JSON.stringify(previewDataAfterRename));
    revisedData.projects[0].report.examples[0].detail = 'Tightened detail.';

    ed.msg({
      type: 'askResult',
      requestId: askReq2.requestId,
      draft: revisedDraft,
      data: revisedData,
      changed: ['overview.goal', 'projects.id-folder.report.examples.0'],
      replies: [{ n: 1, note: 'Led with launch.' }],
      usage: { line: 'This ask: 12k tokens · Sonnet' }
    });

    assert.match(ed.doc.getElementById('ce-ask-banner').textContent, /Sonnet changed 2 fields/);
    assert.match(ed.doc.getElementById('ce-ask-banner').textContent, /This ask: 12k tokens · Sonnet/);
    assert.ok(ed.app.querySelector('[data-edit="overview.goal"]').classList.contains('ce-changed'));
    const changedDetail = ed.app.querySelectorAll('[data-edit="example.detail"]').find((el) => el.getAttribute('data-k') === 'id-folder');
    assert.ok(changedDetail.classList.contains('ce-changed'));
    assert.equal(ed.app.querySelectorAll('.ce-pin').length, 0);

    // Drawer lists Resolved (2)
    ed.click(ed.doc.getElementById('ce-btn-drawer'));
    assert.match(ed.doc.getElementById('ce-drawer').textContent, /Resolved \(2\)/);
    assert.match(ed.doc.getElementById('ce-drawer').textContent, /Led with launch\./);

    // Undo restores previous draft and both open comments
    ed.click(ed.doc.getElementById('ce-btn-undo'));
    assert.equal(ed.doc.getElementById('ce-ask-banner'), null);
    assert.equal(ed.sent.at(-1).cmd, 'preview');
    assert.equal(ed.sent.at(-1).draft.projects[0].report.examples[0].detail, 'Updated schema.');
    assert.equal(ed.debug.state().comments.length, 2);

    // 6. Remove project asks for inline confirmation before removing.
    const alphaAnchor = ed.app.querySelectorAll('[data-anchor="project"]').find((el) => el.getAttribute('data-k') === 'id-alpha');
    ed.hover(alphaAnchor);
    const sentBeforeRemoveClick = ed.sent.length;
    ed.click(ed.doc.querySelector('#ce-hover [data-ce="removeProj"]'));
    assert.equal(ed.sent.length, sentBeforeRemoveClick);
    const confirmBox = ed.app.querySelector('[data-ce-proj-confirm="id-alpha"]');
    assert.ok(confirmBox, 'inline confirmation should appear before removing');
    assert.equal(ed.debug.state().draft.projects[1].removed, false);

    ed.click(confirmBox.querySelector('[data-ce="confirmRemoveProj"]'));
    assert.equal(ed.sent.at(-1).cmd, 'preview');
    assert.equal(ed.sent.at(-1).draft.projects[1].removed, true);

    // 7. Done when dirty prompts Save revision / Discard; Discard posts done.
    ed.click(ed.doc.getElementById('ce-btn-done'));
    const doneConfirm = ed.doc.getElementById('ce-done-confirm');
    assert.ok(doneConfirm, 'Done when dirty must prompt Save revision / Discard');
    assert.match(doneConfirm.textContent, /Save revision/);
    assert.match(doneConfirm.textContent, /Discard/);
    ed.click(doneConfirm.querySelector('[data-ce="confirmDoneDiscard"]'));
    assert.deepEqual(ed.sent.at(-1), { cmd: 'done', dirty: false });
  });

  test('edit-layer restores unsaved draft and comments from vscode.getState on matching init', () => {
    const rec = makeSampleRecord();
    const baselineDraft = toDraft(rec.data);
    const persistedDraft = JSON.parse(JSON.stringify(baselineDraft));
    persistedDraft.title = 'Restored unsaved title';

    const persistedState = {
      month: '2026-10',
      run: 'r1',
      draft: persistedDraft,
      comments: [{ id: 'c9', anchor: { kind: 'header', k: '', i: null }, where: 'Header', text: 'Tighten title', keep: false }],
      resolvedComments: []
    };

    const ed = bootInPlaceEditor(rec.data, { persistedState });
    ed.msg({
      type: 'init',
      month: '2026-10',
      run: 'r1',
      label: 'October 2026',
      draft: baselineDraft,
      data: rec.data,
      info: {
        defaultTitle: defaultTitle(rec.data.projects),
        defaultPeriodLabel: defaultPeriodLabel(rec.data),
        limits: { summary: 30, goal: 25, achievement: 30, summaryWords: 35 },
        deep: false,
        overviewStale: false,
        projects: {}
      }
    });

    assert.equal(ed.debug.state().draft.title, 'Restored unsaved title');
    assert.equal(ed.debug.state().comments.length, 1);
    assert.equal(ed.sent.at(-1).cmd, 'preview');
    assert.equal(ed.sent.at(-1).draft.title, 'Restored unsaved title');
  });

  test('edit-layer handles missing/stale overview, [data-add], addBelow/removeItem, inline errors, open popover on Apply, unavailable askInfo, and saved notice', () => {
    const rec = makeSampleRecord({
      data: {
        overview: null,
        overviewStale: true
      }
    });
    const draft = toDraft(rec.data);
    const ed = bootInPlaceEditor(rec.data);
    const info = {
      defaultTitle: defaultTitle(rec.data.projects),
      defaultPeriodLabel: defaultPeriodLabel(rec.data),
      limits: { summary: 30, goal: 25, achievement: 30, summaryWords: 35 },
      deep: false,
      overviewStale: true,
      projects: {
        'id-folder': { folder: '2026-folder', canRemember: true, hasReport: true, mentions: [] },
        'id-alpha': { folder: 'Alpha', canRemember: true, hasReport: true, mentions: [] }
      }
    };
    ed.msg({ type: 'init', month: '2026-10', run: 'r1', label: 'October 2026', draft, data: rec.data, info });

    // Unavailable askInfo disables Apply and wires Connect button
    ed.msg({ type: 'askInfo', available: false, reason: 'Connect a cloud hook to apply comments.' });
    assert.equal(ed.doc.getElementById('ce-btn-apply').disabled, true);
    assert.match(ed.doc.getElementById('ce-sub').textContent, /Connect a cloud hook to apply comments\./);
    ed.click(ed.doc.querySelector('#ce-sub [data-ce="connect"]'));
    assert.deepEqual(ed.sent.at(-1), { cmd: 'connect' });

    // Re-enable askInfo
    ed.msg({ type: 'askInfo', available: true, modelLabel: 'Sonnet', providerLabel: 'Claude Code', planLabel: 'Pro', estimates: { report: { summaryLine: '~1k tokens' } } });

    // Missing overview shows Add cards on hover
    const ovAnchor = ed.app.querySelector('[data-anchor="overview"]');
    ed.hover(ovAnchor);
    const addCardsBtn = ed.doc.querySelector('#ce-hover [data-ce="addOverview"]');
    assert.ok(addCardsBtn);
    ed.click(addCardsBtn);
    assert.equal(ed.sent.at(-1).cmd, 'preview');
    assert.deepEqual(ed.sent.at(-1).draft.overview, { summary: '', goal: '', achievement: '' });

    // Stale overview shows Mark up to date when overview exists
    const dataWithOv = JSON.parse(JSON.stringify(rec.data));
    dataWithOv.overview = { summary: 'S', goal: 'G', achievement: 'A' };
    ed.msg({ type: 'preview', data: dataWithOv, changes: 1, errors: [], mentions: {} });
    ed.hover(ed.app.querySelector('[data-anchor="overview"]'));
    const markBtn = ed.doc.querySelector('#ce-hover [data-ce="markUpToDate"]');
    assert.ok(markBtn);
    ed.click(markBtn);
    assert.equal(ed.sent.at(-1).draft.overviewReviewed, true);

    // [data-add] placeholder appends item
    const addUsed = ed.app.querySelectorAll('[data-add="usedFor"]').find((el) => el.getAttribute('data-k') === 'id-folder');
    ed.click(addUsed);
    assert.equal(ed.sent.at(-1).draft.projects[0].report.usedFor.length, 2);

    // Hover addBelow & removeItem on list item
    const usedItem = ed.app.querySelectorAll('[data-anchor="usedFor"]').find((el) => el.getAttribute('data-k') === 'id-folder' && el.getAttribute('data-i') === '0');
    ed.hover(usedItem);
    ed.click(ed.doc.querySelector('#ce-hover [data-ce="addBelow"]'));
    assert.equal(ed.sent.at(-1).draft.projects[0].report.usedFor.length, 3);
    ed.hover(usedItem);
    ed.click(ed.doc.querySelector('#ce-hover [data-ce="removeItem"]'));
    assert.equal(ed.sent.at(-1).draft.projects[0].report.usedFor.length, 2);

    // Inline error highlights field by Contract K2 path and renders unmatched errors in top banner
    ed.msg({
      type: 'saveError',
      message: 'Fix validation errors.',
      errors: [
        { path: 'projects.id-folder.report.examples.0.task', message: 'Enter an example task.' },
        { path: 'projects', message: 'Keep at least one project.' }
      ]
    });
    const taskField = ed.app.querySelectorAll('[data-edit="example.task"]').find((el) => el.getAttribute('data-k') === 'id-folder');
    assert.ok(taskField.classList.contains('ce-field-err'));
    assert.match(ed.app.querySelector('.ce-err').textContent, /Enter an example task\./);
    assert.match(ed.doc.getElementById('ce-error-banner').textContent, /Keep at least one project\./);

    // Apply while comment popover is still open commits popover first, then sends ask
    ed.hover(ed.app.querySelector('[data-anchor="header"]'));
    ed.click(ed.doc.querySelector('#ce-hover [data-ce="comment"]'));
    ed.doc.getElementById('ce-comment-text').value = 'Shorten report title.';
    ed.click(ed.doc.getElementById('ce-btn-apply'));
    assert.equal(ed.sent.at(-1).cmd, 'ask');
    assert.equal(ed.sent.at(-1).comments.length, 1);
    assert.equal(ed.sent.at(-1).comments[0].text, 'Shorten report title.');

    // saved + init preserves notice and clears dirty state
    ed.msg({ type: 'saved', run: 'r2', notice: 'Saved revision r2.' });
    ed.msg({ type: 'init', month: '2026-10', run: 'r2', label: 'October 2026', draft: ed.sent.at(-1).draft, data: dataWithOv, info });
    assert.match(ed.doc.getElementById('ce-notice-banner').textContent, /Saved revision r2\./);
    assert.equal(ed.doc.getElementById('ce-btn-save').disabled, true);
  });
});
