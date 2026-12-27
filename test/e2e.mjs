// End-to-end smoke test for CsvReader.html using Edge headless + CDP.
// Usage: node test/e2e.mjs
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { launch, sleep, listFiles } from './cdp.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const appUrl = pathToFileURL(join(root, 'CsvReader.html')).href;
const fix = (n) => join(root, 'test', 'fixtures', n);
const outDir = join(root, 'test', 'tmp');
const dlDir = join(outDir, 'downloads');
mkdirSync(outDir, { recursive: true });
rmSync(dlDir, { recursive: true, force: true });
mkdirSync(dlDir, { recursive: true });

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

const page = await launch({ port: 9411, downloadDir: dlDir });
const { evalJs, waitFor } = page;

const getState = () => evalJs('CsvReaderApp.getState()');
const setInput = (sel, value) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const setSelect = (sel, value) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const setCheck = (sel, checked) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.checked = ${checked}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const colIndex = (name) => evalJs(`(() => { const ths = [...document.querySelectorAll('#thead th.colhead')]; return ths.findIndex(th => th.querySelector('.th-name').textContent === ${JSON.stringify(name)}); })()`);
const headerNames = () => evalJs(`[...document.querySelectorAll('#thead th.colhead .th-name')].map(e => e.textContent)`);
const bodyTexts = () => evalJs(`[...document.querySelectorAll('#tbody tr')].map(tr => [...tr.querySelectorAll('td.cell')].map(td => td.textContent))`);
const rownums = () => evalJs(`[...document.querySelectorAll('#tbody td.rownum')].map(td => td.textContent)`);
const viewCol = (c) => evalJs(`(() => { const s = CsvReaderApp.getState(); return (s.view || [...Array(s.rows.length - 1).keys()].map(i => i + 1)).map(r => (s.rows[r][${c}] ?? '')); })()`);
const waitIdle = () => waitFor(`document.getElementById('busy').hidden`, 15000);

await page.navigate(appUrl);

/* ------------------------------------------------------------------ */
await step('initial empty state', async () => {
  const ok = await evalJs(`typeof CsvReaderApp === 'object' && !document.getElementById('empty').hidden && document.getElementById('grid').hidden && document.getElementById('btnSave').disabled`);
  assert.equal(ok, true);
  assert.equal(await evalJs('document.title'), 'CSV Reader — 轻量 CSV 编辑器');
});

/* ------------------------------------------------------------------ */
await step('open file via file input (comma CSV)', async () => {
  await page.setFileInput('#fileInput', [fix('sample.csv')]);
  await waitFor('CsvReaderApp.getState().loaded === true', 8000);
  await waitIdle();
  const s = await getState();
  assert.equal(s.fileName, 'sample.csv');
  assert.equal(s.delimiter, ',');
  assert.equal(s.loadedEncoding, 'utf-8');
  assert.equal(s.colCount, 5);
  assert.equal(s.rows.length, 8);
  assert.equal(s.total, 7);
  assert.equal(s.view, null);
  assert.equal(s.dirty, false);
  assert.deepEqual(await headerNames(), ['姓名', '城市', '分数', '等级', '备注']);
  assert.deepEqual(await rownums(), ['1', '2', '3', '4', '5', '6', '7']);
  const t = await bodyTexts();
  assert.equal(t[0][0], '张三');
  assert.equal(t[0][4], '熟练掌握, "老手"');
  assert.equal(t[2][4], '第一行 ↵ 第二行'); // multi-line cell rendered on one line
  assert.equal(t[3][4], '');
  assert.equal(t[4][4], ' 前后空格 ');   // spaces preserved
  const info = await evalJs(`document.getElementById('fileInfo').textContent`);
  assert.match(info, /sample\.csv/);
  assert.match(info, /UTF-8/);
  assert.match(info, /逗号/);
  const stats = await evalJs(`document.getElementById('stats').textContent`);
  assert.match(stats, /7 行/);
  assert.match(stats, /5 列/);
  assert.equal(await evalJs(`document.getElementById('btnSave').disabled`), false);
  await page.screenshot(join(outDir, 'shot-01-loaded.png'));
});

