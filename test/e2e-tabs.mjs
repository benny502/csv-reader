// 多标签页功能 E2E：打开多个文件 / 切换 / 每标签页独立状态与工具栏 / 关闭确认 / 快捷键。
// Usage: node test/e2e-tabs.mjs
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { launch, sleep } from './cdp.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const appUrl = pathToFileURL(join(root, 'CsvReader.html')).href;
const fix = (n) => join(root, 'test', 'fixtures', n);
const outDir = join(root, 'test', 'tmp');
mkdirSync(outDir, { recursive: true });
rmSync(join(outDir, 'shot-tabs.png'), { force: true });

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

const page = await launch({ port: 9412 });
const { evalJs, waitFor } = page;

const getState = () => evalJs('CsvReaderApp.getState()');
const setInput = (sel, value) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const setSelect = (sel, value) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const setCheck = (sel, checked) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.checked = ${checked}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const tabNames = () => evalJs(`[...document.querySelectorAll('#tabList .tab .tab-name')].map(e => e.textContent)`);
const activeTabName = () => evalJs(`(document.querySelector('#tabList .tab.active .tab-name') || {}).textContent || ''`);
const tabIdByName = async (name) => {
  const id = await evalJs(`(() => { const t = CsvReaderApp.getState().tabs.find(t => t.name === ${JSON.stringify(name)}); return t ? t.id : 0; })()`);
  assert.ok(id, 'tab not found: ' + name);
  return id;
};
const clickTab = (id) => evalJs(`document.querySelector('#tabList .tab[data-tab="${id}"]').click()`);
const clickClose = (id) => evalJs(`document.querySelector('#tabList .tab[data-tab="${id}"] .tab-close').click()`);
const loadText = (name, text) => evalJs(`(async () => { await CsvReaderApp.loadText(${JSON.stringify(name)}, ${JSON.stringify(text)}); return CsvReaderApp.getState().fileName; })()`);
const waitIdle = () => waitFor(`document.getElementById('busy').hidden`, 10000);
// 浏览器会抢占 Ctrl+T / Ctrl+W / Ctrl+Tab，这里用真实 KeyboardEvent 验证应用的快捷键处理；
// 桌面壳（Tauri）里这些组合键由页面直接接收。
const keydown = (key, { ctrl = false, shift = false } = {}) => evalJs(`(() => {
  const ev = new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, ctrlKey: ${!!ctrl}, shiftKey: ${!!shift}, bubbles: true, cancelable: true });
  document.dispatchEvent(ev);
  return ev.defaultPrevented;
})()`);

await page.navigate(appUrl);

/* ------------------------------------------------------------------ */
await step('initial: tab bar hidden, no tabs', async () => {
  let s = await getState();
  assert.deepEqual(s.tabs, []);
  assert.equal(s.activeTabId, 0);
  assert.equal(await evalJs(`document.getElementById('tabbar').hidden`), true);
  assert.equal(await evalJs(`document.querySelectorAll('#tabList .tab').length`), 0);
  assert.equal(await evalJs(`!!document.getElementById('btnNewTab')`), true);
  assert.equal(await evalJs(`document.getElementById('empty').hidden`), false);
});

/* ------------------------------------------------------------------ */
await step('open first file → first tab appears and is active', async () => {
  await page.setFileInput('#fileInput', [fix('sample.csv')]);
  await waitFor(`CsvReaderApp.getState().loaded && CsvReaderApp.getState().fileName === 'sample.csv'`, 8000);
  await waitIdle();
  const s = await getState();
  assert.equal(s.tabs.length, 1);
  assert.equal(s.tabs[0].name, 'sample.csv');
  assert.equal(s.tabs[0].active, true);
  assert.equal(await evalJs(`document.getElementById('tabbar').hidden`), false);
  assert.equal(await evalJs(`document.querySelectorAll('#tabList .tab').length`), 1);
  assert.equal(await activeTabName(), 'sample.csv');
  assert.equal(await evalJs(`document.querySelector('#tabList .tab.active').classList.contains('is-dirty')`), false);

  // 在当前标签页上建立可识别的视图状态：按“分数”排序 + 搜索“北京”
  const c = await evalJs(`(() => [...document.querySelectorAll('#thead th.colhead')].findIndex(th => th.querySelector('.th-name').textContent === '分数'))()`);
  await page.mouseClick(`#thead th.colhead[data-c="${c}"] .th-name`);
  await sleep(80);
  await setInput('#searchInput', '北京');
  await sleep(320);
  const s2 = await getState();
  assert.deepEqual(s2.sortSpec, [{ col: c, dir: 'asc' }]);
  assert.equal(s2.globalQuery, '北京');
  assert.equal(s2.total, 2);
});

