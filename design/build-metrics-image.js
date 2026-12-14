'use strict';

// Renders one Marketplace artboard from design/marketplace-ads.html into media/marketplace/<name>.png
// (1280x720, device scale factor 2; #cover is 1280x640). Build the synthetic preview first:
//   DEMO=1 node design/build-preview.js && node design/build-metrics-image.js [metrics|cover|report|advice] [out.png]
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { findBrowser } = require('../src/export');

const name = process.argv[2] || 'metrics';
const height = name === 'cover' ? 640 : 720;
const output = path.resolve(process.argv[3] || path.join(__dirname, '..', 'media', 'marketplace', name + '.png'));

async function main() {
  const executable = findBrowser();
  if (!executable) throw new Error('Edge or Chrome is required.');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'cr-board-'));
  const child = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  try {
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      try {
        const port = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
        target = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())).find(({ type }) => type === 'page');
      } catch { await delay(100); }
    }
    if (!target) throw new Error('The browser did not open a capture page.');
    const socket = new WebSocket(target.webSocketDebuggerUrl);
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
    if (process.env.DEBUG_EVAL) { await delay(2500); console.log(JSON.stringify((await call('Runtime.evaluate', { expression: process.env.DEBUG_EVAL, returnByValue: true })).result.value)); }
    await delay(2500); // the artboard embeds the demo preview in an iframe
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(output, Buffer.from(data, 'base64'));
    console.log('wrote', output);
    socket.close();
    child.kill();
    process.exit(0);
  } finally {
    child.kill();
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
