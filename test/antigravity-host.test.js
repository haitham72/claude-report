'use strict';

// Host-level tests for the Antigravity live quota: the sidebar state always
// carries the latest reading, and the poller writes through lastState so later
// posts that reuse it do not clear the gauges. Uses synthetic fixtures only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

let pollResult = { state: 'not-found' };

function loadExtension(home) {
  const file = require.resolve('../extension');
  delete require.cache[file];
  const load = Module._load;
  const previousHome = process.env.CLAUDE_REPORT_HOME;
  const previousConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_REPORT_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  const vscode = {
    workspace: { getConfiguration: () => ({ get: () => undefined }), workspaceFolders: undefined },
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      registerWebviewViewProvider: (_, value) => { vscode._provider = value; },
      showErrorMessage() {}, showInformationMessage() {}, showWarningMessage() {}
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
    env: { appName: 'Visual Studio Code', clipboard: { writeText: async () => {} } }
  };
  Module._load = function (name, parent, ...rest) {
    if (parent?.filename === file && Object.hasOwn(inputs, name)) return inputs[name];
    return load.call(this, name, parent, ...rest);
  };
  const inputs = {
    vscode,
    './src/plan-usage': { getUsage: (cb) => cb(null, 'disabled', { route: 'disabled' }), lastUsageRoute: () => 'disabled' },
    './src/antigravity-quota': { ...require('../src/antigravity-quota'), pollQuota: async () => pollResult }
  };
  try {
    const ext = require(file);
    ext.activate({ subscriptions: [], extensionPath: home });
    return { ext, provider: vscode._provider };
  } finally {
    Module._load = load;
    if (previousHome === undefined) delete process.env.CLAUDE_REPORT_HOME;
    else process.env.CLAUDE_REPORT_HOME = previousHome;
    if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previousConfig;
  }
}

test('state() always carries antigravityLive and refreshAntigravity writes through lastState', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-host-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { provider } = loadExtension(home);
  assert.strictEqual(provider.state().antigravityLive, null);

  pollResult = { state: 'ok', pools: [], models: [], credits: {}, planTier: null };
  const posted = [];
  provider.view = { visible: true, webview: { postMessage: (m) => { posted.push(m); return Promise.resolve(true); } } };
  provider.lastState = provider.state();
  await provider.refreshAntigravity();
  assert.strictEqual(provider.antigravityLive.state, 'ok');
  assert.strictEqual(provider.lastState.antigravityLive.state, 'ok');
  assert.ok(posted.some((m) => m.type === 'state' && m.d.antigravityLive && m.d.antigravityLive.state === 'ok'));

  // A later state() still carries the reading instead of clearing the gauges.
  assert.strictEqual(provider.state().antigravityLive.state, 'ok');
});
