// 桌面壳（Tauri）适配层 E2E：在 headless Edge 里注入模拟的 window.__TAURI__，
// 走真实 CsvReader.html 的 DesktopHost 分支，校验 打开 / 保存 / 另存为 / 事件 / 脏标记 / 兜底写入。
// Usage: node test/e2e-desktop.mjs
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { launch, sleep } from './cdp.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const appUrl = pathToFileURL(join(root, 'CsvReader.html')).href;

const MOCK_PRELUDE = `
(() => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const mock = {
    calls: [],
    files: {},            // 路径 -> 文本（UTF-8）
    writes: [],           // { path, text } 按写入顺序
    pendingOpen: null,
    pickOpen: null,
    pickSave: null,
    failRawWrite: false,
    dirty: false,
    title: '',
    listeners: [],
  };
  window.__mock = mock;
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        mock.calls.push({ cmd, args: cmd === 'host_write_file' ? '[raw]' : args });
        switch (cmd) {
          case 'host_take_pending_open': { const p = mock.pendingOpen; mock.pendingOpen = null; return p; }
          case 'host_pick_open_file': return mock.pickOpen;
          case 'host_read_file': {
            if (!Object.prototype.hasOwnProperty.call(mock.files, args.path)) throw '读取文件失败：系统找不到指定的文件 (' + args.path + ')';
            return enc.encode(mock.files[args.path]).buffer;
          }
          case 'host_pick_save_file': return mock.pickSave;
          case 'host_write_file': {
            if (mock.failRawWrite) throw 'invalid args \`request\` for command \`host_write_file\`: invalid type: sequence';
            const u8 = args;
            const len = new DataView(u8.buffer, u8.byteOffset, 4).getUint32(0, true);
            const path = dec.decode(u8.subarray(4, 4 + len));
            const data = u8.subarray(4 + len);
            const text = dec.decode(data);
            mock.writes.push({ path, text, mode: 'raw' });
            mock.files[path] = text;
            return null;
          }
          case 'host_write_file_b64': {
            const bytes = b64ToBytes(args.data);
            const text = dec.decode(bytes);
            mock.writes.push({ path: args.path, text, mode: 'b64' });
            mock.files[args.path] = text;
            return null;
          }
          case 'host_set_dirty': mock.dirty = args.dirty; return null;
          case 'host_set_title': mock.title = args.title; return null;
          default: throw 'unknown command: ' + cmd;
        }
      },
    },
    event: {
      listen: async (name, cb) => {
        const entry = { name, cb };
        mock.listeners.push(entry);
        return () => { const i = mock.listeners.indexOf(entry); if (i >= 0) mock.listeners.splice(i, 1); };
      },
    },
  };
})();
`;

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log('  ok  ' + name);
  } catch (e) {
    results.push({ name, ok: false, err: e });
    console.log('FAIL  ' + name + '\n      ' + (e && e.message || e).toString().split('\n').slice(0, 16).join('\n      '));
  }
}

const page = await launch({ port: 9413 });
const { evalJs, waitFor, reload, addInitScript } = page;
await addInitScript(MOCK_PRELUDE);
await page.navigate(appUrl);

const getState = () => evalJs('CsvReaderApp.getState()');
const mockInfo = () => evalJs(`({ calls: __mock.calls.length, dirty: __mock.dirty, title: __mock.title, writes: __mock.writes.slice(), listeners: __mock.listeners.map(l => l.name) })`);
const emitOpen = (path) => evalJs(`(() => { __mock.listeners.filter(l => l.name === 'host://open-path').forEach(l => l.cb({ payload: { path: ${JSON.stringify(path)} } })); })()`);
const seedFiles = (obj) => evalJs(`Object.assign(__mock.files, ${JSON.stringify(obj)})`);
const toasts = () => evalJs(`document.getElementById('toast').textContent`);
const waitLoadedName = (name, timeout = 4000) => waitFor(`(() => { const s = CsvReaderApp.getState(); return s.loaded && s.fileName === ${JSON.stringify(name)}; })()`, timeout);

await step('desktop host detected; event listener registered; empty start', async () => {
  const s = await getState();
  assert.equal(s.isDesktop, true);
  assert.equal(s.hostKind, 'tauri');
  assert.equal(s.loaded, false);
  const m = await mockInfo();
  assert.deepEqual(m.listeners, ['host://open-path']);
});

