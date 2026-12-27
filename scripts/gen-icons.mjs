// 生成应用图标（纯 Node，无第三方依赖）：
//   desktop/app-icon.png                 1024x1024 主图（可再喂给 `tauri icon`）
//   desktop/src-tauri/icons/32x32.png
//   desktop/src-tauri/icons/128x128.png
//   desktop/src-tauri/icons/128x128@2x.png (256)
//   desktop/src-tauri/icons/icon.png      (512)
//   desktop/src-tauri/icons/icon.ico      (16/24/32/48/64/128 BMP + 256 PNG)
//   desktop/src-tauri/icons/icon.icns     (16..1024 PNG 块)
//
// 图形：蓝色渐变圆角方块 + 白色表格线（与网页版工具栏图标同风格）。
// 用法：node scripts/gen-icons.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import zlib from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const outDir = join(root, 'desktop', 'src-tauri', 'icons');
mkdirSync(outDir, { recursive: true });

/* ----------------------------- CRC32 / PNG ----------------------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ----------------------------- Icon drawing ----------------------------- */

const BG_TOP = [96, 165, 250];   // #60a5fa
const BG_BOT = [37, 99, 235];    // #2563eb

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
function lerp(a, b, t) { return a + (b - a) * t; }

function sdRoundBox(px, py, hx, hy, r) {
  // 以 (hx - r, hy - r) 为内盒，外部圆角
  const qx = Math.abs(px) - (hx - r);
  const qy = Math.abs(py) - (hy - r);
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}
function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax, pay = py - ay;
  const bax = bx - ax, bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function renderIcon(size) {
  const rgba = new Uint8Array(size * size * 4);
  const s = size;
  const r = 0.215 * s;
  // 表格线（按 24x24 图标比例）
  const k = s / 24;
  const segs = [
    [5 * k, 7 * k, 19 * k, 7 * k],
    [5 * k, 12 * k, 19 * k, 12 * k],
    [5 * k, 17 * k, 19 * k, 17 * k],
    [10 * k, 7 * k, 10 * k, 17 * k],
  ];
  // 线宽随尺寸微调：小图标略粗，保证清晰
  const lineW = Math.max(1.0, 1.95 * k);
  const gradT = 1 / (2 * s);

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const px = x + 0.5, py = y + 0.5;
      const cx = px - s / 2, cy = py - s / 2;
      const sd = sdRoundBox(cx, cy, s / 2, s / 2, r);
      const cov = clamp(0.5 - sd, 0, 1);
      if (cov <= 0) continue;

      // 背景渐变（左上 → 右下）
      let t = clamp((px + py) * gradT, 0, 1);
      let cr = lerp(BG_TOP[0], BG_BOT[0], t);
      let cg = lerp(BG_TOP[1], BG_BOT[1], t);
      let cb = lerp(BG_TOP[2], BG_BOT[2], t);

      // 白色表格线（胶囊）
      let lineA = 0;
      for (let i = 0; i < segs.length; i++) {
        const [ax, ay, bx, by] = segs[i];
        const d = sdSegment(px, py, ax, ay, bx, by);
        const a = clamp(0.5 + (lineW / 2 - d), 0, 1);
        if (a > lineA) lineA = a;
      }
      if (lineA > 0) {
        const la = lineA * 0.96;
        cr = lerp(cr, 255, la);
        cg = lerp(cg, 255, la);
        cb = lerp(cb, 255, la);
      }

      const o = (y * s + x) * 4;
      rgba[o] = Math.round(cr);
      rgba[o + 1] = Math.round(cg);
      rgba[o + 2] = Math.round(cb);
      rgba[o + 3] = Math.round(255 * cov);
    }
  }
  return rgba;
}

const pngCache = new Map();
function pngFor(size) {
  if (!pngCache.has(size)) pngCache.set(size, encodePNG(size, size, renderIcon(size)));
  return pngCache.get(size);
}

/* ----------------------------- ICO ----------------------------- */

function dibFor(size) {
  const rgba = renderIcon(size);
  const header = Buffer.alloc(40);
  const maskRow = Math.ceil(size / 32) * 4;
  const maskSize = maskRow * size;
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);   // XOR + AND
  header.writeUInt16LE(1, 12);        // planes
  header.writeUInt16LE(32, 14);       // bpp
  header.writeUInt32LE(0, 16);        // BI_RGB
  header.writeUInt32LE(size * size * 4 + maskSize, 20);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y; // bottom-up
    for (let x = 0; x < size; x++) {
      const so = (srcRow * size + x) * 4;
      const o = (y * size + x) * 4;
      pixels[o] = rgba[so + 2];     // B
      pixels[o + 1] = rgba[so + 1]; // G
      pixels[o + 2] = rgba[so];     // R
      pixels[o + 3] = rgba[so + 3]; // A
    }
  }
  const mask = Buffer.alloc(maskSize); // 全 0：由 alpha 决定透明
  return Buffer.concat([header, pixels, mask]);
}

function encodeICO(sizes) {
  const entries = sizes.map((size) => ({ size, data: size >= 256 ? pngFor(size) : dibFor(size) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  entries.forEach((e, i) => {
    const o = i * 16;
    dir[o] = e.size >= 256 ? 0 : e.size;
    dir[o + 1] = e.size >= 256 ? 0 : e.size;
    dir[o + 2] = 0; // palette
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4);  // planes
    dir.writeUInt16LE(32, o + 6); // bpp
    dir.writeUInt32LE(e.data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += e.data.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
}

/* ----------------------------- ICNS ----------------------------- */

function encodeICNS() {
  const chunks = [
    ['icp4', 16],
    ['icp5', 32],
    ['icp6', 64],
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic10', 1024],
    ['ic11', 32],
    ['ic12', 64],
    ['ic13', 256],
    ['ic14', 512],
  ].map(([type, size]) => {
    const png = pngFor(size);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([head, png]);
  });
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([head, body]);
}

/* ----------------------------- Write files ----------------------------- */

writeFileSync(join(root, 'desktop', 'app-icon.png'), pngFor(1024));
writeFileSync(join(outDir, '32x32.png'), pngFor(32));
writeFileSync(join(outDir, '128x128.png'), pngFor(128));
writeFileSync(join(outDir, '128x128@2x.png'), pngFor(256));
writeFileSync(join(outDir, 'icon.png'), pngFor(512));
writeFileSync(join(outDir, 'icon.ico'), encodeICO([16, 24, 32, 48, 64, 128, 256]));
writeFileSync(join(outDir, 'icon.icns'), encodeICNS());
console.log('icons written to desktop/src-tauri/icons/ and desktop/app-icon.png');