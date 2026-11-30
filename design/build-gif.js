'use strict';

// Capture the real report and editor from fixtures. The demo host simulates the
// editor's local preview and Sonnet response without connecting to an account.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { findBrowser } = require('../src/export');
const { buildEditorHtml, buildPreview, buildViewHtml } = require('../src/report-edit-panel');
const { defaultPeriodLabel, defaultTitle, toDraft } = require('../src/report-editor');
const { toDocument } = require('../src/report-document');
const { parseRevision } = require('../src/report-revise');
const { marketplaceReport } = require('./demo-data');

const WIDTH = 1000, HEIGHT = 630, FPS = 10;
const output = path.join(__dirname, '..', 'media', 'marketplace', 'report.gif');
const stills = path.join(__dirname, 'samples', 'marketplace');
const json = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

function demoPage(html) {
  return toDocument('<script>window.demoMessages = []; window.acquireVsCodeApi = () => ({ ' +
    'postMessage: message => window.demoMessages.push(message), setState() {}, getState() { return null; } });</script>' +
    html + '<style>html{scrollbar-width:none}*{transition:none!important;animation:none!important}.ce-pin{pointer-events:auto}.theme{display:none!important}</style>');
}

async function connect(profile) {
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    try {
      const port = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      target = list.find(({ type }) => type === 'page');
    } catch { await delay(100); }
  }
  if (!target) throw new Error('The browser did not open a capture page.');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const events = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const request = pending.get(message.id);
    if (request) {
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    } else if (events.has(message.method)) {
      events.get(message.method)();
      events.delete(message.method);
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  return { socket, call, evaluate, on: (event) => new Promise((resolve) => events.set(event, resolve)) };
}

async function record(browser, dir) {
  const { call, evaluate, on } = browser;
  const data = marketplaceReport();
  const draft = toDraft(data);
  const ctx = { record: { data, metadata: {} }, profiles: {} };
  const send = (message) => evaluate(`window.dispatchEvent(new MessageEvent('message', {data:${json(message)}}))`);
  const action = (selector, expression) => evaluate(`(() => {
    const el = document.querySelector(${json(selector)});
    if (!el) throw new Error(${json('Missing element: ' + selector)});
    ${expression}
  })()`);
  const click = (selector) => action(selector, 'el.click();');
  const messages = () => evaluate('window.demoMessages.splice(0)');
  const navigate = async (file, html) => {
    const target = path.join(dir, file);
    await fs.writeFile(target, demoPage(html));
    const loaded = on('Page.loadEventFired');
    await call('Page.navigate', { url: pathToFileURL(target).href });
    await loaded;
    await action('#theme', "el.value='light';el.dispatchEvent(new Event('change'));");
  };
  const frameFile = (i) => path.join(dir, String(i).padStart(4, '0') + '.png');
  let frame = 0;
  async function capture(seconds, still) {
    const { data: png } = await call('Page.captureScreenshot', { format: 'png' });
    const bytes = Buffer.from(png, 'base64');
    const first = frameFile(frame++);
    await fs.writeFile(first, bytes);
    if (still) await fs.writeFile(path.join(stills, still + '.png'), bytes);
    for (let i = 1; i < Math.round(seconds * FPS); i++) await fs.copyFile(first, frameFile(frame++));
  }
  async function scrollToSection(selector, top, frames = 14) {
    const from = await evaluate('scrollY');
    const target = await action(selector, 'return el.getBoundingClientRect().top + scrollY;');
    const to = Math.max(0, target - top);
    for (let i = 1; i <= frames; i++) {
      const t = i / frames;
      await evaluate(`scrollTo(0,${from + (to - from) * (t * t * (3 - 2 * t))})`);
      await capture(1 / FPS);
    }
  }

  await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  await navigate('view.html', buildViewHtml(data));
  assert.equal(await evaluate('document.getElementById("appendix").open'), false);
  await capture(1.6, '01-one-pager');
  await scrollToSection('#appendix', 345);
  await capture(0.7, '02-details-closed');
  await click('#appendix > summary');
  assert.equal(await evaluate('document.getElementById("appendix").open'), true);
  await scrollToSection('#appendix', 70, 8);
  await capture(1.6, '03-details-open');
  await click('#cr-edit');
  assert.ok((await messages()).some(({ cmd }) => cmd === 'edit'));

  await navigate('edit.html', buildEditorHtml(data));
  await send({ type: 'init', month: data.month, run: 'marketplace-demo', data, draft,
    info: { defaultTitle: defaultTitle(), defaultPeriodLabel: defaultPeriodLabel(data), projects: {} } });
  await send({ type: 'askInfo', available: true, modelLabel: 'Sonnet' });
  const inlineField = '[data-edit="overview.didntWork"][data-i="0"]';
  const commentAnchor = '[data-anchor="overview.nextMonth"][data-i="1"]';
  await scrollToSection(inlineField, 230, 8);
  await click(inlineField);
  assert.equal(await evaluate('document.activeElement.isContentEditable'), true);
  await capture(1.2, '04-edit-text');
  await evaluate(`document.activeElement.textContent = 'The first gallery patch broke swipe on mobile.';
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true }));`);
  const preview = (await messages()).find(({ cmd }) => cmd === 'preview');
  assert.ok(preview);
  await send({ type: 'preview', ...buildPreview(ctx, preview.draft) });
  await action(commentAnchor, "el.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));");
  await click('[data-ce="comment"]');
  await action('#ce-comment-text', 'el.value = "Clarify that the retry check uses replayed webhook events.";');
  await capture(1.6, '05-comment');
  await click('[data-ce="saveComment"]');
  await capture(1.3, '06-apply-with-sonnet');
  await click('#ce-btn-apply');
  const ask = (await messages()).find(({ cmd }) => cmd === 'ask');
  assert.equal(ask.comments.length, 1);
  await capture(0.6);
  const nextMonth = [ask.draft.monthly.nextMonth[0], 'Test retries by replaying webhook events.'];
  const revised = parseRevision(JSON.stringify({ monthly: { nextMonth } }), { scope: 'report', draft: ask.draft });
  assert.deepEqual(revised.changed, ['overview.nextMonth.1']);
  await send({ type: 'askResult', ...revised, ...buildPreview(ctx, revised.draft) });
  const overlaps = await evaluate(`(() => {
    const hover = document.getElementById('ce-hover');
    return !hover.hidden && hover.getBoundingClientRect().top < document.getElementById('ce-bar-host').getBoundingClientRect().bottom;
  })()`);
  assert.equal(overlaps, false, 'Hover toolbar overlaps the sticky edit bar');
  await capture(1.8, '07-comment-applied');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', frameFile('%04d'),
    '-vf', 'split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', output],
  { stdio: 'inherit', windowsHide: true });
  console.log(`Wrote report.gif with ${frame} frames and seven review stills.`);
}

async function main() {
  const executable = findBrowser({ which: (name) => {
    try { return execFileSync('which', [name], { encoding: 'utf8' }).trim(); } catch { return null; }
  } });
  if (!executable) throw new Error('Chrome or Edge was not found.');
  await fs.mkdir(stills, { recursive: true });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'report-gif-'));
  const profile = path.join(dir, 'profile');
  const child = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let browser;
  try {
    browser = await connect(profile);
    await record(browser, dir);
    await Promise.race([browser.call('Browser.close'), delay(1000)]);
  } finally {
    browser?.socket.close();
    if (child.exitCode === null) child.kill();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
