/*!
 * CSV Reader — core.js
 * Pure logic (no DOM): CSV parsing, delimiter detection, encoding decoding,
 * serialization, sorting and filter-condition compilation.
 * Works both in a browser (window.CsvCore) and in Node (module.exports).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.CsvCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var LF = 10, CR = 13;

  /* ---------------------------------------------------------------- *
   *  Delimiter helpers
   * ---------------------------------------------------------------- */

  // Turn what the user typed in the "custom delimiter" box into the real string.
  // Supports escapes: \t (tab) and \\ (backslash). Everything else is literal.
  function decodeDelimiterInput(str) {
    if (str == null) return '';
    var s = String(str);
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '\\' && i + 1 < s.length) {
        var nx = s[i + 1];
        if (nx === 't') { out += '\t'; i++; continue; }
        if (nx === '\\') { out += '\\'; i++; continue; }
      }
      out += ch;
    }
    return out;
  }

  /* ---------------------------------------------------------------- *
   *  Streaming-friendly CSV parser (RFC 4180 + lenient bits)
   * ---------------------------------------------------------------- */

  function CSVParser(text, delimiter, quote) {
    this.text = text;
    this.n = text.length;
    this.q = quote == null ? '"' : String(quote);
    this.qc = this.q.charCodeAt(0);
    this.i = 0;
    this.setDelimiter(delimiter);
  }

  CSVParser.prototype.setDelimiter = function (delimiter) {
    this.delim = delimiter && delimiter.length ? String(delimiter) : ',';
    this.dlen = this.delim.length;
    this.dc = this.delim.charCodeAt(0);
  };

  // Parse one record starting at this.i. Returns string[] or null at EOF.
  CSVParser.prototype.nextRecord = function () {
    var text = this.text, n = this.n, dlen = this.dlen, dc = this.dc, qc = this.qc;
    var i = this.i;
    if (i >= n) return null;
    var row = [];
    while (true) {
      var field;
      if (text.charCodeAt(i) === qc) {
        // ---- quoted field ----
        i++;
        var start = i;
        var parts = null;
        while (true) {
          var q = text.indexOf(this.q, i);
          if (q === -1) {
            // Unterminated quote: treat the rest of the text as field content.
            var tail = text.slice(start);
            field = parts === null ? tail : parts.join('') + tail;
            i = n;
            break;
          }
          if (q + 1 < n && text.charCodeAt(q + 1) === qc) {
            // Escaped quote ""
            if (parts === null) parts = [];
            parts.push(text.slice(start, q + 1));
            i = q + 2;
            start = i;
            continue;
          }
          // Closing quote
          var seg = text.slice(start, q);
          field = parts === null ? seg : parts.join('') + seg;
          i = q + 1;
          break;
        }
        // Lenient: anything between closing quote and delimiter / EOL is kept.
        var extraStart = i;
        if (dlen === 1) {
          while (i < n) {
            var c1 = text.charCodeAt(i);
            if (c1 === dc || c1 === LF || c1 === CR) break;
            i++;
          }
        } else {
          while (i < n) {
            var c2 = text.charCodeAt(i);
            if (c2 === LF || c2 === CR || text.startsWith(this.delim, i)) break;
            i++;
          }
        }
        if (i > extraStart) field += text.slice(extraStart, i);
      } else if (dlen === 1) {
        var s1 = i;
        while (i < n) {
          var c3 = text.charCodeAt(i);
          if (c3 === dc || c3 === LF || c3 === CR) break;
          i++;
        }
        field = text.slice(s1, i);
      } else {
        var s2 = i;
        while (i < n) {
          var c4 = text.charCodeAt(i);
          if (c4 === LF || c4 === CR || text.startsWith(this.delim, i)) break;
          i++;
        }
        field = text.slice(s2, i);
      }

      row.push(field);
      if (i >= n) break;

      var c = text.charCodeAt(i);
      if (c === LF || c === CR) {
        if (c === CR && i + 1 < n && text.charCodeAt(i + 1) === LF) i += 2;
        else i += 1;
        break;
      }
      // Delimiter
      i += dlen;
      if (i >= n) { row.push(''); break; } // trailing delimiter at EOF → empty last field
    }
    this.i = i;
    return row;
  };

  // Parse records until `budget` characters have been consumed (always finishes
  // the record it started). Appends to `sink`. Returns true when the input is done.
  CSVParser.prototype.step = function (budget, sink) {
    var stop = Math.min(this.n, this.i + budget);
    while (this.i < this.n && this.i < stop) {
      var rec = this.nextRecord();
      if (!rec) break;
      sink.push(rec);
    }
    return this.i >= this.n;
  };

  // Synchronous convenience wrapper.
  function parseCSV(text, delimiter, quote) {
    if (text == null) return [];
    var p = new CSVParser(text, delimiter, quote);
    var rows = [];
    while (p.i < p.n) {
      var r = p.nextRecord();
      if (!r) break;
      rows.push(r);
    }
    return rows;
  }

  /* ---------------------------------------------------------------- *
   *  Delimiter auto detection
   * ---------------------------------------------------------------- */

  function detectDelimiter(text, candidates) {
    candidates = candidates || [',', '\t', ';', '|'];
    if (!text) return ',';
    var sampleLen = Math.min(text.length, 262144);
    var truncated = text.length > sampleLen;
    var sample = text.slice(0, sampleLen);
    var best = null;
    for (var ci = 0; ci < candidates.length; ci++) {
      var cand = candidates[ci];
      var p = new CSVParser(sample, cand);
      var rows = [];
      while (rows.length < 50 && p.i < p.n) {
        var r = p.nextRecord();
        if (!r) break;
        rows.push(r);
      }
      if (truncated && rows.length) rows.pop(); // last record may be cut mid-way
      if (!rows.length) continue;
      var freq = new Map();
      var maxCols = 0;
      for (var i = 0; i < rows.length; i++) {
        var k = rows[i].length;
        freq.set(k, (freq.get(k) || 0) + 1);
        if (k > maxCols) maxCols = k;
      }
      if (maxCols < 2) continue;
      var consistent = freq.get(maxCols) / rows.length;
      // Consistency dominates; more columns and more records break ties.
      var score = consistent * 1000 + Math.min(maxCols, 40) * 0.5 + Math.min(rows.length, 50) * 0.01;
      if (!best || score > best.score + 1e-9) {
        best = { delimiter: cand, score: score, cols: maxCols, consistency: consistent };
      }
    }
    return best ? best.delimiter : ',';
  }

  /* ---------------------------------------------------------------- *
   *  Byte decoding
   * ---------------------------------------------------------------- */

  // label: 'auto' | 'utf-8' | 'gb18030' | 'utf-16le' | 'utf-16be' | 'big5' | 'shift_jis' | 'windows-1252' | 'euc-kr'
  function decodeBuffer(buffer, label) {
    var u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    var auto = !label || label === 'auto';
    var enc = label;
    var hadBOM = false;
    var text = null;

    if (auto) {
      if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) {
        enc = 'utf-8'; hadBOM = true;
      } else if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) {
        enc = 'utf-16le'; hadBOM = true;
      } else if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) {
        enc = 'utf-16be'; hadBOM = true;
      } else if (u8.length === 0) {
        enc = 'utf-8';
      } else {
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(u8);
          enc = 'utf-8';
        } catch (e1) {
          try {
            text = new TextDecoder('gb18030', { fatal: true }).decode(u8);
            enc = 'gb18030';
          } catch (e2) {
            enc = 'utf-8';
          }
        }
      }
    } else {
      if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) hadBOM = true;
      else if (u8.length >= 2 && ((u8[0] === 0xFF && u8[1] === 0xFE) || (u8[0] === 0xFE && u8[1] === 0xFF))) hadBOM = true;
    }

    if (text === null) {
      try {
        text = new TextDecoder(enc, { fatal: false }).decode(u8);
      } catch (e3) {
        enc = 'utf-8';
        text = new TextDecoder('utf-8').decode(u8);
      }
    }
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return { text: text, encoding: enc, hadBOM: hadBOM };
  }

  function detectEol(text) {
    if (!text) return '\n';
    var firstTerm = -1;
    var lim = Math.min(text.length, 1 << 16);
    for (var i = 0; i < lim; i++) {
      var c = text.charCodeAt(i);
      if (c === LF) return '\n';
      if (c === CR) return (i + 1 < text.length && text.charCodeAt(i + 1) === LF) ? '\r\n' : '\r';
    }
    // No terminator in the head sample: look for the first newline anywhere cheaply.
    var idx = text.indexOf('\n');
    if (idx !== -1) return (idx > 0 && text.charCodeAt(idx - 1) === CR) ? '\r\n' : '\n';
    return '\n';
  }

  /* ---------------------------------------------------------------- *
   *  Serialization (save back to CSV text)
   * ---------------------------------------------------------------- */

  function needsQuote(field, delim) {
    if (field === '') return false;
    if (field.indexOf(delim) !== -1) return true;
    if (field.indexOf('"') !== -1) return true;
    if (field.indexOf('\n') !== -1 || field.indexOf('\r') !== -1) return true;
    // Preserve significant leading / trailing whitespace.
    var f = field.charCodeAt(0), l = field.charCodeAt(field.length - 1);
    if (f === 32 || f === 9 || l === 32 || l === 9) return true;
    return false;
  }

  function escapeField(field, delim) {
    var s = field == null ? '' : String(field);
    if (s === '') return '';
    if (!needsQuote(s, delim)) return s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function serializeRecord(fields, delim) {
    var out = '';
    for (var i = 0; i < fields.length; i++) {
      if (i) out += delim;
      var s = fields[i] == null ? '' : String(fields[i]);
      if (s === '') continue;
      out += needsQuote(s, delim) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    return out;
  }

  function serializeCSV(rows, delim, eol) {
    delim = delim && delim.length ? delim : ',';
    eol = eol || '\n';
    var parts = new Array(rows.length);
    for (var i = 0; i < rows.length; i++) parts[i] = serializeRecord(rows[i], delim);
    return parts.length ? parts.join(eol) + eol : '';
  }

  /* ---------------------------------------------------------------- *
   *  Sorting helpers
   * ---------------------------------------------------------------- */

  var NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

  function parseNumberLoose(s) {
    if (s == null) return NaN;
    var t = typeof s === 'string' ? s.trim() : String(s).trim();
    if (!t || !NUM_RE.test(t)) return NaN;
    return +t;
  }

  var _collator = null;
  function getCollator() {
    if (!_collator) {
      try {
        _collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'variant' });
      } catch (e) {
        _collator = { compare: function (a, b) { return a < b ? -1 : a > b ? 1 : 0; } };
      }
    }
    return _collator;
  }

  function compareText(a, b) {
    return getCollator().compare(a, b);
  }

  // Sort `view` (Int32Array of row indices into `rows`) in place by multi-column spec.
  // spec: [{ col:number, dir:'asc'|'desc' }]. Empty cells always sort last.
  // Numbers compare numerically, other values use zh-CN collation with numeric=true.
  function sortIndices(view, rows, sortSpec) {
    var m = view.length;
    if (!m || !sortSpec || !sortSpec.length) return view;
    var collator = getCollator();

    var specs = [];
    for (var s = 0; s < sortSpec.length; s++) {
      var sp = sortSpec[s];
      var nums = new Float64Array(rows.length).fill(NaN); // NaN = not a number
      var col = sp.col;
      for (var k = 0; k < m; k++) {
        var r = view[k], row = rows[r];
        if (col < row.length) {
          var cell = row[col];
          if (cell) {
            var t = cell.trim();
            if (t && NUM_RE.test(t)) nums[r] = +t;
          }
        }
      }
      specs.push({ col: col, dir: sp.dir === 'desc' ? -1 : 1, nums: nums });
    }

    view.sort(function (a, b) {
      var ra = rows[a], rb = rows[b];
      for (var j = 0; j < specs.length; j++) {
        var sp = specs[j];
        var sa = sp.col < ra.length ? ra[sp.col] : '';
        var sb = sp.col < rb.length ? rb[sp.col] : '';
        var ea = sa === '', eb = sb === '';
        if (ea || eb) {
          if (ea && eb) continue;
          return ea ? 1 : -1; // blanks last in both directions
        }
        var na = sp.nums[a], nb = sp.nums[b];
        var rankA = na === na ? 0 : 1; // numbers rank before text
        var rankB = nb === nb ? 0 : 1;
        var c;
        // Numbers always come before text (in both directions), like a spreadsheet.
        if (rankA !== rankB) return rankA - rankB;
        if (rankA === 0) c = na < nb ? -1 : na > nb ? 1 : 0;
        else c = collator.compare(sa, sb);
        if (c !== 0) return c * sp.dir;
      }
      return a - b; // stable tie-break on original order
    });
    return view;
  }

  /* ---------------------------------------------------------------- *
   *  Filter conditions
   * ---------------------------------------------------------------- */

  var OPS = [
    { id: 'contains', label: '包含' },
    { id: 'notContains', label: '不包含' },
    { id: 'equals', label: '等于' },
    { id: 'notEquals', label: '不等于' },
    { id: 'startsWith', label: '开头是' },
    { id: 'endsWith', label: '结尾是' },
    { id: 'gt', label: '大于' },
    { id: 'gte', label: '大于等于' },
    { id: 'lt', label: '小于' },
    { id: 'lte', label: '小于等于' },
    { id: 'empty', label: '为空' },
    { id: 'notEmpty', label: '不为空' },
    { id: 'regex', label: '正则匹配' }
  ];

  function opNeedsValue(op) {
    return op !== 'empty' && op !== 'notEmpty';
  }

  function opLabel(op) {
    for (var i = 0; i < OPS.length; i++) if (OPS[i].id === op) return OPS[i].label;
    return op;
  }

  // Compile { op, val } into a predicate over a single cell string.
  // Returns null when the condition is incomplete / invalid (e.g. empty value or bad regex).
  function compileCondition(cond, caseSensitive) {
    var op = cond.op;
    var val = cond.val == null ? '' : String(cond.val);
    if (opNeedsValue(op) && val === '') return null;
    var low = caseSensitive ? val : val.toLowerCase();
    var num = parseNumberLoose(val);
    var re = null;
    if (op === 'regex') {
      try { re = new RegExp(val, caseSensitive ? '' : 'i'); } catch (e) { return null; }
    }
    return function (raw) {
      var v = raw == null ? '' : raw;
      switch (op) {
        case 'empty': return v === '';
        case 'notEmpty': return v !== '';
        case 'regex': return re.test(v);
        case 'contains': return (caseSensitive ? v : v.toLowerCase()).indexOf(low) !== -1;
        case 'notContains': return (caseSensitive ? v : v.toLowerCase()).indexOf(low) === -1;
        case 'equals': return (caseSensitive ? v : v.toLowerCase()) === low;
        case 'notEquals': return (caseSensitive ? v : v.toLowerCase()) !== low;
        case 'startsWith': return (caseSensitive ? v : v.toLowerCase()).lastIndexOf(low, 0) === 0;
        case 'endsWith': {
          var h = caseSensitive ? v : v.toLowerCase();
          return h.length >= low.length && h.lastIndexOf(low) === h.length - low.length;
        }
        case 'gt': case 'gte': case 'lt': case 'lte': {
          var nv = parseNumberLoose(v);
          var c;
          if (nv === nv && num === num) c = nv < num ? -1 : nv > num ? 1 : 0;
          else c = compareText(v, val);
          if (op === 'gt') return c > 0;
          if (op === 'gte') return c >= 0;
          if (op === 'lt') return c < 0;
          return c <= 0;
        }
      }
      return true;
    };
  }

  /* ---------------------------------------------------------------- *
   *  Misc helpers
   * ---------------------------------------------------------------- */

  // 0 → A, 25 → Z, 26 → AA ...
  function colLetter(index) {
    var s = '';
    var n = index;
    while (n >= 0) {
      s = String.fromCharCode(65 + (n % 26)) + s;
      n = Math.floor(n / 26) - 1;
    }
    return s;
  }

  return {
    CSVParser: CSVParser,
    parseCSV: parseCSV,
    decodeDelimiterInput: decodeDelimiterInput,
    detectDelimiter: detectDelimiter,
    decodeBuffer: decodeBuffer,
    detectEol: detectEol,
    needsQuote: needsQuote,
    escapeField: escapeField,
    serializeRecord: serializeRecord,
    serializeCSV: serializeCSV,
    parseNumberLoose: parseNumberLoose,
    compareText: compareText,
    sortIndices: sortIndices,
    OPS: OPS,
    opNeedsValue: opNeedsValue,
    opLabel: opLabel,
    compileCondition: compileCondition,
    colLetter: colLetter
  };
});