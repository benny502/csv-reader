'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core.js');

test('parse: basic LF, CRLF, CR and trailing newline', () => {
  assert.deepEqual(C.parseCSV('a,b\nc,d\n', ','), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(C.parseCSV('a,b\r\nc,d\r\n', ','), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(C.parseCSV('a,b\rc,d', ','), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(C.parseCSV('a,b', ','), [['a', 'b']]);
});

test('parse: empty input, blank lines, trailing delimiter', () => {
  assert.deepEqual(C.parseCSV('', ','), []);
  assert.deepEqual(C.parseCSV('\n', ','), [['']]);
  assert.deepEqual(C.parseCSV('a\n\n', ','), [['a'], ['']]);
  assert.deepEqual(C.parseCSV('a,b,\n', ','), [['a', 'b', '']]);
  assert.deepEqual(C.parseCSV('a,b,', ','), [['a', 'b', '']]);
  assert.deepEqual(C.parseCSV('\uFEFFa,b', ','), [['\uFEFFa', 'b']]); // BOM handled by decodeBuffer, parser stays literal
});

test('parse: quoted fields, escaped quotes, newlines and delimiters inside quotes', () => {
  const text = 'name,note\r\n"Smith, John","He said ""hi"""\r\n"multi\nline",plain\r\n"",end';
  assert.deepEqual(C.parseCSV(text, ','), [
    ['name', 'note'],
    ['Smith, John', 'He said "hi"'],
    ['multi\nline', 'plain'],
    ['', 'end'],
  ]);
});

test('parse: empty quoted field, only commas, lenient trailing junk after quote', () => {
  assert.deepEqual(C.parseCSV('"",""', ','), [['', '']]);
  assert.deepEqual(C.parseCSV(',,,', ','), [['', '', '', '']]);
  assert.deepEqual(C.parseCSV('"a"b,c', ','), [['ab', 'c']]);
  assert.deepEqual(C.parseCSV('"unterminated,rest', ','), [['unterminated,rest']]);
  assert.deepEqual(C.parseCSV('a"b,c', ','), [['a"b', 'c']]); // quote in the middle is literal
});

test('parse: custom single and multi-char delimiters', () => {
  assert.deepEqual(C.parseCSV('a\tb\tc\n1\t2\t3', '\t'), [['a', 'b', 'c'], ['1', '2', '3']]);
  assert.deepEqual(C.parseCSV('a;b;c', ';'), [['a', 'b', 'c']]);
  assert.deepEqual(C.parseCSV('a||b||c\n1||2||"3||x"', '||'), [['a', 'b', 'c'], ['1', '2', '3||x']]);
  assert.deepEqual(C.parseCSV('a::b::c', '::'), [['a', 'b', 'c']]);
  assert.deepEqual(C.parseCSV('a b c', ' '), [['a', 'b', 'c']]);
  // ',' inside a '||' file stays literal
  assert.deepEqual(C.parseCSV('1,2||3,4', '||'), [['1,2', '3,4']]);
});

test('decodeDelimiterInput', () => {
  assert.equal(C.decodeDelimiterInput('\\t'), '\t');
  assert.equal(C.decodeDelimiterInput('||'), '||');
  assert.equal(C.decodeDelimiterInput(' '), ' ');
  assert.equal(C.decodeDelimiterInput(''), '');
  assert.equal(C.decodeDelimiterInput('a\\\\tb'), 'a\\tb');
});

test('parse: streaming step() equals one-shot parseCSV for arbitrary budgets', () => {
  const text = 'a,b\n"x,""y""",z\n"1\n2",3\n\nlast,row';
  const expected = C.parseCSV(text, ',');
  for (const budget of [1, 2, 3, 5, 7, 16, 1000]) {
    const p = new C.CSVParser(text, ',');
    const rows = [];
    let guard = 0;
    while (!p.step(budget, rows)) { if (++guard > 10000) throw new Error('no progress'); }
    assert.deepEqual(rows, expected, `budget=${budget}`);
  }
});

test('detectDelimiter: comma / tab / semicolon / pipe', () => {
  assert.equal(C.detectDelimiter('a,b,c\n1,2,3\n4,5,6'), ',');
  assert.equal(C.detectDelimiter('a\tb\tc\n1\t2\t3'), '\t');
  assert.equal(C.detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(C.detectDelimiter('a|b|c\n1|2|3'), '|');
  // commas inside a semicolon-separated file must not fool detection
  assert.equal(C.detectDelimiter('name;city\n"Smith, John";"Paris, FR"\n"Doe, Jane";"Berlin, DE"'), ';');
  // single column data falls back to comma
  assert.equal(C.detectDelimiter('just\nsome\nlines'), ',');
  // quoted commas in a single-column CSV
  assert.equal(C.detectDelimiter('"a,b"\n"c,d"\n"e,f"'), ',');
  // ragged rows: most common column count wins
  assert.equal(C.detectDelimiter('h1|h2\n1|2\n3|4|extra\n5|6'), '|');
});

test('detectDelimiter: sample cut-off does not break detection', () => {
  const line = 'alpha,beta,gamma\n';
  const big = line.repeat(20000);
  assert.equal(C.detectDelimiter(big), ',');
  const tabbed = 'a\tb\tc\n'.repeat(30000);
  assert.equal(C.detectDelimiter(tabbed), '\t');
});

test('serialize: quoting rules and round-trip', () => {
  assert.equal(C.escapeField('plain', ','), 'plain');
  assert.equal(C.escapeField('a,b', ','), '"a,b"');
  assert.equal(C.escapeField('a"b', ','), '"a""b"');
  assert.equal(C.escapeField('a\nb', ','), '"a\nb"');
  assert.equal(C.escapeField('a\r\nb', ','), '"a\r\nb"');
  assert.equal(C.escapeField(' pad', ','), '" pad"');
  assert.equal(C.escapeField('pad ', ','), '"pad "');
  assert.equal(C.escapeField('', ','), '');
  assert.equal(C.escapeField('a|b', ','), 'a|b');
  assert.equal(C.escapeField('a||b', '||'), '"a||b"');

  const rows = [
    ['name', 'note', 'n'],
    ['Smith, John', 'He said "hi"', '42'],
    ['multi\nline', ' pad ', '-3.5'],
    ['', 'a||b', ''],
  ];
  const text = C.serializeCSV(rows, ',', '\r\n');
  assert.deepEqual(C.parseCSV(text, ','), rows);
  assert.ok(text.endsWith('\r\n'));

  const multi = C.serializeCSV(rows, '||', '\n');
  assert.deepEqual(C.parseCSV(multi, '||'), rows);

  assert.equal(C.serializeCSV([], ',', '\n'), '');
  assert.equal(C.serializeCSV([['a', 'b'], ['1', '2']], ',', '\n'), 'a,b\n1,2\n');
});

test('decodeBuffer: UTF-8, UTF-8 BOM, UTF-16LE, UTF-16BE, GB18030 fallback', () => {
  const utf8 = new TextEncoder().encode('姓名,年龄\n张三,20\n');
  let r = C.decodeBuffer(utf8, 'auto');
  assert.equal(r.encoding, 'utf-8');
  assert.equal(r.hadBOM, false);
  assert.equal(r.text, '姓名,年龄\n张三,20\n');

  const bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...utf8]);
  r = C.decodeBuffer(bom, 'auto');
  assert.equal(r.encoding, 'utf-8');
  assert.equal(r.hadBOM, true);
  assert.equal(r.text.charCodeAt(0) === 0xFEFF, false);
  assert.ok(r.text.startsWith('姓名'));

  // UTF-16LE with BOM: FF FE + code units
  const s = 'a,b\n中,文\n';
  const le = new Uint8Array(2 + s.length * 2);
  le[0] = 0xFF; le[1] = 0xFE;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); le[2 + i * 2] = c & 0xFF; le[2 + i * 2 + 1] = c >> 8; }
  r = C.decodeBuffer(le, 'auto');
  assert.equal(r.encoding, 'utf-16le');
  assert.equal(r.hadBOM, true);
  assert.equal(r.text, s);

  // UTF-16BE with BOM
  const be = new Uint8Array(2 + s.length * 2);
  be[0] = 0xFE; be[1] = 0xFF;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); be[2 + i * 2] = c >> 8; be[2 + i * 2 + 1] = c & 0xFF; }
  r = C.decodeBuffer(be, 'auto');
  assert.equal(r.encoding, 'utf-16be');
  assert.equal(r.text, s);

  // GBK bytes for "中文" (D6 D0 CE C4) + ASCII, invalid UTF-8 → gb18030
  const gbk = new Uint8Array([0xD6, 0xD0, 0xCE, 0xC4, 0x2C, 0x61, 0x0A]);
  r = C.decodeBuffer(gbk, 'auto');
  assert.equal(r.encoding, 'gb18030');
  assert.equal(r.text, '中文,a\n');
});