/* ------------------------------------------------------------------ */
await step('sort: click cycles asc → desc → none', async () => {
  const c = await colIndex('分数');
  assert.equal(c, 2);
  await page.mouseClick(`#thead th.colhead[data-c="${c}"] .th-name`);
  await sleep(80);
  let s = await getState();
  assert.deepEqual(s.sortSpec, [{ col: 2, dir: 'asc' }]);
  assert.deepEqual(await viewCol(0), ['孙八', '王五', '李四', '张三', '赵六', '钱七', '周九']); // numeric asc, blanks last
  assert.equal(await evalJs(`document.querySelector('#thead th.colhead[data-c="2"]').classList.contains('sorted')`), true);
  assert.equal(await evalJs(`document.querySelector('#thead th.colhead[data-c="2"] .sort-ind').textContent`), '▲');
  assert.equal((await bodyTexts())[0][0], '孙八');

  await page.mouseClick(`#thead th.colhead[data-c="${c}"] .th-name`);
  await sleep(80);
  s = await getState();
  assert.deepEqual(s.sortSpec, [{ col: 2, dir: 'desc' }]);
  assert.deepEqual(await viewCol(0), ['钱七', '张三', '赵六', '李四', '王五', '孙八', '周九']);
  assert.equal(await evalJs(`document.querySelector('#thead th.colhead[data-c="2"] .sort-ind').textContent`), '▼');
  await page.screenshot(join(outDir, 'shot-02-sorted.png'));

  await page.mouseClick(`#thead th.colhead[data-c="${c}"] .th-name`);
  await sleep(80);
  s = await getState();
  assert.deepEqual(s.sortSpec, []);
  assert.equal(s.view, null);
  assert.equal((await bodyTexts())[0][0], '张三');
});

await step('sort: shift+click multi-column with priority badges', async () => {
  const cLevel = await colIndex('等级');
  const cScore = await colIndex('分数');
  await page.mouseClick(`#thead th.colhead[data-c="${cLevel}"] .th-name`);
  await sleep(60);
  await page.mouseClick(`#thead th.colhead[data-c="${cScore}"] .th-name`, { modifiers: 8 });
  await sleep(80);
  const s = await getState();
  assert.deepEqual(s.sortSpec, [{ col: cLevel, dir: 'asc' }, { col: cScore, dir: 'asc' }]);
  assert.deepEqual(await viewCol(0), ['孙八', '李四', '周九', '王五', '赵六', '张三', '钱七']);
  assert.equal(await evalJs(`document.querySelector('#thead th.colhead[data-c="3"] .prio')?.textContent`), '1');
  assert.equal(await evalJs(`document.querySelector('#thead th.colhead[data-c="2"] .prio')?.textContent`), '2');
  // shift-click same column again → toggles desc; again → removes it
  await page.mouseClick(`#thead th.colhead[data-c="${cScore}"] .th-name`, { modifiers: 8 });
  await sleep(60);
  assert.deepEqual((await getState()).sortSpec, [{ col: cLevel, dir: 'asc' }, { col: cScore, dir: 'desc' }]);
  assert.deepEqual(await viewCol(0), ['李四', '孙八', '周九', '赵六', '王五', '张三', '钱七']);
  await page.mouseClick(`#thead th.colhead[data-c="${cScore}"] .th-name`, { modifiers: 8 });
  await sleep(60);
  assert.deepEqual((await getState()).sortSpec, [{ col: cLevel, dir: 'asc' }]);
  // plain click on another column resets to single sort; then cycle off
  await page.mouseClick(`#thead th.colhead[data-c="${cScore}"] .th-name`);
  await sleep(60);
  assert.deepEqual((await getState()).sortSpec, [{ col: cScore, dir: 'asc' }]);
  await page.mouseClick(`#thead th.colhead[data-c="${cScore}"] .th-name`);
  await sleep(60);
  await page.mouseClick(`#thead th.colhead[data-c="${cScore}"] .th-name`);
  await sleep(60);
  assert.deepEqual((await getState()).sortSpec, []);
});

/* ------------------------------------------------------------------ */
await step('global search: filter, highlight, clear', async () => {
  await setInput('#searchInput', '北京');
  await sleep(320);
  let s = await getState();
  assert.equal(s.total, 2);
  assert.equal(s.page, 1);
  assert.deepEqual(await viewCol(0), ['张三', '赵六']);
  assert.equal(await evalJs(`document.querySelectorAll('#tbody mark').length >= 2`), true);
  const stats = await evalJs(`document.getElementById('stats').textContent`);
  assert.match(stats, /2\s*\/\s*7 行/);
  assert.equal(await evalJs(`document.getElementById('searchClear').hidden`), false);
  await page.screenshot(join(outDir, 'shot-03-search.png'));

  // case sensitivity toggle (ASCII)
  await setInput('#searchInput', 'a|b');
  await sleep(300);
  assert.equal((await getState()).total, 1); // 孙八 note
  await setCheck('#chkCase', true);
  await setInput('#searchInput', 'A|B');
  await sleep(300);
  assert.equal((await getState()).total, 0);
  assert.equal(await evalJs(`document.querySelector('#tbody tr.norow') !== null`), true);
  await setCheck('#chkCase', false);
  await setInput('#searchInput', 'a|b');
  await sleep(300);
  assert.equal((await getState()).total, 1);

  // regex mode
  await setCheck('#chkRegex', true);
  await setInput('#searchInput', '^9\\d');
  await sleep(300);
  assert.equal((await getState()).total, 2); // 95.5 ×2
  assert.equal(await evalJs(`document.querySelectorAll('#tbody mark').length >= 2`), true);
  // invalid regex → error badge, query ignored, no crash
  await setInput('#searchInput', '[');
  await sleep(300);
  assert.equal((await getState()).total, 7);
  assert.equal(await evalJs(`document.getElementById('regexErr').hidden`), false);
  assert.equal(await evalJs(`document.getElementById('regexErr').textContent`), '正则无效');
  await setCheck('#chkRegex', false);
  await page.mouseClick('#searchClear');
  await sleep(100);
  assert.equal((await getState()).total, 7);
  assert.equal(await evalJs(`document.getElementById('regexErr').hidden`), true);
  assert.equal(await evalJs(`document.querySelectorAll('#tbody mark').length`), 0);
  assert.equal((await getState()).filters.length, 0);
});