/* ------------------------------------------------------------------ */
await step('opening another file creates a second tab with independent view state', async () => {
  await loadText('second.csv', 'name,val\nalpha,1\nbeta,2\n');
  await waitIdle();
  let s = await getState();
  assert.equal(s.fileName, 'second.csv');
  assert.equal(s.tabs.length, 2);
  assert.deepEqual(await tabNames(), ['sample.csv', 'second.csv']);
  assert.equal(await activeTabName(), 'second.csv');
  // 新标签页是干净的：无排序 / 无搜索
  assert.deepEqual(s.sortSpec, []);
  assert.equal(s.globalQuery, '');
  assert.equal(s.total, 2);
  assert.equal(await evalJs(`document.getElementById('searchInput').value`), '');
  assert.equal(await evalJs(`document.getElementById('searchClear').hidden`), true);
  assert.equal(await evalJs(`document.querySelectorAll('#thead th.colhead.sorted').length`), 0);

  // 切回第一个标签页：排序与搜索原样恢复
  const id1 = await tabIdByName('sample.csv');
  await clickTab(id1);
  await sleep(80);
  s = await getState();
  assert.equal(s.fileName, 'sample.csv');
  assert.equal(s.total, 2);
  assert.equal(s.globalQuery, '北京');
  assert.equal(s.sortSpec.length, 1);
  assert.equal(await evalJs(`document.getElementById('searchInput').value`), '北京');
  assert.equal(await evalJs(`document.getElementById('searchClear').hidden`), false);
  assert.equal(await evalJs(`document.querySelector('#thead th.colhead.sorted') !== null`), true);
  assert.equal(await evalJs(`document.title.startsWith('sample.csv — ')`), true);
  await page.screenshot(join(outDir, 'shot-tabs.png'));
});

/* ------------------------------------------------------------------ */
await step('per-tab delimiter / encoding / auto-detect label are restored on switch', async () => {
  await page.setFileInput('#fileInput', [fix('sample_gbk.csv')]);
  await waitFor(`CsvReaderApp.getState().loaded && CsvReaderApp.getState().fileName === 'sample_gbk.csv'`, 8000);
  await waitIdle();
  let s = await getState();
  assert.equal(s.tabs.length, 3);
  assert.equal(s.delimiter, ';');
  assert.equal(s.loadedEncoding, 'gb18030');
  assert.equal(await evalJs(`document.getElementById('delimSelect').value`), 'auto');
  assert.match(await evalJs(`document.getElementById('delimSelect').options[0].textContent`), /分号/);
  assert.match(await evalJs(`document.getElementById('fileInfo').textContent`), /GB18030/);

  // 切到 second.csv：自动检测标签应显示它自己的逗号，而不是上一个标签页的分号
  await clickTab(await tabIdByName('second.csv'));
  await sleep(80);
  const secondLabel = await evalJs(`document.getElementById('delimSelect').options[0].textContent`);
  assert.match(secondLabel, /逗号/);
  assert.doesNotMatch(secondLabel, /分号/);
  assert.equal(await evalJs(`document.getElementById('delimSelect').value`), 'auto');
  assert.equal(await evalJs(`document.getElementById('encodingSelect').value`), 'utf-8'); // 粘贴/测试文本按 UTF-8 载入
  assert.match(await evalJs(`document.getElementById('fileInfo').textContent`), /second\.csv/);
  assert.match(await evalJs(`document.getElementById('fileInfo').textContent`), /逗号/);

  // 切回 sample_gbk.csv：分号标签与 GB18030 信息恢复
  await clickTab(await tabIdByName('sample_gbk.csv'));
  await sleep(80);
  assert.equal(await evalJs(`document.getElementById('encodingSelect').value`), 'auto');
  assert.match(await evalJs(`document.getElementById('delimSelect').options[0].textContent`), /分号/);
  assert.match(await evalJs(`document.getElementById('fileInfo').textContent`), /GB18030/);
  assert.match(await evalJs(`document.getElementById('fileInfo').textContent`), /分号/);
});