test('sortIndices: numeric vs text, blanks last, desc, natural order', () => {
  const rows = [
    ['name', 'score'],
    ['b', '10'],
    ['a', '2'],
    ['c', ''],
    ['d', '100'],
    ['e', 'x'],
    ['f', '-1.5'],
  ];
  const base = [1, 2, 3, 4, 5, 6];
  // asc: numbers first numeric asc, then text, blanks last
  let v = C.sortIndices(Int32Array.from(base), rows, [{ col: 1, dir: 'asc' }]);
  assert.deepEqual(Array.from(v, i => rows[i][0]), ['f', 'a', 'b', 'd', 'e', 'c']);
  // desc: numeric desc first, then text, blanks still last
  v = C.sortIndices(Int32Array.from(base), rows, [{ col: 1, dir: 'desc' }]);
  assert.deepEqual(Array.from(v, i => rows[i][0]), ['d', 'b', 'a', 'f', 'e', 'c']);

  const natural = [['n'], ['item10'], ['item2'], ['item1'], ['Item20'], ['']];
  v = C.sortIndices(Int32Array.from([0, 1, 2, 3, 4, 5]), natural, [{ col: 0, dir: 'asc' }]);
  assert.deepEqual(Array.from(v, i => natural[i][0]), ['item1', 'item2', 'item10', 'Item20', 'n', '']);
});