/* ------------------------------------------------------------------ */
await step('column filters: add, combine with search, remove, clear', async () => {
  await page.mouseClick('#btnFilters');
  await sleep(50);
  assert.equal(await evalJs(`document.getElementById('filterPanel').hidden`), false);
  assert.equal(await evalJs(`document.getElementById('fpCol').options.length`), 5);
  // 城市 equals 上海
  await setSelect('#fpCol', '1');
  await setSelect('#fpOp', 'equals');
  await setInput('#fpVal', '上海');
  await page.mouseClick('#fpAdd');
  await waitIdle();
  let s = await getState();
  assert.deepEqual(s.filters, [{ col: 1, op: 'equals', val: '上海' }]);
  assert.equal(s.total, 2);
  assert.equal(await evalJs(`document.querySelector('#chips').hidden`), false);
  assert.match(await evalJs(`document.getElementById('chips').textContent`), /城市.*等于.*上海/);
  assert.equal(await evalJs(`document.querySelector('#thead th.colhead[data-c="1"] .th-filter').classList.contains('on')`), true);
  assert.equal(await evalJs(`document.getElementById('filterCount').textContent`), '1');

  // add second: 分数 > 80
  await setSelect('#fpCol', '2');
  await setSelect('#fpOp', 'gt');
  await setInput('#fpVal', '80');
  await page.mouseClick('#fpAdd');
  await waitIdle();
  s = await getState();
  assert.equal(s.filters.length, 2);
  assert.equal(s.total, 1);
  assert.deepEqual(await viewCol(0), ['李四']);
  await page.screenshot(join(outDir, 'shot-04-filters.png'));

  // global search AND column conditions
  await setInput('#searchInput', '上海');
  await sleep(300);
  assert.equal((await getState()).total, 1);
  await setInput('#searchInput', '广州');
  await sleep(300);
  assert.equal((await getState()).total, 0);
  await page.mouseClick('#searchClear');
  await sleep(100);

  // remove first chip (城市 equals 上海) → only 分数 > 80 remains
  await page.mouseClick('#chips .chip-x[data-rm="0"]');
  await waitIdle();
  s = await getState();
  assert.deepEqual(s.filters, [{ col: 2, op: 'gt', val: '80' }]);
  assert.equal(s.total, 4);
  assert.deepEqual(await viewCol(0), ['张三', '李四', '赵六', '钱七']); // original order kept (no sort active)

  // empty operator (clear previous condition first: all conditions are ANDed)
  await page.mouseClick('#chipsClear');
  await waitIdle();
  assert.equal((await getState()).total, 7);
  await setSelect('#fpCol', '2');
  await setSelect('#fpOp', 'empty');
  await page.mouseClick('#fpAdd');
  await waitIdle();
  assert.equal((await getState()).total, 1);
  assert.deepEqual(await viewCol(0), ['周九']);

  // regex operator on a column
  await page.mouseClick('#chipsClear');
  await waitIdle();
  assert.equal((await getState()).total, 7);
  await setSelect('#fpCol', '0');
  await setSelect('#fpOp', 'regex');
  await setInput('#fpVal', '^王');
  await page.mouseClick('#fpAdd');
  await waitIdle();
  assert.deepEqual(await viewCol(0), ['王五']);
  await page.mouseClick('#chipsClear');
  await waitIdle();
  assert.equal((await getState()).total, 7);
  assert.equal(await evalJs(`document.getElementById('filterCount').hidden`), true);
  await page.mouseClick('#fpClose');
  assert.equal(await evalJs(`document.getElementById('filterPanel').hidden`), true);

  // funnel button on header opens the panel prefilled with that column
  await page.mouseClick('#thead th.colhead[data-c="0"] .th-filter');
  await sleep(50);
  assert.equal(await evalJs(`document.getElementById('filterPanel').hidden`), false);
  assert.equal(await evalJs(`document.getElementById('fpCol').value`), '0');
  await page.mouseClick('#fpClose');
});

