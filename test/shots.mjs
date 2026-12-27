// Extra visual checks: empty state (light), loaded table (dark), edit mode, mobile width.
// Usage: node test/shots.mjs
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { launch, sleep } from './cdp.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(root, 'test', 'tmp');
mkdirSync(outDir, { recursive: true });
const page = await launch({ port: 9412, width: 1440, height: 900 });
const { evalJs } = page;
await page.navigate(pathToFileURL(join(root, 'CsvReader.html')).href);
await page.screenshot(join(outDir, 'visual-01-empty.png'));
console.log('secure context:', await evalJs('window.isSecureContext'), '| showOpenFilePicker:', await evalJs('typeof window.showOpenFilePicker'), '| showSaveFilePicker:', await evalJs('typeof window.showSaveFilePicker'));

// dark mode with data
await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
const text = await evalJs(`(() => { let p = ['姓名,城市,分数,等级,备注']; const c = ['北京','上海','西安','广州','深圳']; for (let i = 0; i < 30; i++) p.push(['角色' + (i + 1), c[i % 5], (60 + (i * 7.3) % 40).toFixed(1), (i % 6) + 1, i % 4 === 0 ? '"有,逗号"' : '普通备注'].join(',')); return p.join('\\n'); })()`);
await evalJs(`(async () => { await CsvReaderApp.loadText('示例数据.csv', ${JSON.stringify(text)}); })()`);
await sleep(200);
await page.mouseClick('#thead th.colhead[data-c="2"] .th-name');
await sleep(120);
await page.screenshot(join(outDir, 'visual-02-dark.png'));

// light mode + edit mode + filter panel open
await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
await sleep(80);
await page.mouseClick('#btnFilters');
await sleep(60);
const sel = '#tbody td.cell[data-r="2"][data-c="4"]';
const { x, y } = await page.center(sel);
await page.mouseClickXY(x, y, { clickCount: 2 });
await sleep(80);
await page.screenshot(join(outDir, 'visual-03-edit.png'));

// narrow window (responsive check)
await page.send('Emulation.setDeviceMetricsOverride', { width: 720, height: 800, deviceScaleFactor: 1, mobile: false });
await sleep(100);
await page.screenshot(join(outDir, 'visual-04-narrow.png'));

console.log('console errors:', JSON.stringify(page.errors));
await page.close();