test('sortIndices: multi-column and stability', () => {
  const rows = [
    ['grp', 'val', 'id'],
    ['b', '2', '1'],
    ['a', '2', '2'],
    ['a', '1', '3'],
    ['b', '1', '4'],
    ['a', '1', '5'], // ties with id 3 keep original order
    ['a', '', '6'],
  ];
  const v = C.sortIndices(Int32Array.from([1, 2, 3, 4, 5, 6]), rows, [
    { col: 0, dir: 'asc' }, { col: 1, dir: 'desc' },
  ]);
  assert.deepEqual(Array.from(v, i => rows[i][2]), ['2', '3', '5', '6', '1', '4']);
});

test('sortIndices: missing cells treated as empty, numeric-looking with spaces', () => {
  const rows = [['a', '5'], ['b'], ['c', ' 10 '], ['d', '']];
  const v = C.sortIndices(Int32Array.from([0, 1, 2, 3]), rows, [{ col: 1, dir: 'asc' }]);
  assert.deepEqual(Array.from(v, i => rows[i][0]), ['a', 'c', 'b', 'd']);
});

test('compileCondition: all operators', () => {
  const t = (op, val, cs = false) => {
    const fn = C.compileCondition({ op, val }, cs);
    assert.ok(fn, `compile ${op} ${val}`);
    return fn;
  };
  assert.equal(t('contains', 'ab')('xABy'), true);
  assert.equal(t('contains', 'ab', true)('xABy'), false);
  assert.equal(t('notContains', 'ab')('xyz'), true);
  assert.equal(t('equals', 'Ab')('aB'), true);
  assert.equal(t('notEquals', 'ab')('aB'), false);
  assert.equal(t('startsWith', 'he')('Hello'), true);
  assert.equal(t('endsWith', 'lo')('Hello'), true);
  assert.equal(t('endsWith', 'hello')('hell'), false);
  assert.equal(t('gt', '9')('10'), true);       // numeric compare
  assert.equal(t('gt', '9')('8'), false);
  assert.equal(t('gte', '10')('10.0'), true);
  assert.equal(t('lt', '10')('9.99'), true);
  assert.equal(t('lte', '10')('10.5'), false);
  assert.equal(t('gt', 'b')('cat'), true);      // text compare fallback
  assert.equal(t('empty', '')(''), true);
  assert.equal(t('empty', '')('0'), false);
  assert.equal(t('notEmpty', '')(' '), true);
  assert.equal(t('regex', '^\\d+$')('123'), true);
  assert.equal(t('regex', '^\\d+$')('12a'), false);
  assert.equal(C.compileCondition({ op: 'contains', val: '' }, false), null);
  assert.equal(C.compileCondition({ op: 'regex', val: '[' }, false), null);
  assert.ok(C.compileCondition({ op: 'empty', val: '' }, false));
});

test('colLetter', () => {
  assert.equal(C.colLetter(0), 'A');
  assert.equal(C.colLetter(25), 'Z');
  assert.equal(C.colLetter(26), 'AA');
  assert.equal(C.colLetter(27), 'AB');
  assert.equal(C.colLetter(701), 'ZZ');
  assert.equal(C.colLetter(702), 'AAA');
});

test('detectEol', () => {
  assert.equal(C.detectEol('a,b\nc,d'), '\n');
  assert.equal(C.detectEol('a,b\r\nc,d'), '\r\n');
  assert.equal(C.detectEol('a,b\rc,d'), '\r');
  assert.equal(C.detectEol('single'), '\n');
});