/* ------------------------------------------------------------------ */
await step('pagination: page size, next/last/jump, sorted paging', async () => {
  const r = await evalJs(`(async () => {
    let parts = ['序号,名称,数值'];
    for (let i = 0; i < 1000; i++) parts.push(i + ',item_' + i + ',' + ((i * 37) % 1000));
    await CsvReaderApp.loadText('big.csv', parts.join('\\n'));
    return CsvReaderApp.getState().total;
  })()`);
  assert.equal(r, 1000);
  assert.equal(await evalJs(`CsvReaderApp.getState().pageSize`), 200);
  assert.equal((await rownums()).length, 200);
  assert.equal(await evalJs(`document.getElementById('pgTotal').textContent`), '5');
  assert.equal(await evalJs(`document.getElementById('pgPrev').disabled`), true);

  await setSelect('#pageSize', '50');
  await sleep(50);
  assert.equal((await rownums()).length, 50);
  assert.equal(await evalJs(`document.getElementById('pgTotal').textContent`), '20');
  assert.equal((await rownums())[0], '1');

  await page.mouseClick('#pgNext');
  assert.equal((await getState()).page, 2);
  assert.equal((await rownums())[0], '51');
  assert.equal(await evalJs(`document.getElementById('pgFirst').disabled`), false);
  await page.mouseClick('#pgLast');
  assert.equal((await getState()).page, 20);
  assert.equal((await rownums())[0], '951');
  assert.equal(await evalJs(`document.getElementById('pgNext').disabled`), true);

  // jump via page input + Enter
  await page.mouseClick('#pgInput');
  await evalJs(`document.getElementById('pgInput').value = '7'`);
  await page.press('Enter');
  await sleep(60);
  assert.equal((await getState()).page, 7);
  assert.equal((await rownums())[0], '301');
  // garbage input reverts
  await page.mouseClick('#pgInput');
  await evalJs(`document.getElementById('pgInput').value = 'abc'`);
  await page.press('Enter');
  await sleep(60);
  assert.equal((await getState()).page, 7);
  await page.mouseClick('#pgPrev');
  assert.equal((await getState()).page, 6);
  assert.equal((await rownums())[0], '251');

  // sort by 数值 desc → resets to page 1, view sorted, rows stay paginated
  const c = await colIndex('数值');
  await page.mouseClick(`#thead th.colhead[data-c="${c}"] .th-name`);
  await sleep(100);
  let s = await getState();
  assert.equal(s.page, 1);
  assert.equal(s.sortSpec[0].dir, 'asc');
  assert.equal(s.rows[s.view[0]][2], '0');
  await page.mouseClick(`#thead th.colhead[data-c="${c}"] .th-name`);
  await sleep(100);
  s = await getState();
  assert.equal(s.sortSpec[0].dir, 'desc');
  assert.equal(s.rows[s.view[0]][2], '999');
  assert.equal(s.rows[s.view[1]][2], '998');
  assert.equal((await rownums()).length, 50);
  assert.equal((await bodyTexts())[0][2], '999');

  // filter to a subset keeps pagination consistent
  await setInput('#searchInput', 'item_99');
  await sleep(320);
  s = await getState();
  assert.equal(s.page, 1);
  const expect = await evalJs(`(() => { const s = CsvReaderApp.getState(); return s.rows.slice(1).filter(r => r.join('\\u0000').toLowerCase().includes('item_99')).length; })()`);
  assert.equal(s.total, expect);
  assert.ok(s.total > 0 && s.total < 50);
  await page.mouseClick('#searchClear');
  await sleep(100);
});

/* ------------------------------------------------------------------ */
let editView = null;
await step('cell editing: dblclick, textarea, Enter commit, dirty, quoting', async () => {
  await evalJs(`(async () => { await CsvReaderApp.loadText('edit.csv', 'a,b\\n1,2\\n3,4\\n'); })()`);
  await waitIdle();
  assert.equal((await getState()).total, 2);
  const sel = '#tbody td.cell[data-r="1"][data-c="1"]';
  const { x, y } = await page.center(sel);
  await page.mouseClickXY(x, y, { clickCount: 2 });
  await sleep(80);
  assert.equal(await evalJs(`!!document.querySelector('.cell-editor')`), true);
  assert.equal(await evalJs(`document.activeElement === document.querySelector('.cell-editor')`), true);
  await evalJs(`document.querySelector('.cell-editor').value = 'hello, "x"'`);
  await page.press('Enter');
  await sleep(80);
  let s = await getState();
  assert.equal(s.rows[1][1], 'hello, "x"');
  assert.equal(s.dirty, true);
  assert.equal(await evalJs(`document.getElementById('dirtyBadge').hidden`), false);
  assert.equal(await evalJs(`document.title.startsWith('● edit.csv')`), true);
  assert.equal(await evalJs(`document.getElementById('btnUndo').disabled`), false);
  assert.equal((await bodyTexts())[0][1], 'hello, "x"');
  assert.equal(await evalJs(`CsvReaderApp.serialize()`), 'a,b\n1,"hello, ""x"""\n3,4\n');
});