await step('cold start: pending open path is loaded automatically', async () => {
  await addInitScript(`(() => { __mock.pendingOpen = ${JSON.stringify('C:\\data\\startup.csv')}; __mock.files[${JSON.stringify('C:\\data\\startup.csv')}] = ${JSON.stringify('姓名,分数\n张三,90\n李四,80\n')}; })()`);
  await reload();
  await waitLoadedName('startup.csv');
  const s = await getState();
  assert.equal(s.total, 2);
  assert.equal(s.filePath, 'C:\\data\\startup.csv');
  assert.equal(s.dirty, false);
  const m = await mockInfo();
  assert.equal(m.title, 'startup.csv — CSV Reader');
  assert.equal(m.dirty, false);
});

await step('open via native dialog path (host_pick_open_file → host_read_file)', async () => {
  await evalJs(`(() => { __mock.pickOpen = ${JSON.stringify('C:\\data\\picked.csv')}; __mock.files[${JSON.stringify('C:\\data\\picked.csv')}] = ${JSON.stringify('a,b\n1,2\n3,4\n')}; })()`);
  await page.mouseClick('#btnOpen');
  await waitLoadedName('picked.csv');
  const s = await getState();
  assert.equal(s.total, 2);
  assert.equal(s.filePath, 'C:\\data\\picked.csv');
  assert.equal(s.colCount, 2);
  // 取消对话框：状态不变
  await evalJs(`__mock.pickOpen = null`);
  await page.mouseClick('#btnOpen');
  await sleep(150);
  const s2 = await getState();
  assert.equal(s2.fileName, 'picked.csv');
  assert.equal(s2.filePath, 'C:\\data\\picked.csv');
});

await step('edit → dirty reported to host and window title updated', async () => {
  const sel = '#tbody td.cell[data-r="1"][data-c="1"]';
  const { x, y } = await page.center(sel);
  await page.mouseClickXY(x, y, { clickCount: 2 });
  await sleep(80);
  assert.equal(await evalJs(`!!document.querySelector('.cell-editor')`), true);
  await evalJs(`document.querySelector('.cell-editor').value = '100'`);
  await page.press('Enter');
  await sleep(80);
  const s = await getState();
  assert.equal(s.rows[1][1], '100');
  assert.equal(s.dirty, true);
  const m = await mockInfo();
  assert.equal(m.dirty, true);
  assert.equal(m.title, '● picked.csv — CSV Reader');
});

await step('Ctrl+S writes raw binary payload to original path; raw payload format ok', async () => {
  await page.press('s', { modifiers: 2 });
  await waitFor(`__mock.writes.length === 1`);
  const w = await evalJs(`__mock.writes[0]`);
  assert.equal(w.path, 'C:\\data\\picked.csv');
  assert.equal(w.mode, 'raw');
  assert.equal(w.text, 'a,b\n1,100\n3,4\n');
  const s = await getState();
  assert.equal(s.dirty, false);
  const m = await mockInfo();
  assert.equal(m.dirty, false);
  assert.equal(m.title, 'picked.csv — CSV Reader');
  // rawBuffer 同步：再次保存应仍是同一内容
  assert.equal(await evalJs(`CsvReaderApp.serialize()`), 'a,b\n1,100\n3,4\n');
});

await step('Save As: native save dialog → path switches; cancel keeps state', async () => {
  await evalJs(`__mock.pickSave = null`);
  await page.mouseClick('#btnSaveAs');
  await sleep(150);
  let s = await getState();
  assert.equal(s.filePath, 'C:\\data\\picked.csv');
  assert.equal(await evalJs(`__mock.writes.length`), 1);

  await evalJs(`__mock.pickSave = ${JSON.stringify('C:\\data\\saved-as.csv')}`);
  await page.mouseClick('#btnSaveAs');
  await waitFor(`__mock.writes.length === 2`);
  s = await getState();
  assert.equal(s.filePath, 'C:\\data\\saved-as.csv');
  assert.equal(s.fileName, 'saved-as.csv');
  assert.equal(s.dirty, false);
  assert.equal(await evalJs(`__mock.writes[1].path`), 'C:\\data\\saved-as.csv');
  assert.equal((await mockInfo()).title, 'saved-as.csv — CSV Reader');
});

