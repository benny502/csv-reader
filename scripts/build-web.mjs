// 构建单文件前端：把 CSS + host.js + core.js + app.js 内联进 src/template.html
//   产物 1：dist/index.html      —— 供 Tauri 壳打包（frontendDist = ../../dist）
//   产物 2：CsvReader.html       —— 根目录单文件网页版（双击可用）
//
// 用法：
//   node scripts/build-web.mjs
//   node scripts/build-web.mjs --dist-only     （桌面壳 beforeBuildCommand 用，只出 dist/index.html）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

// 同时支持直接运行与从 desktop/ 下被 `node ../scripts/build-web.mjs` 调用
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

function readVersion() {
  const conf = join(root, 'desktop', 'src-tauri', 'tauri.conf.json');
  if (existsSync(conf)) {
    try {
      const v = JSON.parse(readFileSync(conf, 'utf8')).version;
      if (v) return String(v);
    } catch (e) {
      console.warn('读取 tauri.conf.json 版本失败，使用默认版本：', e.message);
    }
  }
  const pkg = join(root, 'desktop', 'package.json');
  if (existsSync(pkg)) {
    try {
      const v = JSON.parse(readFileSync(pkg, 'utf8')).version;
      if (v) return String(v);
    } catch (e) { /* ignore */ }
  }
  return '1.0.0';
}

let html = read('src/template.html');
const style = read('src/style.css');
const host = read('src/host.js');
const core = read('src/core.js');
const app = read('src/app.js');

for (const [name, code] of [['host', host], ['core', core], ['app', app]]) {
  if (/<\/script/i.test(code)) throw new Error(`${name} contains </script>`);
}
if (/<\/style/i.test(style)) throw new Error('style contains </style>');

const version = readVersion();

html = html
  .replace('__APP_VERSION__', () => version)
  .replace('/*__STYLE__*/', () => style)
  .replace('/*__HOST__*/', () => host)
  .replace('/*__CORE__*/', () => core)
  .replace('/*__APP__*/', () => app);

if (/\/\*__[A-Z_]+__\*\//.test(html)) throw new Error('unreplaced placeholder remains');
if (html.includes('__APP_VERSION__')) throw new Error('unreplaced version placeholder remains');

const distDir = join(root, 'dist');
if (!existsSync(distDir)) mkdirSync(distDir, { recursive: true });
writeFileSync(join(distDir, 'index.html'), html, 'utf8');
console.log('built dist/index.html —', (Buffer.byteLength(html) / 1024).toFixed(1), 'KB, v' + version);

if (!process.argv.includes('--dist-only')) {
  writeFileSync(join(root, 'CsvReader.html'), html, 'utf8');
  console.log('built CsvReader.html —', (Buffer.byteLength(html) / 1024).toFixed(1), 'KB');
}