await step('undo / redo via Ctrl+Z / Ctrl+Y', async () => {
  await evalJs(`document.activeElement && document.activeElement.blur()`);
  await page.press('z', { modifiers: 2 });
  await sleep(60);
  let s = await getState();
  assert.equal(s.rows[1][1], '2');
  assert.equal(await evalJs(`document.getElementById('btnRedo').disabled`), false);
  await page.press('y', { modifiers: 2 });
  await sleep(60);
  s = await getState();
  assert.equal(s.rows[1][1], 'hello, "x"');
  await page.mouseClick('#btnUndo');
  await sleep(60);
  assert.equal((await getState()).rows[1][1], '2');
  await page.mouseClick('#btnRedo');
  await sleep(60);
  assert.equal((await getState()).rows[1][1], 'hello, "x"');
});

await step('edit: Escape cancels, Tab commits & moves, Shift+Enter newline, Delete clears', async () => {
  // Escape
  let sel = '#tbody td.cell[data-r="1"][data-c="0"]';
  let { x, y } = await page.center(sel);
  await page.mouseClickXY(x, y, { clickCount: 2 });
  await sleep(60);
  await page.insertText('ZZZ');
  await page.press('Escape');
  await sleep(60);
  assert.equal(await evalJs(`!!document.querySelector('.cell-editor')`), false);
  assert.equal((await getState()).rows[1][0], '1');

  // Tab moves to next column and commits
  sel = '#tbody td.cell[data-r="1"][data-c="0"]';
  ({ x, y } = await page.center(sel));
  await page.mouseClickXY(x, y, { clickCount: 2 });
  await sleep(60);
  await evalJs(`document.querySelector('.cell-editor').value = 'one'`);
  await page.press('Tab');
  await sleep(80);
  let s = await getState();
  assert.equal(s.rows[1][0], 'one');
  assert.equal(await evalJs(`!!document.querySelector('#tbody td.cell[data-r="1"][data-c="1"] .cell-editor')`), true);
  assert.equal(await evalJs(`document.querySelector('.cell-editor').value`), 'hello, "x"');
  // Shift+Enter inserts a newline instead of committing
  await page.press('Enter', { modifiers: 8, text: '\n' });
  await sleep(40);
  assert.equal(await evalJs(`!!document.querySelector('.cell-editor')`), true);
  await page.press('Escape');
  await sleep(60);

  // Delete key clears the selected cell, undo restores
  sel = '#tbody td.cell[data-r="2"][data-c="0"]';
  await page.mouseClick(sel);
  await sleep(30);
  assert.equal(await evalJs(`document.querySelector('${sel}').classList.contains('sel')`), true);
  await page.press('Delete');
  await sleep(60);
  s = await getState();
  assert.equal(s.rows[2][0], '');
  await page.mouseClick('#btnUndo');
  await sleep(60);
  assert.equal((await getState()).rows[2][0], '3');
  editView = await bodyTexts();
});

await step('add row / delete row / undo chain', async () => {
  const before = (await getState()).rows.length; // 3
  await page.mouseClick('#btnAddRow');
  await sleep(80);
  let s = await getState();
  assert.equal(s.rows.length, before + 1);
  assert.equal(s.total, 3);
  assert.deepEqual(s.rows[s.rows.length - 1], ['', '']);
  assert.equal((await rownums()).slice(-1)[0], '3');
  await page.screenshot(join(outDir, 'shot-05-edited.png'));

  await page.mouseClick('#tbody .row-del[data-del="3"]');
  await sleep(80);
  s = await getState();
  assert.equal(s.rows.length, before);
  assert.equal(s.total, 2);
  assert.equal(await evalJs(`document.getElementById('toast').hidden`), false);

  // undo delete → row back; undo add → gone
  await page.mouseClick('#btnUndo');
  await sleep(60);
  assert.equal((await getState()).rows.length, before + 1);
  await page.mouseClick('#btnUndo');
  await sleep(60);
  s = await getState();
  assert.equal(s.rows.length, before);
  assert.deepEqual(s.rows.map((r) => r.slice()), [['a', 'b'], ['one', 'hello, "x"'], ['3', '4']]);
});

await step('header rename via dblclick (sort toggles restored)', async () => {
  const sel = '#thead th.colhead[data-c="0"] .th-name';
  const { x, y } = await page.center(sel);
  await page.mouseClickXY(x, y, { clickCount: 2 });
  await sleep(100);
  assert.deepEqual((await getState()).sortSpec, []); // double-click must not leave a sort applied
  assert.equal(await evalJs(`!!document.querySelector('.th-input')`), true);
  await evalJs(`document.querySelector('.th-input').value = '列A'`);
  await page.press('Enter');
  await sleep(80);
  assert.deepEqual(await headerNames(), ['列A', 'b']);
  assert.equal((await getState()).rows[0][0], '列A');
  assert.equal(await evalJs(`!!document.querySelector('.th-input')`), false);
  await evalJs(`document.activeElement && document.activeElement.blur()`);
  await page.press('z', { modifiers: 2 });
  await sleep(60);
  assert.deepEqual(await headerNames(), ['a', 'b']);
});

