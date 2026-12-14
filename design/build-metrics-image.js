'use strict';

// Renders one Marketplace artboard from design/marketplace-ads.html into media/marketplace/<name>.png
// (1280x720, device scale factor 2; #cover is 1280x640). Build the synthetic preview first:
//   DEMO=1 node design/build-preview.js && node design/build-metrics-image.js [dashboard|metrics|cover|report|advice] [out.png]
// The headless browser is always closed: on success, on error and on timeout its whole process tree is killed.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { findBrowser } = require('../src/export');

const name = process.argv[2] || 'dashboard';
const height = name === 'cover' ? 640 : 720;
const output = path.resolve(process.argv[3] || path.join(__dirname, '..', 'media', 'marketplace', name + '.png'));
const TIMEOUT_MS = 60000;

// Edge may hand the page over to a process other than the one spawned, so the tree of `child` is not enough:
// also kill every browser process whose command line names this run's own temporary profile directory.
// Normal browser windows use another profile and are never matched.
function killTree(child, profile) {
  try {
    if (child && child.pid) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 });
      else child.kill('SIGKILL');
    }
    if (!profile) return;
    if (process.platform === 'win32') {
      const ps = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:CR_PROFILE) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
      spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore', windowsHide: true, timeout: 30000, env: { ...process.env, CR_PROFILE: profile } });
    } else spawnSync('pkill', ['-9', '-f', profile], { stdio: 'ignore', timeout: 10000 });
  } catch { /* already gone */ }
}

async function capture(child, profile) {
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    try {
      const port = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
      target = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())).find(({ type }) => type === 'page');
    } catch { await delay(100); }
  }
  if (!target) throw new Error('The browser did not open a capture page.');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    let id = 0;
    const pending = new Map();
    socket.addEventListener('message', ({ data }) => {
      const m = JSON.parse(data), p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    });
    const call = (method, params = {}) => new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 1280, height, deviceScaleFactor: 2, mobile: false });
    await call('Page.navigate', { url: process.env.BOARD_URL || (pathToFileURL(path.join(__dirname, 'marketplace-ads.html')).href + '#' + name) });
    await delay(2500); // the artboard embeds the demo preview in an iframe
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(output, Buffer.from(data, 'base64'));
    console.log('wrote', output);
  } finally {
    try { socket.close(); } catch { /* closed */ }
  }
}

async function main() {
  const executable = findBrowser();
  if (!executable) throw new Error('Edge or Chrome is required.');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'cr-board-'));
  const child = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const timer = setTimeout(() => { killTree(child, profile); console.error('Timed out after ' + TIMEOUT_MS / 1000 + ' s.'); process.exit(1); }, TIMEOUT_MS);
  try {
    await capture(child, profile);
  } finally {
    clearTimeout(timer);
    killTree(child, profile);
    await delay(500);
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