await step('host://open-path event opens a new tab; existing dirty tab is preserved', async () => {
  await seedFiles({ 'C:\\data\\drop.csv': 'x,y\n7,8\n' });
  await emitOpen('C:\\data\\drop.csv');
  await waitLoadedName('drop.csv');
  let s = await getState();
  assert.equal(s.total, 1);
  assert.equal(s.filePath, 'C:\\data\\drop.csv');
  const tabsBefore = s.tabs.length;
  assert.ok(tabsBefore >= 3);
  const dropTabId = s.activeTabId;

  // 制造脏状态
  const { x, y } = await page.center('#tbody td.cell[data-r="1"][data-c="1"]');
  await page.mouseClickXY(x, y, { clickCount: 2 });
  await sleep(80);
  await evalJs(`document.querySelector('.cell-editor').value = '777'`);
  await page.press('Enter');
  await sleep(80);
  assert.equal((await getState()).dirty, true);
  assert.equal((await mockInfo()).dirty, true);

  // 再次收到打开事件：不弹确认、不丢旧标签页，在新标签页打开
  await emitOpen('C:\\data\\picked.csv');
  await waitLoadedName('picked.csv');
  s = await getState();
  assert.equal(s.filePath, 'C:\\data\\picked.csv');
  assert.equal(s.dirty, false);
  assert.equal(s.tabs.length, tabsBefore + 1);
  assert.equal((await mockInfo()).dirty, true); // 旧标签页仍未保存 → 宿主仍标记 dirty

  // 切回 drop.csv 标签：未保存的编辑仍在
  await evalJs(`document.querySelector('.tab[data-tab="${dropTabId}"]').click()`);
  await sleep(80);
  s = await getState();
  assert.equal(s.fileName, 'drop.csv');
  assert.equal(s.dirty, true);
  assert.equal(s.rows[1][1], '777');
  assert.equal((await mockInfo()).title, '● drop.csv — CSV Reader');

  // 再次打开已打开的同一路径（未修改）→ 复用已有标签页而不是重复打开
  await emitOpen('C:\\data\\picked.csv');
  await waitLoadedName('picked.csv');
  s = await getState();
  assert.equal(s.tabs.length, tabsBefore + 1);
});

await step('read error surfaces toast and keeps current document', async () => {
  await emitOpen('C:\\data\\missing.csv');
  await waitFor(`document.getElementById('toast').textContent.indexOf('打开失败') !== -1`);
  const t = await toasts();
  assert.match(t, /打开失败/);
  assert.match(t, /missing\.csv/);
  const s = await getState();
  assert.equal(s.fileName, 'picked.csv');
  assert.equal(s.loaded, true);
});

await step('pasted/new content has no path → Ctrl+S triggers Save As and adopts path', async () => {
  await page.mouseClick('#btnNew');
  await sleep(60);
  await evalJs(`document.getElementById('pasteArea').value = 'k\\tv\\na\\t1\\nb\\t2\\n'`);
  await page.mouseClick('#modalOk');
  await waitFor(`CsvReaderApp.getState().loaded && CsvReaderApp.getState().fileName === '未命名.csv'`);
  let s = await getState();
  assert.equal(s.filePath, '');
  assert.equal(s.dirty, true);
  assert.equal(s.delimiter, '\t');

  const before = await evalJs(`__mock.writes.length`);
  await evalJs(`__mock.pickSave = ${JSON.stringify('C:\\data\\untitled-saved.tsv')}`);
  await page.press('s', { modifiers: 2 });
  await waitFor(`__mock.writes.length === ${before + 1}`);
  s = await getState();
  assert.equal(s.filePath, 'C:\\data\\untitled-saved.tsv');
  assert.equal(s.fileName, 'untitled-saved.tsv');
  assert.equal(s.dirty, false);
  assert.equal(await evalJs(`__mock.writes[${before}].text`), 'k\tv\na\t1\nb\t2\n');
});

await step('fallback: raw write unsupported → base64 command still saves identical bytes', async () => {
  const sel = '#tbody td.cell[data-r="1"][data-c="1"]';
  const { x, y } = await page.center(sel);
  await page.mouseClickXY(x, y, { clickCount: 2 });
  await sleep(80);
  await evalJs(`document.querySelector('.cell-editor').value = '中文值'`);
  await page.press('Enter');
  await sleep(80);
  const before = await evalJs(`__mock.writes.length`);
  await evalJs(`__mock.failRawWrite = true`);
  await page.press('s', { modifiers: 2 });
  await waitFor(`__mock.writes.length === ${before + 1}`);
  const w = await evalJs(`__mock.writes[${before}]`);
  assert.equal(w.mode, 'b64');
  assert.equal(w.path, 'C:\\data\\untitled-saved.tsv');
  assert.equal(w.text, 'k\tv\na\t中文值\nb\t2\n');
  assert.equal((await getState()).dirty, false);
});

await step('no console errors or uncaught exceptions', async () => {
  assert.deepEqual(page.errors, []);
});

await page.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) {
  for (const f of failed) console.error('\n' + f.name + ':\n', f.err);
  process.exit(1);
}