/* ------------------------------------------------------------------ */
await step('hasHeader toggle off/on', async () => {
  await setCheck('#hasHeader', false);
  await sleep(80);
  let s = await getState();
  assert.equal(s.total, 3); // header row becomes data
  assert.deepEqual(await headerNames(), ['A', 'B']);
  let t = await bodyTexts();
  assert.equal(t[0][0], 'a');
  assert.deepEqual(await rownums(), ['1', '2', '3']);
  await setCheck('#hasHeader', true);
  await sleep(80);
  s = await getState();
  assert.equal(s.total, 2);
  assert.deepEqual(await headerNames(), ['a', 'b']);
});

/* ------------------------------------------------------------------ */
await step('header-only file: empty data message, add row works', async () => {
  await evalJs(`(async () => { await CsvReaderApp.loadText('only-header.csv', 'a,b,c\\n'); })()`);
  await waitIdle();
  let s = await getState();
  assert.equal(s.rows.length, 1);
  assert.equal(s.total, 0);
  assert.equal(await evalJs(`document.getElementById('grid').hidden`), false);
  assert.match(await evalJs(`document.querySelector('#tbody tr.norow').textContent`), /还没有数据行/);
  await page.mouseClick('#btnAddRow');
  await sleep(80);
  s = await getState();
  assert.equal(s.total, 1);
  assert.deepEqual(s.rows[1], ['', '', '']);
  assert.deepEqual(await bodyTexts(), [['', '', '']]);
});

/* ------------------------------------------------------------------ */
await step('GBK + semicolon auto detection via file input', async () => {
  // current doc is dirty from edits → accept confirm dialogs
  await evalJs(`window.confirm = () => true`);
  await page.setFileInput('#fileInput', [fix('sample_gbk.csv')]);
  await waitFor(`CsvReaderApp.getState().loaded && CsvReaderApp.getState().fileName === 'sample_gbk.csv'`, 8000);
  await waitIdle();
  const s = await getState();
  assert.equal(s.loadedEncoding, 'gb18030');
  assert.equal(s.delimiter, ';');
  assert.equal(s.colCount, 3);
  assert.equal(s.total, 3);
  assert.deepEqual(await headerNames(), ['姓名', '城市', '分数']);
  assert.equal((await bodyTexts())[2][0], '王五');
  assert.equal(s.dirty, false);
  const info = await evalJs(`document.getElementById('fileInfo').textContent`);
  assert.match(info, /GB18030/);
  assert.match(info, /分号/);
  assert.match(await evalJs(`document.getElementById('delimSelect').options[0].textContent`), /分号/);
  assert.equal((await getState()).hadBOM, false);
  await page.screenshot(join(outDir, 'shot-06-gbk.png'));
});

await step('change delimiter → re-parse; manual encoding override', async () => {
  await setSelect('#delimSelect', ',');
  await waitFor(`CsvReaderApp.getState().delimiter === ',' && document.getElementById('busy').hidden`, 8000);
  let s = await getState();
  assert.equal(s.colCount, 1); // no commas in the file
  assert.equal(s.total, 3);
  await setSelect('#delimSelect', ';');
  await waitFor(`CsvReaderApp.getState().delimiter === ';' && document.getElementById('busy').hidden`, 8000);
  assert.equal((await getState()).colCount, 3);

  // manual encoding: decoding UTF-8 sample as GBK garbles text; back to auto restores
  await page.setFileInput('#fileInput', [fix('sample.csv')]);
  await waitFor(`CsvReaderApp.getState().fileName === 'sample.csv' && document.getElementById('busy').hidden && CsvReaderApp.getState().loaded`, 8000);
  await sleep(60);
  assert.equal((await getState()).loadedEncoding, 'utf-8');
  await setSelect('#encodingSelect', 'gb18030');
  await waitFor(`document.getElementById('busy').hidden && CsvReaderApp.getState().loadedEncoding === 'gb18030'`, 8000);
  assert.notEqual((await bodyTexts())[0][0], '张三');
  await setSelect('#encodingSelect', 'auto');
  await waitFor(`document.getElementById('busy').hidden && CsvReaderApp.getState().loadedEncoding === 'utf-8'`, 8000);
  assert.equal((await bodyTexts())[0][0], '张三');
});