/* ------------------------------------------------------------------ */
await step('dirty state, undo stack and title are per-tab', async () => {
  const secondId = await tabIdByName('second.csv');
  const sampleId = await tabIdByName('sample.csv');
  await clickTab(secondId);
  await sleep(60);

  const sel = '#tbody td.cell[data-r="1"][data-c="1"]';
  const { x, y } = await page.center(sel);
  await page.mouseClickXY(x, y, { clickCount: 2 });
  await sleep(60);
  await evalJs(`document.querySelector('.cell-editor').value = '10'`);
  await page.press('Enter');
  await sleep(80);
  let s = await getState();
  assert.equal(s.rows[1][1], '10');
  assert.equal(s.dirty, true);
  assert.equal(await evalJs(`document.querySelector('#tabList .tab[data-tab="${secondId}"]').classList.contains('is-dirty')`), true);
  assert.equal(await evalJs(`document.querySelector('#tabList .tab[data-tab="${sampleId}"]').classList.contains('is-dirty')`), false);
  assert.equal(await evalJs(`document.title.startsWith('● second.csv — ')`), true);
  assert.equal(await evalJs(`document.getElementById('dirtyBadge').hidden`), false);

  // 切到未修改的 sample.csv：标题/未保存徽标跟随当前标签页，但 dirty 圆点仍留在 second.csv 上
  await clickTab(sampleId);
  await sleep(80);
  s = await getState();
  assert.equal(s.dirty, false);
  assert.equal(await evalJs(`document.title.startsWith('sample.csv — ')`), true);
  assert.equal(await evalJs(`document.getElementById('dirtyBadge').hidden`), true);
  assert.equal(await evalJs(`document.querySelector('#tabList .tab[data-tab="${secondId}"]').classList.contains('is-dirty')`), true);

  // 切回 second.csv：编辑与撤销栈都还在
  await clickTab(secondId);
  await sleep(60);
  s = await getState();
  assert.equal(s.rows[1][1], '10');
  assert.equal(s.dirty, true);
  assert.equal(await evalJs(`document.getElementById('btnUndo').disabled`), false);
  await page.mouseClick('#btnUndo');
  await sleep(60);
  s = await getState();
  assert.equal(s.rows[1][1], '1');
  assert.equal(s.dirty, true);
});

/* ------------------------------------------------------------------ */
await step('pending search debounce is flushed to the tab being left', async () => {
  const secondId = await tabIdByName('second.csv');
  const sampleId = await tabIdByName('sample.csv');
  // 在输入后 150ms 防抖触发前立即切换标签页
  await evalJs(`(() => {
    const el = document.getElementById('searchInput');
    el.value = 'alpha';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    CsvReaderApp.switchTab(${sampleId});
  })()`);
  await sleep(260);
  let s = await getState();
  assert.equal(s.fileName, 'sample.csv');
  assert.equal(s.globalQuery, '北京');
  assert.equal(s.total, 2);

  await clickTab(secondId);
  await sleep(80);
  s = await getState();
  assert.equal(s.fileName, 'second.csv');
  assert.equal(s.globalQuery, 'alpha');
  assert.equal(s.total, 1);
  assert.equal(await evalJs(`document.getElementById('searchInput').value`), 'alpha');
  assert.equal(await evalJs(`document.body.textContent.indexOf('alpha') !== -1`), true);
});

/* ------------------------------------------------------------------ */
await step('new-tab button / Ctrl+T open paste modal and create a dirty untitled tab', async () => {
  const before = (await getState()).tabs.length;
  await page.mouseClick('#btnNewTab');
  await sleep(60);
  assert.equal(await evalJs(`document.getElementById('modalNew').hidden`), false);
  await page.mouseClick('#modalCancel');
  await sleep(40);
  assert.equal((await getState()).tabs.length, before);

  await page.mouseClick('#btnNewTab');
  await sleep(60);
  await evalJs(`document.getElementById('pasteArea').value = 'k,v\\n1,2\\n'`);
  await page.mouseClick('#modalOk');
  await waitFor(`document.getElementById('busy').hidden && CsvReaderApp.getState().fileName === '未命名.csv' && CsvReaderApp.getState().total === 1`, 8000);
  let s = await getState();
  assert.equal(s.tabs.length, before + 1);
  assert.equal(s.dirty, true);
  assert.equal(await activeTabName(), '未命名.csv');
  assert.equal(await evalJs(`document.querySelector('#tabList .tab.active').classList.contains('is-dirty')`), true);

  // Ctrl+T 打开新建弹窗，Esc 关闭
  assert.equal(await keydown('t', { ctrl: true }), true);
  await sleep(60);
  assert.equal(await evalJs(`document.getElementById('modalNew').hidden`), false);
  await page.press('Escape');
  await sleep(40);
  assert.equal(await evalJs(`document.getElementById('modalNew').hidden`), true);
  assert.equal((await getState()).tabs.length, before + 1);
});

