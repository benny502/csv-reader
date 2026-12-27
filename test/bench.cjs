'use strict';
// Micro-benchmark for the pure core on a synthetic 300k-row dataset.
// Usage: node test/bench.cjs [rows]
const C = require('../src/core.js');
const N = Number(process.argv[2] || 300000), COLS = 10;

let lines = ['id,name,city,score,level,note,price,date,flag,code'];
for (let i = 0; i < N; i++) {
  lines.push([
    i, 'user' + i, '城市' + (i % 50), (Math.sin(i) * 1000).toFixed(2), i % 99,
    '备注,"quoted" text ' + i, ((i * 1.37) % 500).toFixed(2), '2026-01-' + (1 + i % 28),
    i % 2 ? '是' : '否', 'C' + String(100000 + i),
  ].join(','));
}
const text = lines.join('\n');
console.log('rows', N, 'cols', COLS, 'size MB', (Buffer.byteLength(text) / 1048576).toFixed(1));

let t = performance.now();
const rows = C.parseCSV(text, ',');
console.log('parse      ms', (performance.now() - t).toFixed(0), 'rows', rows.length);

let v = Int32Array.from({ length: rows.length - 1 }, (_, i) => i + 1);
t = performance.now();
C.sortIndices(v, rows, [{ col: 1, dir: 'asc' }]);
console.log('sort text  ms', (performance.now() - t).toFixed(0));

v = Int32Array.from({ length: rows.length - 1 }, (_, i) => i + 1);
t = performance.now();
C.sortIndices(v, rows, [{ col: 3, dir: 'desc' }]);
console.log('sort num   ms', (performance.now() - t).toFixed(0));

t = performance.now();
const lj = new Array(rows.length);
for (let r = 1; r < rows.length; r++) lj[r] = rows[r].join('\u0000').toLowerCase();
console.log('lowerJoin  ms', (performance.now() - t).toFixed(0));

t = performance.now();
let m = 0;
const q = '城市7';
for (let r = 1; r < rows.length; r++) if (lj[r].includes(q)) m++;
console.log('search     ms', (performance.now() - t).toFixed(0), 'hits', m);

t = performance.now();
const ser = C.serializeCSV(rows, ',', '\n');
console.log('serialize  ms', (performance.now() - t).toFixed(0), 'roundtrip-ok', C.parseCSV(ser, ',').length === rows.length);