await step('custom delimiter: multi-char "||" and escaped "\\t"', async () => {
  await page.setFileInput('#fileInput', [fix('sample_pipe.csv')]);
  await waitFor(`CsvReaderApp.getState().fileName === 'sample_pipe.csv' && document.getElementById('busy').hidden && CsvReaderApp.getState().loaded`, 8000);
  await sleep(60);
  await setSelect('#delimSelect', 'custom');
  await sleep(40);
  assert.equal(await evalJs(`document.getElementById('customDelim').hidden`), false);
  await evalJs(`(() => { const el = document.getElementById('customDelim'); el.value = '||'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`CsvReaderApp.getState().delimiter === '||' && document.getElementById('busy').hidden`, 8000);
  let s = await getState();
  assert.equal(s.colCount, 3);
  assert.equal(s.total, 3);
  assert.deepEqual(await headerNames(), ['编号', '名称', '说明']);
  let t = await bodyTexts();
  assert.deepEqual(t[0], ['1', '苹果', 'a||b']);
  assert.deepEqual(t[2], ['3', '橙子', '含,逗号']);
  const info = await evalJs(`document.getElementById('fileInfo').textContent`);
  assert.match(info, /“\|\|”/);

  // TSV with custom "\t" escape
  await page.setFileInput('#fileInput', [fix('sample_tab.tsv')]);
  await waitFor(`CsvReaderApp.getState().fileName === 'sample_tab.tsv' && document.getElementById('busy').hidden && CsvReaderApp.getState().loaded`, 8000);
  await sleep(60);
  assert.equal((await getState()).delimiter, '\t'); // auto-detected tab
  assert.equal((await getState()).colCount, 3);
  await setSelect('#delimSelect', 'custom');
  await sleep(40);
  await evalJs(`(() => { const el = document.getElementById('customDelim'); el.value = '\\\\t'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`CsvReaderApp.getState().delimiter === '\\t' && document.getElementById('busy').hidden`, 8000);
  s = await getState();
  assert.equal(s.colCount, 3);
  assert.deepEqual((await bodyTexts())[0], ['1', 'alpha', '10']);
});

await step('UTF-16LE BOM auto detection', async () => {
  await page.setFileInput('#fileInput', [fix('sample_utf16.csv')]);
  await waitFor(`CsvReaderApp.getState().fileName === 'sample_utf16.csv' && document.getElementById('busy').hidden && CsvReaderApp.getState().loaded`, 8000);
  await sleep(60);
  const s = await getState();
  assert.equal(s.loadedEncoding, 'utf-16le');
  assert.equal(s.hadBOM, true);
  assert.deepEqual(await headerNames(), ['名称', '数量']);
  assert.deepEqual((await bodyTexts())[1], ['乙', '2']);
});

/* ------------------------------------------------------------------ */
await step('save (download fallback) writes correctly serialized CSV', async () => {
  const n = await evalJs(`(async () => { await CsvReaderApp.loadText('导出测试.csv', 'x,y\\n1,"a,b"\\n'); return CsvReaderApp.getState().total; })()`);
  assert.equal(n, 1);
  await page.mouseClick('#btnSave');
  await waitFor(`document.getElementById('dirtyBadge').hidden === true`, 4000);
  // wait for download file
  let files = [];
  for (let i = 0; i < 60; i++) {
    files = listFiles(dlDir).filter((f) => !f.endsWith('.crdownload'));
    if (files.length) break;
    await sleep(100);
  }
  assert.ok(files.length > 0, 'download file exists: ' + JSON.stringify(listFiles(dlDir)));
  const target = files.find((f) => f === '导出测试.csv') || files[0];
  const content = readFileSync(join(dlDir, target), 'utf8');
  assert.equal(content, 'x,y\n1,"a,b"\n');
  assert.equal((await getState()).dirty, false);

  // saving a GBK-loaded file writes UTF-8 with BOM so Excel detects it
  await page.setFileInput('#fileInput', [fix('sample_gbk.csv')]);
  await waitFor(`CsvReaderApp.getState().fileName === 'sample_gbk.csv' && document.getElementById('busy').hidden && CsvReaderApp.getState().loaded`, 8000);
  await sleep(80);
  const dl2 = join(outDir, 'downloads2');
  rmSync(dl2, { recursive: true, force: true });
  mkdirSync(dl2, { recursive: true });
  await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl2, eventsEnabled: true });
  await page.mouseClick('#btnSave');
  await sleep(600);
  let files2 = [];
  for (let i = 0; i < 40; i++) {
    files2 = listFiles(dl2).filter((f) => !f.endsWith('.crdownload'));
    if (files2.length) break;
    await sleep(100);
  }
  assert.ok(files2.length > 0, 'second download exists: ' + JSON.stringify(listFiles(dl2)));
  const buf = readFileSync(join(dl2, files2[0]));
  assert.deepEqual([...buf.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
  const txt = buf.subarray(3).toString('utf8');
  assert.equal(txt, '姓名;城市;分数\r\n张三;北京;90\r\n李四;上海;85\r\n王五;西安;95\r\n');
  assert.equal((await getState()).hadBOM, true);
  assert.equal((await getState()).loadedEncoding, 'utf-8');
});

await step('paste/new modal creates dirty untitled dataset', async () => {
  await page.mouseClick('#btnNew');
  await sleep(60);
  assert.equal(await evalJs(`document.getElementById('modalNew').hidden`), false);
  await evalJs(`document.getElementById('pasteArea').value = 'k\\tv\\na\\t1\\nb\\t2\\n'`);
  await page.mouseClick('#modalOk');
  await waitFor(`document.getElementById('busy').hidden && CsvReaderApp.getState().fileName === '未命名.csv' && CsvReaderApp.getState().loaded && CsvReaderApp.getState().total === 2`, 8000);
  const s = await getState();
  assert.equal(s.delimiter, '\t');
  assert.equal(s.colCount, 2);
  assert.equal(s.dirty, true);
  assert.deepEqual(await headerNames(), ['k', 'v']);
  assert.deepEqual((await bodyTexts())[1], ['b', '2']);
});

/* ------------------------------------------------------------------ */
await step('large dataset (200k rows): load, sort, search stay responsive with pagination', async () => {
  const r = await evalJs(`(async () => {
    const N = 200000;
    const parts = ['id,name,city,score,level,note,price,date,flag,code'];
    for (let i = 0; i < N; i++) parts.push([i, 'user' + i, '城市' + (i % 50), (Math.sin(i) * 1000).toFixed(2), i % 99, '备注,' + i, ((i * 1.37) % 500).toFixed(2), '2026-01-' + (1 + i % 28), i % 2 ? '是' : '否', 'C' + (100000 + i)].join(','));
    const text = parts.join('\\n');
    const t0 = performance.now();
    await CsvReaderApp.loadText('perf.csv', text);
    const loadMs = performance.now() - t0;
    return { loadMs: Math.round(loadMs), total: CsvReaderApp.getState().total, domRows: document.querySelectorAll('#tbody tr').length, mb: +(new Blob([text]).size / 1048576).toFixed(1) };
  })()`);
  console.log('      load:', JSON.stringify(r));
  assert.equal(r.total, 200000);
  // page size is a user preference that persists across files; set it back to 200 for this check
  await setSelect('#pageSize', '200');
  await sleep(60);
  assert.equal(await evalJs(`document.querySelectorAll('#tbody tr').length`), 200);

  // sort by numeric column (click header, measure until busy overlay hides)
  const c = await colIndex('score');
  let t0 = Date.now();
  await page.mouseClick(`#thead th.colhead[data-c="${c}"] .th-name`);
  await waitFor(`CsvReaderApp.getState().sortSpec.length === 1 && document.getElementById('busy').hidden`, 20000);
  const sortMs = Date.now() - t0;
  let s = await getState();
  assert.ok(s.view && s.view.length === 200000);
  const top = s.rows[s.view[0]];
  const second = s.rows[s.view[1]];
  assert.ok(parseFloat(top[c]) <= parseFloat(second[c]));
  assert.equal((await bodyTexts()).length, 200);

  // search
  t0 = Date.now();
  await setInput('#searchInput', '城市1');
  await waitFor(`CsvReaderApp.getState().total < 200000 && document.getElementById('busy').hidden`, 20000);
  const searchMs = Date.now() - t0;
  s = await getState();
  const expected = await evalJs(`(() => { const s = CsvReaderApp.getState(); let n = 0; for (let r = 1; r < s.rows.length; r++) if (s.rows[r].join('\\u0000').toLowerCase().includes('城市1')) n++; return n; })()`);
  assert.equal(s.total, expected);
  assert.ok(expected > 0);
  assert.equal((await bodyTexts()).length, 200);

  // page jump while filtered & sorted: row numbers follow original order, so compare with view
  await page.mouseClick('#pgNext');
  s = await getState();
  assert.equal(s.page, 2);
  const expectRowNum = String(s.view[200]); // row number shown = absolute row index (header is row 0)
  assert.equal((await rownums())[0], expectRowNum);

  // sort 10-column? keep simple: clear search and reset sort for clean screenshot
  await page.mouseClick('#searchClear');
  await waitFor(`document.getElementById('busy').hidden && CsvReaderApp.getState().total === 200000`, 20000);
  console.log('      sort 200k rows:', sortMs + 'ms (incl. polling), search:', searchMs + 'ms (incl. polling)');
  await page.screenshot(join(outDir, 'shot-07-large.png'));
});

/* ------------------------------------------------------------------ */
await step('no console errors or uncaught exceptions', async () => {
  assert.deepEqual(page.errors, []);
});

await page.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) {
  console.log('FAILED: ' + failed.map((f) => f.name).join(' | '));
  process.exit(1);
}