/* ------------------------------------------------------------------ */
await step('close tab: clean closes without confirm; dirty requires confirm; neighbor activates', async () => {
  await evalJs(`window.__confirmCalls = 0; window.confirm = () => { window.__confirmCalls++; return false; }`);
  const sampleId = await tabIdByName('sample.csv');
  const secondId = await tabIdByName('second.csv');
  const gbkId = await tabIdByName('sample_gbk.csv');
  const untitledId = await tabIdByName('未命名.csv');

  // 关闭未修改的非当前标签页：不弹确认
  await clickClose(sampleId);
  await sleep(60);
  let s = await getState();
  assert.equal(s.tabs.length, 3);
  assert.equal(await evalJs(`window.__confirmCalls`), 0);
  assert.deepEqual(await tabNames(), ['second.csv', 'sample_gbk.csv', '未命名.csv']);
  assert.equal(await activeTabName(), '未命名.csv');

  // 关闭未保存的当前标签页：confirm 返回 false → 保留
  await clickClose(untitledId);
  await sleep(60);
  s = await getState();
  assert.equal(s.tabs.length, 3);
  assert.equal(await evalJs(`window.__confirmCalls`), 1);
  assert.equal(await activeTabName(), '未命名.csv');
  assert.equal(s.dirty, true);

  // confirm 返回 true → 关闭，并激活左侧相邻标签页
  await evalJs(`window.confirm = () => true`);
  await clickClose(untitledId);
  await sleep(80);
  s = await getState();
  assert.equal(s.tabs.length, 2);
  assert.equal(s.fileName, 'sample_gbk.csv');
  assert.equal(await activeTabName(), 'sample_gbk.csv');
  assert.equal(await evalJs(`document.getElementById('dirtyBadge').hidden`), true); // 当前标签页未修改
  assert.match(await evalJs(`document.getElementById('delimSelect').options[0].textContent`), /分号/);
  assert.equal(await evalJs(`document.querySelector('#tabList .tab[data-tab="${secondId}"]').classList.contains('is-dirty')`), true);

  // 中键关闭未修改标签页 sample_gbk.csv → 只剩 dirty 的 second.csv 并成为当前标签页
  await page.mouseClick(`#tabList .tab[data-tab="${gbkId}"]`, { button: 'middle' });
  await sleep(80);
  s = await getState();
  assert.equal(s.tabs.length, 1);
  assert.equal(s.fileName, 'second.csv');
  assert.equal(s.dirty, true);
  assert.equal(await evalJs(`document.title.startsWith('● second.csv — ')`), true);
  assert.equal(await evalJs(`document.getElementById('searchInput').value`), 'alpha');

  // Ctrl+W 关闭最后一个标签页 → 回到空状态
  assert.equal(await keydown('w', { ctrl: true }), true);
  await sleep(100);
  s = await getState();
  assert.equal(s.tabs.length, 0);
  assert.equal(s.loaded, false);
  assert.equal(s.activeTabId, 0);
  assert.equal(await evalJs(`document.getElementById('tabbar').hidden`), true);
  assert.equal(await evalJs(`document.getElementById('empty').hidden`), false);
  assert.equal(await evalJs(`document.getElementById('grid').hidden`), true);
  assert.equal(await evalJs(`document.getElementById('btnSave').disabled`), true);
  assert.equal(await evalJs(`document.getElementById('dirtyBadge').hidden`), true);
  assert.equal(await evalJs(`document.title`), 'CSV Reader — 轻量 CSV 编辑器');
  await waitIdle();
});

