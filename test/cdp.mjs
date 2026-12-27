// Minimal Chrome DevTools Protocol client for Edge/Chrome headless (no npm deps).
// Node 22+ (global WebSocket + fetch).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
export function findBrowser() {
  for (const p of EDGE_PATHS) if (existsSync(p)) return p;
  throw new Error('No Chromium-based browser found');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export { sleep };

export async function launch({ port = 9377, width = 1440, height = 900, downloadDir = null } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'csvreader-edge-'));
  const proc = spawn(findBrowser(), [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--hide-scrollbars',
    '--remote-allow-origins=*', `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`, `--window-size=${width},${height}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  let page = null;
  for (let i = 0; i < 120 && !page; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (r.ok) {
        const list = await r.json();
        page = list.find((t) => t.type === 'page');
      }
    } catch { /* not up yet */ }
    if (!page) await sleep(150);
  }
  if (!page) throw new Error('DevTools endpoint not reachable. stderr: ' + stderr.slice(0, 800));

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = (e) => rej(new Error('ws error')); });
  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  const errors = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (!p) return;
      if (msg.error) p.reject(new Error(msg.error.message + ' ' + (msg.error.data || '')));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push('EXCEPTION: ' + (d.exception && d.exception.description || d.text));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push('CONSOLE.ERROR: ' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push('LOG.ERROR: ' + msg.params.entry.text);
    }
    const arr = listeners.get(msg.method);
    if (arr) arr.slice().forEach((fn) => fn(msg.params));
  };

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(method).push(fn);
    return () => { const a = listeners.get(method); const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); };
  };
  const once = (method, timeout = 15000) => new Promise((resolve, reject) => {
    const off = on(method, (p) => { clearTimeout(t); off(); resolve(p); });
    const t = setTimeout(() => { off(); reject(new Error('timeout waiting for ' + method)); }, timeout);
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  if (downloadDir) {
    try { await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true }); }
    catch { try { await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir }); } catch { /* ignore */ } }
  }

  async function evalJs(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('eval failed: ' + (d.exception && d.exception.description || d.text) + '\n  expr: ' + expression.slice(0, 300));
    }
    return r.result.value;
  }

  async function navigate(url) {
    const loaded = once('Page.loadEventFired');
    await send('Page.navigate', { url });
    await loaded;
    await sleep(120);
  }

  async function reload() {
    const loaded = once('Page.loadEventFired');
    await send('Page.reload', { ignoreCache: true });
    await loaded;
    await sleep(160);
  }

  // 在后续每个新文档的脚本执行前注入（模拟 Tauri 的 withGlobalTauri 注入）
  async function addInitScript(source) {
    await send('Page.addScriptToEvaluateOnNewDocument', { source });
  }

  async function waitFor(expression, timeout = 8000, interval = 60) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { if (await evalJs('!!(' + expression + ')')) return true; } catch { /* keep polling */ }
      await sleep(interval);
    }
    throw new Error('waitFor timeout: ' + expression);
  }

  async function screenshot(file) {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(file, Buffer.from(r.data, 'base64'));
  }

  async function center(selector) {
    const rect = await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({block:'center', inline:'center'}); const r = el.getBoundingClientRect(); return {x: r.left + r.width/2, y: r.top + r.height/2, w: r.width, h: r.height}; })()`);
    if (!rect) throw new Error('element not found: ' + selector);
    return rect;
  }

  const MODS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
  async function mouseClick(selector, { clickCount = 1, modifiers = 0, button = 'left' } = {}) {
    const { x, y } = await center(selector);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
    for (let i = 1; i <= clickCount; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: i, modifiers });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: i, modifiers });
    }
    await sleep(30);
  }
  async function mouseClickXY(x, y, { clickCount = 1, modifiers = 0 } = {}) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
    for (let i = 1; i <= clickCount; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: i, modifiers });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: i, modifiers });
    }
    await sleep(30);
  }

  const KEYS = {
    Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
    Escape: { key: 'Escape', code: 'Escape', vk: 27 },
    Tab: { key: 'Tab', code: 'Tab', vk: 9 },
    Delete: { key: 'Delete', code: 'Delete', vk: 46 },
    Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
    ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
    ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
    ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
    ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
    a: { key: 'a', code: 'KeyA', vk: 65, text: 'a' },
    s: { key: 's', code: 'KeyS', vk: 83, text: 's' },
    y: { key: 'y', code: 'KeyY', vk: 89, text: 'y' },
    z: { key: 'z', code: 'KeyZ', vk: 90, text: 'z' },
  };
  async function press(keyName, { modifiers = 0, text = undefined } = {}) {
    const k = KEYS[keyName] || { key: keyName, code: 'Key' + keyName.toUpperCase(), vk: keyName.toUpperCase().charCodeAt(0), text: keyName };
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    if (text != null || (k.text && !(modifiers & (2 | 4)) && keyName.length === 1)) {
      await send('Input.dispatchKeyEvent', { type: 'char', ...base, text: text != null ? text : k.text });
    }
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(20);
  }
  async function insertText(text) { await send('Input.insertText', { text }); await sleep(20); }

  async function setFileInput(selector, files) {
    const doc = await send('DOM.getDocument', { depth: 1 });
    const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
    await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files });
    await sleep(50);
  }

  async function screenshotClip(file, clip) {
    const r = await send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
    writeFileSync(file, Buffer.from(r.data, 'base64'));
  }

  return {
    send, on, once, evalJs, navigate, reload, addInitScript, waitFor, screenshot, screenshotClip, center, mouseClick, mouseClickXY, press, insertText,
    setFileInput, errors, sleep,
    async close() {
      try { ws.close(); } catch { /* ignore */ }
      try { proc.kill(); } catch { /* ignore */ }
      await sleep(250);
      try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch { /* ignore */ }
    },
  };
}

export function listFiles(dir) {
  try { return readdirSync(dir); } catch { return []; }
}