/* ------------------------------------------------------------------ */
await step('Ctrl+Tab cycles tabs; closing active middle tab activates right neighbor; closing all restores empty state', async () => {
  await loadText('a.csv', 'a,b\n1,2\n');
  await loadText('b.csv', 'a,b\n3,4\n');
  await loadText('c.csv', 'a,b\n5,6\n');
  await waitIdle();
  assert.deepEqual(await tabNames(), ['a.csv', 'b.csv', 'c.csv']);
  assert.equal(await activeTabName(), 'c.csv');

  // Ctrl+Tab：c → a（回绕）；Ctrl+Shift+Tab：a → c
  assert.equal(await keydown('Tab', { ctrl: true }), true);
  await sleep(60);
  assert.equal(await activeTabName(), 'a.csv');
  assert.equal(await keydown('Tab', { ctrl: true, shift: true }), true);
  await sleep(60);
  assert.equal(await activeTabName(), 'c.csv');

  // 激活中间的 b.csv 并关闭 → 激活右侧 c.csv
  const bId = await tabIdByName('b.csv');
  await clickTab(bId);
  await sleep(60);
  assert.equal(await activeTabName(), 'b.csv');
  await clickClose(bId);
  await sleep(60);
  assert.equal(await activeTabName(), 'c.csv');
  assert.deepEqual(await tabNames(), ['a.csv', 'c.csv']);

  // 关闭最后一个 c.csv → 激活左侧 a.csv
  const cId = await tabIdByName('c.csv');
  await clickClose(cId);
  await sleep(60);
  assert.equal(await activeTabName(), 'a.csv');

  // 关闭最后一个标签页（干净，不弹确认）→ 空状态
  await clickClose(await tabIdByName('a.csv'));
  await sleep(80);
  const s = await getState();
  assert.equal(s.tabs.length, 0);
  assert.equal(await evalJs(`document.getElementById('tabbar').hidden`), true);
  assert.equal(await evalJs(`document.getElementById('empty').hidden`), false);
  assert.equal(await evalJs(`document.title`), 'CSV Reader — 轻量 CSV 编辑器');
});

/* ------------------------------------------------------------------ */
await step('hasHeader and pageSize defaults follow the active tab; existing tabs keep their own settings', async () => {
  await loadText('h1.csv', 'a,b\n1,2\n');
  await waitIdle();
  await setCheck('#hasHeader', false);
  await sleep(60);
  let s = await getState();
  assert.equal(s.hasHeader, false);
  assert.equal(s.total, 2);
  assert.deepEqual(await evalJs(`[...document.querySelectorAll('#thead th.colhead .th-name')].map(e => e.textContent)`), ['A', 'B']);

  // 新标签页继承当前标签页的表头开关与每页行数
  await setSelect('#pageSize', '50');
  await sleep(50);
  await loadText('h2.csv', 'x,y\n3,4\n5,6\n');
  await waitIdle();
  s = await getState();
  assert.equal(s.hasHeader, false);
  assert.equal(s.pageSize, 50);
  assert.equal(s.total, 3);
  assert.equal(await evalJs(`document.getElementById('hasHeader').checked`), false);
  assert.equal(await evalJs(`document.getElementById('pageSize').value`), '50');

  // h2.csv 继承 h1.csv 的每页行数 50；在 h2.csv 上改成 100 后，h1.csv 仍保持 50
  assert.equal(await evalJs(`document.getElementById('pageSize').value`), '50');
  await setSelect('#pageSize', '100');
  await sleep(50);
  await clickTab(await tabIdByName('h1.csv'));
  await sleep(60);
  s = await getState();
  assert.equal(s.hasHeader, false);
  assert.equal(s.pageSize, 50);
  assert.equal(s.total, 2);
  assert.equal(await evalJs(`document.getElementById('hasHeader').checked`), false);
  assert.equal(await evalJs(`document.getElementById('pageSize').value`), '50');

  // 在 h1.csv 上打开表头不影响 h2.csv
  await setCheck('#hasHeader', true);
  await sleep(60);
  assert.equal((await getState()).total, 1);
  await clickTab(await tabIdByName('h2.csv'));
  await sleep(60);
  s = await getState();
  assert.equal(s.hasHeader, false);
  assert.equal(s.pageSize, 100);
  assert.equal(s.total, 3);
  assert.equal(await evalJs(`document.getElementById('pageSize').value`), '100');
  assert.equal(await evalJs(`document.getElementById('hasHeader').checked`), false);
});

/* ------------------------------------------------------------------ */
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