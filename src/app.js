/*!
 * CSV Reader — app.js
 * UI state, rendering and interactions. Depends on window.CsvCore.
 */
(function () {
  'use strict';

  var C = window.CsvCore;
  var H = window.CsvHost || { isDesktop: false };
  var $ = function (id) { return document.getElementById(id); };
  var encoder = new TextEncoder();

  function errText(e) {
    if (e == null) return '未知错误';
    if (typeof e === 'string') return e;
    return e.message ? String(e.message) : String(e);
  }
  function baseName(p) {
    if (!p) return '';
    var parts = String(p).split(/[\\/]/);
    return parts[parts.length - 1] || String(p);
  }

  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escHtml(s) { return String(s).replace(/[&<>"']/g, function (m) { return ESC_MAP[m]; }); }
  function escAttr(s) { return String(s).replace(/[&<>"'\r\n]/g, function (m) { return (m === '\r' || m === '\n') ? ' ' : ESC_MAP[m]; }); }
  function fmt(n) { return Number(n).toLocaleString('en-US'); }
  function fmtBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }
  function yieldPaint() { return new Promise(function (r) { setTimeout(r, 16); }); }

  var FUNNEL_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M2 3h12L9.4 8.3V13l-2.8-1.3V8.3L2 3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';

  var ENC_NAMES = {
    'utf-8': 'UTF-8', 'gb18030': 'GB18030', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE',
    'big5': 'Big5', 'shift_jis': 'Shift_JIS', 'windows-1252': 'Windows-1252', 'euc-kr': 'EUC-KR'
  };

  /* ---------------------------------------------------------------- *
   *  State & tabs
   *   每个标签页拥有独立的文档状态（数据、分隔符/编码、排序、筛选、
   *   分页、编辑/撤销栈、dirty 标记等）；全局 state 始终指向当前标签页。
   * ---------------------------------------------------------------- */

  var canSavePicker = false;
  var tabs = [];            // [{ id, state, scrollTop }]
  var activeTabId = 0;
  var nextTabId = 1;

  function createState(inherit) {
    return {
      loaded: false,
      fileName: '',
      filePath: '',           // 桌面壳下的真实文件路径（浏览器模式为空）
      fileSize: 0,
      fileHandle: null,
      canSavePicker: canSavePicker,
      rawBuffer: null,        // original bytes of the opened file (for re-parse)
      loadedEncoding: 'utf-8',
      hadBOM: false,
      eol: '\n',
      delimiter: ',',
      rows: [],
      hasHeader: inherit ? inherit.hasHeader !== false : true,
      colCount: 0,
      parseMs: 0,
      // view state
      sortSpec: [],
      filters: [],            // [{ col, op, val }]
      globalQuery: '',
      caseSensitive: inherit ? !!inherit.caseSensitive : false,
      useRegex: inherit ? !!inherit.useRegex : false,
      regexError: '',
      view: null,             // null = identity (original order), else Int32Array of row indices
      total: 0,
      page: 1,
      pageSize: inherit ? (inherit.pageSize || 200) : 200,
      // edit state
      dirty: false,
      editing: null,
      selected: null,
      lowerJoin: [],          // per-row lowercase joined cache for case-insensitive search
      undoStack: [],
      redoStack: [],
      schemaVersion: 0,
      // toolbar memory (for reverting when a re-parse is cancelled)
      selEnc: 'auto', selDelim: 'auto', selCustom: '',
      // per-tab toolbar modes (restored when switching tabs)
      encMode: 'auto', delimMode: 'auto', customDelimRaw: ''
    };
  }

  var state = createState(null);

  var dom = {};
  var loadToken = 0;
  var headerClickSnapshot = null;
  var toastTimer = null;
  var searchTimer = null;

  function findTab(id) {
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === id) return tabs[i];
    return null;
  }
  function anyDirty() {
    for (var i = 0; i < tabs.length; i++) if (tabs[i].state.dirty) return true;
    return false;
  }

  function hasData() { return state.loaded && state.rows.length > 0; }
  function ds() { return state.hasHeader ? 1 : 0; }

  function colName(c) {
    if (state.hasHeader && state.rows.length && c < state.rows[0].length && state.rows[0][c] !== '') return state.rows[0][c];
    return C.colLetter(c);
  }

  function delimShort(d) {
    if (d === ',') return '逗号 ,';
    if (d === '\t') return '制表符 Tab';
    if (d === ';') return '分号 ;';
    if (d === '|') return '竖线 |';
    if (d === ' ') return '空格';
    return '“' + d + '”';
  }

  function rebuildColumns() {
    var rows = state.rows;
    var cc = 0;
    for (var i = 0; i < rows.length; i++) if (rows[i].length > cc) cc = rows[i].length;
    if (cc === 0) cc = rows.length ? 1 : 0;
    if (state.hasHeader && rows.length) {
      var h = rows[0];
      while (h.length < cc) h.push('');
    }
    state.colCount = cc;
  }

  /* ---------------------------------------------------------------- *
   *  Toast / busy helpers
   * ---------------------------------------------------------------- */

  function toast(msg) {
    var el = dom.toast;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2400);
  }

  function setBusy(text, ratio) {
    dom.busy.hidden = false;
    dom.busyText.textContent = text;
    var indet = ratio == null || ratio < 0;
    dom.busyBar.classList.toggle('indeterminate', indet);
    if (!indet) dom.busyFill.style.width = Math.max(0, Math.min(1, ratio)) * 100 + '%';
  }

  function hideBusy() { dom.busy.hidden = true; }

  function setDirty(v) {
    state.dirty = !!v;
    dom.dirtyBadge.hidden = !state.dirty;
    updateTitle();
    renderTabs();
    syncHostDirty();
  }

  function updateTitle() {
    var t = '';
    if (state.fileName && state.loaded) t = (state.dirty ? '● ' : '') + state.fileName + ' — ';
    document.title = t + 'CSV Reader — 轻量 CSV 编辑器';
    if (H.setTitle) H.setTitle(t + 'CSV Reader');
  }

  // 只要还有任意标签页未保存，桌面壳关闭窗口时就需要确认
  function syncHostDirty() {
    if (H.setDirty) H.setDirty(anyDirty());
  }

  /* ---------------------------------------------------------------- *
   *  Tabs
   * ---------------------------------------------------------------- */

  function renderTabs() {
    var bar = dom.tabbar, list = dom.tabList;
    if (!bar || !list) return;
    bar.hidden = tabs.length === 0;
    if (!tabs.length) { list.innerHTML = ''; return; }
    var html = '';
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i], s = t.state;
      var active = t.id === activeTabId;
      var nm = s.loaded ? (s.fileName || '未命名.csv') : '新标签页';
      var tip = (s.filePath || nm) + (s.dirty ? '（有未保存的修改）' : '');
      html += '<div class="tab' + (active ? ' active' : '') + (s.dirty ? ' is-dirty' : '') + '" role="tab" aria-selected="' + active +
        '" data-tab="' + t.id + '" tabindex="' + (active ? '0' : '-1') + '" title="' + escAttr(tip) + '">' +
        '<span class="tab-dirty" aria-hidden="true">●</span>' +
        '<span class="tab-name">' + escHtml(nm) + '</span>' +
        '<button class="tab-close" data-close="' + t.id + '" tabindex="-1" aria-label="关闭 ' + escAttr(nm) + '" title="关闭标签页">✕</button>' +
        '</div>';
    }
    list.innerHTML = html;
    var act = list.querySelector('.tab.active');
    if (act) {
      var lr = list.getBoundingClientRect(), ar = act.getBoundingClientRect();
      if (ar.left < lr.left) list.scrollLeft -= (lr.left - ar.left) + 4;
      else if (ar.right > lr.right) list.scrollLeft += (ar.right - lr.right) + 4;
    }
  }

  // 把当前标签页的工具栏选项同步到 DOM（切换标签页 / 新建标签页后调用）
  function syncToolbarFromState() {
    var s = state;
    dom.encodingSelect.value = s.encMode || 'auto';
    dom.delimSelect.value = s.delimMode || 'auto';
    dom.delimSelect.options[0].textContent = (s.delimMode === 'auto' && s.loaded)
      ? '自动检测（' + delimShort(s.delimiter) + '）' : '自动检测';
    dom.customDelim.value = s.customDelimRaw || '';
    dom.customDelim.hidden = (s.delimMode || 'auto') !== 'custom';
    dom.hasHeader.checked = s.hasHeader !== false;
    dom.searchInput.value = s.globalQuery || '';
    dom.searchClear.hidden = !s.globalQuery;
    dom.chkCase.checked = !!s.caseSensitive;
    dom.chkRegex.checked = !!s.useRegex;
    dom.pageSize.value = String(s.pageSize || 200);
    dom.dirtyBadge.hidden = !s.dirty;
  }

  // 新建标签页；继承当前标签页的显示偏好（首行表头 / 大小写 / 正则 / 每页行数）
  function addTab() {
    flushSearchDebounce();
    var s = createState(state);
    var tab = { id: nextTabId++, state: s, scrollTop: 0 };
    tabs.push(tab);
    activeTabId = tab.id;
    state = s;
    syncToolbarFromState();
    renderTabs();
    return tab;
  }

  function resetToEmptyState(prefs) {
    activeTabId = 0;
    state = createState(prefs || null);
    syncToolbarFromState();
    renderAll();
    updateTitle();
  }

  // 解析失败时静默移除刚建的空标签页，并回到之前的标签页
  function removeTabQuiet(id, fallbackId) {
    var idx = -1;
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === id) { idx = i; break; }
    if (idx < 0) return;
    var tab = tabs[idx];
    clearTimeout(searchTimer); searchTimer = null;
    tabs.splice(idx, 1);
    if (activeTabId === id) {
      var fb = fallbackId ? findTab(fallbackId) : null;
      var next = fb || tabs[idx] || tabs[idx - 1] || null;
      if (next) {
        activeTabId = next.id;
        state = next.state;
        syncToolbarFromState();
        renderAll();
        updateTitle();
        dom.tablewrap.scrollTop = next.scrollTop || 0;
      } else {
        resetToEmptyState(tab.state);
      }
    }
    renderTabs();
    syncHostDirty();
  }

  // 把尚在防抖等待中的搜索词立即应用到当前标签页
  function flushSearchDebounce() {
    if (!searchTimer) return;
    clearTimeout(searchTimer);
    searchTimer = null;
    if (state.loaded && dom.searchInput.value !== state.globalQuery) {
      state.globalQuery = dom.searchInput.value;
      computeView();
      clampPage();
    }
  }

  function switchTab(id) {
    if (!id || id === activeTabId) return;
    if (dom.busy && !dom.busy.hidden) return; // 加载 / 排序进行中不切换
    var tab = findTab(id);
    if (!tab) return;
    var cur = findTab(activeTabId);
    if (state.editing) commitEdit();
    flushSearchDebounce();
    if (cur) cur.scrollTop = dom.tablewrap.scrollTop;
    if (state.editing) { state.editing.done = true; state.editing = null; }
    activeTabId = tab.id;
    state = tab.state;
    syncToolbarFromState();
    renderAll();
    updateTitle();
    dom.tablewrap.scrollTop = tab.scrollTop || 0;
  }

  function closeTab(id, force) {
    var idx = -1;
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === id) { idx = i; break; }
    if (idx < 0) return false;
    if (dom.busy && !dom.busy.hidden && id === activeTabId) return false;
    var tab = tabs[idx], s = tab.state;
    if (s.editing) { s.editing.done = true; s.editing = null; }
    if (s.dirty && !force) {
      var nm = s.fileName || '未命名.csv';
      if (!confirm('“' + nm + '” 有未保存的修改，关闭标签页将丢弃这些修改。\n确定关闭吗？')) return false;
    }
    var wasActive = tab.id === activeTabId;
    if (wasActive) { clearTimeout(searchTimer); searchTimer = null; }
    tabs.splice(idx, 1);
    if (wasActive) {
      var next = tabs[idx] || tabs[idx - 1] || null; // 优先激活右侧相邻标签
      if (next) {
        activeTabId = next.id;
        state = next.state;
        syncToolbarFromState();
        renderAll();
        updateTitle();
        dom.tablewrap.scrollTop = next.scrollTop || 0;
      } else {
        resetToEmptyState(s);
      }
    }
    renderTabs();
    syncHostDirty();
    return true;
  }

  function cycleTab(dir) {
    if (tabs.length < 2) return;
    var idx = 0;
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === activeTabId) { idx = i; break; }
    var next = (idx + dir + tabs.length) % tabs.length;
    switchTab(tabs[next].id);
  }

  /* ---------------------------------------------------------------- *
   *  Loading / decoding / parsing
   * ---------------------------------------------------------------- */

  async function requestOpenFile(file, handle) {
    await openFromFileObject(file, handle || null);
  }

  // 统一的「已有字节」入口：网页版 File、桌面壳路径读取都走这里。每个文件在新标签页中打开。
  async function openBytes(buf, meta) {
    // 桌面端：同一路径已在某标签页打开且没有未保存修改时，直接切到该标签页
    if (meta.path) {
      for (var i = 0; i < tabs.length; i++) {
        var ts = tabs[i].state;
        if (ts.loaded && ts.filePath && ts.filePath === meta.path && !ts.dirty) {
          hideBusy();
          switchTab(tabs[i].id);
          return true;
        }
      }
    }
    var prevId = activeTabId;
    var tab = addTab();
    // Fresh file: reset toolbar overrides to auto-detect.
    dom.encodingSelect.value = 'auto';
    dom.delimSelect.value = 'auto';
    dom.customDelim.hidden = true;
    dom.customDelim.value = '';
    state.fileName = meta.name || '未命名.csv';
    state.filePath = meta.path || '';
    state.rawBuffer = buf;
    state.fileSize = meta.size != null ? meta.size : (buf.byteLength != null ? buf.byteLength : (buf.length || 0));
    state.fileHandle = meta.handle || null;
    var ok = await resetAndParse();
    if (!ok) { removeTabQuiet(tab.id, prevId); return false; }
    setDirty(false);
    return true;
  }

  async function openFromFileObject(file, handle) {
    setBusy('读取文件…', -1);
    await yieldPaint();
    var buf;
    try {
      buf = await file.arrayBuffer();
    } catch (e) {
      hideBusy();
      toast('读取文件失败：' + errText(e));
      return;
    }
    await openBytes(buf, { name: file.name, path: '', handle: handle || null, size: file.size });
  }

  // 桌面壳：按路径打开（文件关联 / 第二实例 / 系统拖放 / 原生对话框）
  async function openHostPath(path) {
    if (!path) return;
    setBusy('读取文件…', -1);
    await yieldPaint();
    var res;
    try {
      res = await H.readPath(path);
    } catch (e) {
      hideBusy();
      toast('打开失败：' + errText(e));
      return;
    }
    await openBytes(res.bytes, { name: res.name || baseName(res.path || path), path: res.path || path });
  }

  async function openFileDialog() {
    if (H.isDesktop) {
      var picked;
      try {
        picked = await H.openFile();
      } catch (e) {
        toast('打开失败：' + errText(e));
        return;
      }
      if (!picked) return;
      await openBytes(picked.bytes, { name: picked.name || baseName(picked.path), path: picked.path });
      return;
    }
    if (typeof window.showOpenFilePicker === 'function') {
      try {
        var handles = await window.showOpenFilePicker({ multiple: false });
        var h = handles[0];
        var f = await h.getFile();
        await openFromFileObject(f, h);
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        console.warn('showOpenFilePicker 失败，回退到文件选择框', e);
      }
    }
    dom.fileInput.value = '';
    dom.fileInput.click();
  }

  // Decode + detect delimiter + parse current rawBuffer. Resets view/edit state on success.
  async function resetAndParse() {
    var token = ++loadToken;
    setBusy('解码…', -1);
    await yieldPaint();
    if (token !== loadToken) return false;
    var t0 = performance.now();

    var dec;
    try {
      dec = C.decodeBuffer(state.rawBuffer, dom.encodingSelect.value);
    } catch (e) {
      hideBusy();
      toast('解码失败：' + ((e && e.message) || e));
      return false;
    }
    var text = dec.text;
    state.loadedEncoding = dec.encoding;
    state.hadBOM = dec.hadBOM;

    var dmode = dom.delimSelect.value;
    var delim;
    if (dmode === 'auto') {
      delim = C.detectDelimiter(text);
      dom.delimSelect.options[0].textContent = '自动检测（' + delimShort(delim) + '）';
    } else {
      dom.delimSelect.options[0].textContent = '自动检测';
      if (dmode === 'custom') {
        delim = C.decodeDelimiterInput(dom.customDelim.value) || ',';
      } else {
        delim = C.decodeDelimiterInput(dmode) || ',';
      }
    }
    state.delimiter = delim;
    state.eol = C.detectEol(text);

    var rows = [];
    var parser = new C.CSVParser(text, delim, '"');
    setBusy('解析中…', 0);
    await new Promise(function (resolve) {
      function chunk() {
        if (token !== loadToken) { resolve(); return; }
        var s = performance.now();
        while (parser.i < parser.n) {
          parser.step(120000, rows);
          if (performance.now() - s > 14) break;
        }
        if (parser.i >= parser.n) { resolve(); return; }
        setBusy('解析中…', parser.n ? parser.i / parser.n : 1);
        setTimeout(chunk, 0);
      }
      setTimeout(chunk, 0);
    });
    if (token !== loadToken) return false;

    state.parseMs = performance.now() - t0;
    state.rows = rows;
    state.loaded = true;
    state.lowerJoin = [];
    state.sortSpec = [];
    state.filters = [];
    state.globalQuery = '';
    dom.searchInput.value = '';
    dom.searchClear.hidden = true;
    state.view = null;
    state.total = 0;
    state.page = 1;
    state.selected = null;
    state.editing = null;
    state.undoStack = [];
    state.redoStack = [];
    state.schemaVersion++;
    // remember toolbar choices for cancel-revert & per-tab restore
    state.selEnc = dom.encodingSelect.value;
    state.selDelim = dom.delimSelect.value;
    state.selCustom = dom.customDelim.value;
    state.encMode = state.selEnc;
    state.delimMode = state.selDelim;
    state.customDelimRaw = state.selCustom;

    rebuildColumns();
    computeView();
    clampPage();
    hideBusy();
    renderAll();
    return true;
  }

  function restoreToolbar() {
    dom.encodingSelect.value = state.selEnc;
    dom.delimSelect.value = state.selDelim;
    dom.customDelim.value = state.selCustom;
    dom.customDelim.hidden = state.selDelim !== 'custom';
  }

  async function reparseFromSettings() {
    if (!state.rawBuffer) return;
    if (state.dirty && hasData()) {
      if (!confirm('更改分隔符 / 编码会重新解析原文件，并丢弃未保存的修改。\n确定继续吗？')) { restoreToolbar(); return; }
    }
    var ok = await resetAndParse();
    if (ok) setDirty(false);
  }

  // Adopt a text (paste / new / tests) as an untitled dataset in a new tab.
  async function adoptText(text, name, markDirty) {
    var bytes = encoder.encode(text);
    var prevId = activeTabId;
    var tab = addTab();
    dom.encodingSelect.value = 'utf-8';
    dom.delimSelect.value = 'auto';
    dom.customDelim.hidden = true;
    dom.customDelim.value = '';
    state.rawBuffer = bytes.buffer;
    state.fileName = name || '未命名.csv';
    state.filePath = '';
    state.fileSize = bytes.length;
    state.fileHandle = null;
    var ok = await resetAndParse();
    if (ok) setDirty(!!markDirty);
    else removeTabQuiet(tab.id, prevId);
    return ok;
  }

  /* ---------------------------------------------------------------- *
   *  View computation: filter -> sort -> paginate
   * ---------------------------------------------------------------- */

  function buildMatcher() {
    var compiled = [];
    for (var i = 0; i < state.filters.length; i++) {
      var f = state.filters[i];
      if (f.col < 0 || f.col >= state.colCount) continue;
      var fn = C.compileCondition({ op: f.op, val: f.val }, state.caseSensitive);
      if (fn) compiled.push({ col: f.col, fn: fn });
    }
    var rawQ = state.globalQuery;
    var hasQ = rawQ.trim() !== '';
    var regex = null, regexErr = '';
    if (hasQ && state.useRegex) {
      try { regex = new RegExp(rawQ, state.caseSensitive ? '' : 'i'); }
      catch (e) { regexErr = e.message; }
    }
    state.regexError = regexErr;
    var useQ = hasQ && (!state.useRegex || !!regex);
    if (!useQ && compiled.length === 0) return null;

    var cs = state.caseSensitive;
    var qLower = useQ && !regex ? (cs ? rawQ : rawQ.toLowerCase()) : '';
    var rowsCache = state.rows;
    return function (rowIdx, row) {
      if (useQ) {
        if (regex) {
          var hit = false;
          for (var c = 0; c < row.length; c++) {
            if (regex.test(row[c])) { hit = true; break; }
          }
          if (!hit) return false;
        } else if (cs) {
          var hit2 = false;
          for (var c2 = 0; c2 < row.length; c2++) {
            if (row[c2].indexOf(rawQ) !== -1) { hit2 = true; break; }
          }
          if (!hit2) return false;
        } else {
          var lj = state.lowerJoin[rowIdx];
          if (lj === undefined) {
            lj = row.join('\u0000').toLowerCase();
            state.lowerJoin[rowIdx] = lj;
          }
          if (lj.indexOf(qLower) === -1) return false;
        }
      }
      for (var k = 0; k < compiled.length; k++) {
        var cf = compiled[k];
        var v = cf.col < row.length ? row[cf.col] : '';
        if (!cf.fn(v)) return false;
      }
      return true;
    };
  }

  function computeView() {
    var rows = state.rows, d = ds();
    var n = Math.max(0, rows.length - d);
    if (!state.loaded) { state.view = null; state.total = 0; state.regexError = ''; return; }
    var matcher = buildMatcher();
    var specs = state.sortSpec;
    if (!matcher && specs.length === 0) {
      state.view = null;
      state.total = n;
      return;
    }
    var arr = new Int32Array(n);
    var m = 0;
    if (matcher) {
      for (var r = d; r < rows.length; r++) if (matcher(r, rows[r])) arr[m++] = r;
    } else {
      for (var r2 = 0; r2 < n; r2++) arr[r2] = d + r2;
      m = n;
    }
    var out = arr.subarray(0, m);
    if (specs.length) C.sortIndices(out, rows, specs);
    state.view = out;
    state.total = m;
  }

  function totalPages() { return Math.max(1, Math.ceil(state.total / state.pageSize)); }

  function clampPage() {
    var tp = totalPages();
    if (state.page > tp) state.page = tp;
    if (state.page < 1) state.page = 1;
  }

  // Recompute view + render. Shows a busy overlay first when the dataset is large.
  async function applyViewChange(opts, heavyLabel) {
    opts = opts || {};
    var heavy = state.rows.length > 120000;
    if (heavy) {
      setBusy(heavyLabel || '处理中…', -1);
      await yieldPaint();
    }
    computeView();
    if (!opts.keepPage) state.page = 1;
    clampPage();
    if (state.editing) { state.editing.done = true; state.editing = null; }
    renderAll();
    if (heavy) hideBusy();
  }

  /* ---------------------------------------------------------------- *
   *  Rendering
   * ---------------------------------------------------------------- */

  function renderAll() {
    renderTabs();
    renderHeader();
    renderFilterColOptions();
    renderChips();
    renderBody();
    renderStats();
    renderRegexError();
    updateToolbarState();
    updateUndoButtons();
  }

  function renderHeader() {
    var thead = dom.thead;
    if (!state.loaded || state.colCount === 0) { thead.innerHTML = ''; return; }
    var multi = state.sortSpec.length > 1;
    var html = '<tr><th class="rownum" title="原始行号">#</th>';
    for (var c = 0; c < state.colCount; c++) {
      var name = colName(c);
      var si = -1;
      for (var i = 0; i < state.sortSpec.length; i++) if (state.sortSpec[i].col === c) { si = i; break; }
      var sp = si >= 0 ? state.sortSpec[si] : null;
      var hasF = false;
      for (var k = 0; k < state.filters.length; k++) if (state.filters[k].col === c) { hasF = true; break; }
      var ind = sp ? (sp.dir === 'asc' ? '▲' : '▼') : '';
      var prio = sp && multi ? '<span class="prio">' + (si + 1) + '</span>' : '';
      var tip = name + '\n单击：升序 → 降序 → 取消　·　Shift+单击：多列排序' +
        (state.hasHeader ? '\n双击列名：重命名' : '') + '\n点右侧漏斗：筛选此列';
      html += '<th class="colhead' + (sp ? ' sorted' : '') + '" data-c="' + c + '" title="' + escAttr(tip) + '">' +
        '<span class="th-inner"><span class="th-name">' + escHtml(name) + '</span>' +
        '<span class="sort-ind">' + ind + prio + '</span>' +
        '<button class="th-filter' + (hasF ? ' on' : '') + '" data-filter-col="' + c + '" tabindex="-1" title="筛选此列">' + FUNNEL_SVG + '</button>' +
        '</span></th>';
    }
    html += '<th class="rowact" title="删除行"></th></tr>';
    thead.innerHTML = html;
  }

  function currentHighlight() {
    var q = state.globalQuery;
    if (!state.loaded || q.trim() === '' || state.regexError) return null;
    if (state.useRegex) {
      try { return { regex: new RegExp(q, 'g' + (state.caseSensitive ? '' : 'i')) }; }
      catch (e) { return null; }
    }
    return { needle: q, cs: state.caseSensitive };
  }

  function highlightHtml(text, hl) {
    if (!text) return '';
    if (hl.regex) {
      var out = '', last = 0, m, guard = 0;
      hl.regex.lastIndex = 0;
      while ((m = hl.regex.exec(text)) !== null) {
        if (m[0].length === 0) {
          hl.regex.lastIndex++;
          if (hl.regex.lastIndex > text.length) break;
          continue;
        }
        if (m.index > last) out += escHtml(text.slice(last, m.index));
        out += '<mark>' + escHtml(m[0]) + '</mark>';
        last = m.index + m[0].length;
        if (++guard > 300) break;
      }
      if (last < text.length) out += escHtml(text.slice(last));
      return out;
    }
    var needle = hl.cs ? hl.needle : hl.needle.toLowerCase();
    var hay = hl.cs ? text : text.toLowerCase();
    if (needle === '' || hay.indexOf(needle) === -1) return escHtml(text);
    var res = '', pos = 0;
    while (true) {
      var i = hay.indexOf(needle, pos);
      if (i === -1) { res += escHtml(text.slice(pos)); break; }
      res += escHtml(text.slice(pos, i)) + '<mark>' + escHtml(text.slice(i, i + needle.length)) + '</mark>';
      pos = i + needle.length;
      if (pos >= hay.length) break;
    }
    return res;
  }

  function renderBody() {
    var grid = dom.grid, tbody = dom.tbody, empty = dom.empty;
    var data = hasData();
    grid.hidden = !data;
    empty.hidden = data;
    dom.pager.hidden = !data;
    if (!data) {
      tbody.innerHTML = '';
      dom.pgInput.value = '1';
      dom.pgTotal.textContent = '1';
      return;
    }
    var total = state.total;
    var start = (state.page - 1) * state.pageSize;
    var end = Math.min(total, start + state.pageSize);
    var d = ds();
    var view = state.view;
    var rows = state.rows;
    var hl = currentHighlight();
    var cols = state.colCount;
    var html = '';
    if (total === 0) {
      var baseCount = rows.length - d;
      html = '<tr class="norow"><td colspan="' + (cols + 2) + '">' + (baseCount === 0
        ? '还没有数据行<span class="norow-tip"> — 点击右上角“＋ 新增行”添加</span>'
        : '没有符合条件的行<span class="norow-tip"> — 调整搜索关键字或筛选条件试试</span>') + '</td></tr>';
    } else {
      for (var p = start; p < end; p++) {
        var abs = view ? view[p] : d + p;
        var row = rows[abs];
        if (!row) continue;
        var rn = abs - d + 1;
        html += '<tr data-r="' + abs + '">';
        html += '<td class="rownum" title="原始行号">' + rn + '</td>';
        for (var c = 0; c < cols; c++) {
          var raw = c < row.length ? row[c] : '';
          var disp = raw;
          if (disp && (disp.indexOf('\n') !== -1 || disp.indexOf('\r') !== -1)) {
            disp = disp.replace(/\r\n|\r|\n/g, ' ↵ ');
          }
          var titleAttr = '';
          if (raw.length > 24) titleAttr = ' title="' + escAttr(raw.length > 800 ? raw.slice(0, 800) + '…' : raw) + '"';
          html += '<td class="cell' + (raw === '' ? ' empty-cell' : '') + '" data-r="' + abs + '" data-c="' + c + '" data-p="' + p + '"' + titleAttr + '>' +
            (hl ? highlightHtml(disp, hl) : escHtml(disp)) + '</td>';
        }
        html += '<td class="rowact"><button class="row-del" data-del="' + abs + '" tabindex="-1" title="删除此行（可用 Ctrl+Z 撤销）">✕</button></td>';
        html += '</tr>';
      }
    }
    tbody.innerHTML = html;
    if (state.selected) {
      var td = tbody.querySelector('td.cell[data-r="' + state.selected.r + '"][data-c="' + state.selected.c + '"]');
      if (td) td.classList.add('sel');
    }
    updatePager();
  }

  function updatePager() {
    var tp = totalPages();
    dom.pgTotal.textContent = fmt(tp);
    dom.pgInput.value = String(state.page);
    var dis = !hasData() || state.page <= 1;
    dom.pgFirst.disabled = dis;
    dom.pgPrev.disabled = dis;
    var dis2 = !hasData() || state.page >= tp;
    dom.pgNext.disabled = dis2;
    dom.pgLast.disabled = dis2;
  }

  function renderChips() {
    var box = dom.chips, badge = dom.filterCount;
    var n = state.filters.length;
    badge.hidden = n === 0;
    badge.textContent = String(n);
    dom.btnFilters.classList.toggle('active', n > 0 || !dom.filterPanel.hidden);
    if (n === 0) { box.hidden = true; box.innerHTML = ''; renderFilterList(); return; }
    box.hidden = false;
    var html = '<span class="chips-label">筛选条件：</span>';
    for (var i = 0; i < n; i++) {
      var f = state.filters[i];
      html += '<span class="chip"><b>' + escHtml(colName(f.col)) + '</b>' + escHtml(C.opLabel(f.op)) +
        (C.opNeedsValue(f.op) ? ' “' + escHtml(f.val) + '”' : '') +
        '<button class="chip-x" data-rm="' + i + '" title="移除该条件">✕</button></span>';
    }
    html += '<button class="link-btn" id="chipsClear">清除全部筛选</button>';
    box.innerHTML = html;
    renderFilterList();
  }

  function renderFilterList() {
    var list = dom.fpList;
    if (!state.filters.length) {
      list.innerHTML = '<div class="fp-empty">还没有列筛选条件。选择列、条件和值后点击“添加条件”。</div>';
      return;
    }
    var html = '';
    for (var i = 0; i < state.filters.length; i++) {
      var f = state.filters[i];
      html += '<span class="chip"><b>' + escHtml(colName(f.col)) + '</b>' + escHtml(C.opLabel(f.op)) +
        (C.opNeedsValue(f.op) ? ' “' + escHtml(f.val) + '”' : '') +
        '<button class="chip-x" data-rm="' + i + '" title="移除该条件">✕</button></span>';
    }
    list.innerHTML = html;
  }

  function renderFilterColOptions() {
    var sel = dom.fpCol;
    var prev = sel.value;
    var html = '';
    for (var c = 0; c < state.colCount; c++) {
      html += '<option value="' + c + '">' + escHtml(colName(c)) + '</option>';
    }
    sel.innerHTML = html;
    if (prev !== '' && +prev < state.colCount) sel.value = prev;
  }

  function renderStats() {
    if (!state.loaded) {
      dom.fileInfo.textContent = '未打开文件';
      dom.stats.textContent = '';
      return;
    }
    var base = Math.max(0, state.rows.length - ds());
    var info = [];
    if (state.fileName) info.push('<b class="fname" title="' + escAttr(state.fileName) + '">' + escHtml(state.fileName) + '</b>');
    info.push(fmtBytes(state.fileSize));
    info.push((ENC_NAMES[state.loadedEncoding] || state.loadedEncoding) + (state.hadBOM ? ' BOM' : ''));
    info.push('分隔符 ' + escHtml(delimShort(state.delimiter)));
    dom.fileInfo.innerHTML = info.join('<span class="dot">·</span>');

    var filtered = state.total !== base || state.globalQuery.trim() !== '' || state.filters.length > 0;
    var s = filtered
      ? '<b>' + fmt(state.total) + '</b> / ' + fmt(base) + ' 行'
      : fmt(base) + ' 行';
    s += ' · ' + fmt(state.colCount) + ' 列';
    if (state.sortSpec.length) s += ' · 已排序 ' + state.sortSpec.length + ' 列';
    s += ' · 解析 ' + Math.round(state.parseMs) + ' ms';
    dom.stats.innerHTML = s;
  }

  function renderRegexError() {
    var err = state.regexError;
    dom.regexErr.hidden = !err;
    dom.regexErr.textContent = err ? '正则无效' : '';
    dom.regexErr.title = err || '';
    dom.searchInput.classList.toggle('invalid', !!err);
  }

  function updateToolbarState() {
    var data = hasData();
    dom.btnSave.disabled = !data;
    dom.btnSaveAs.disabled = !data;
    dom.btnAddRow.disabled = !data;
  }

  function updateUndoButtons() {
    dom.btnUndo.disabled = state.undoStack.length === 0;
    dom.btnRedo.disabled = state.redoStack.length === 0;
  }

  /* ---------------------------------------------------------------- *
   *  Sorting
   * ---------------------------------------------------------------- */

  function onSortClick(c, additive) {
    var spec = state.sortSpec;
    var idx = -1;
    for (var i = 0; i < spec.length; i++) if (spec[i].col === c) { idx = i; break; }
    if (additive) {
      if (idx === -1) spec.push({ col: c, dir: 'asc' });
      else if (spec[idx].dir === 'asc') spec[idx].dir = 'desc';
      else spec.splice(idx, 1);
    } else {
      if (idx === -1) state.sortSpec = [{ col: c, dir: 'asc' }];
      else if (spec.length === 1 && spec[0].dir === 'asc') state.sortSpec = [{ col: c, dir: 'desc' }];
      else if (spec.length === 1 && spec[0].dir === 'desc') state.sortSpec = [];
      else state.sortSpec = [{ col: c, dir: 'asc' }];
    }
    return applyViewChange({ keepPage: false }, '排序中…');
  }

  function openHeaderEditor(th, c) {
    if (!state.hasHeader) return;
    var nameEl = th.querySelector('.th-name');
    if (!nameEl) return;
    var oldVal = c < state.rows[0].length ? state.rows[0][c] : '';
    var input = document.createElement('input');
    input.className = 'th-input';
    input.type = 'text';
    input.value = oldVal;
    input.spellcheck = false;
    nameEl.textContent = '';
    nameEl.appendChild(input);
    input.focus();
    input.select();
    var done = false;
    function finish(commit) {
      if (done) return;
      done = true;
      var val = input.value;
      if (commit && val !== oldVal) {
        pushUndo({ type: 'edit', r: 0, c: c, old: oldVal, neu: val });
        var row = state.rows[0];
        while (row.length <= c) row.push('');
        row[c] = val;
        state.lowerJoin[0] = undefined;
        setDirty(true);
      }
      computeView();
      clampPage();
      renderAll();
    }
    input.addEventListener('click', function (e) { e.stopPropagation(); });
    input.addEventListener('dblclick', function (e) { e.stopPropagation(); });
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', function () { finish(true); });
  }

  /* ---------------------------------------------------------------- *
   *  Cell editing
   * ---------------------------------------------------------------- */

  function selectCell(td) {
    if (state.selected) {
      var prev = dom.tbody.querySelector('td.sel');
      if (prev) prev.classList.remove('sel');
    }
    state.selected = { r: +td.dataset.r, c: +td.dataset.c };
    td.classList.add('sel');
  }

  function clearSelectedCell() {
    if (!state.selected) return;
    var r = state.selected.r, c = state.selected.c;
    var row = state.rows[r];
    if (!row || c >= row.length || row[c] === '') return;
    pushUndo({ type: 'edit', r: r, c: c, old: row[c], neu: '' });
    row[c] = '';
    state.lowerJoin[r] = undefined;
    setDirty(true);
    computeView();
    clampPage();
    renderAll();
  }

  function openEditor(td) {
    if (!td || !td.classList.contains('cell')) return;
    var r = +td.dataset.r, c = +td.dataset.c;
    if (state.editing) {
      // Committing re-renders the table, so re-resolve the cell if it was replaced.
      commitEdit();
      if (!td.isConnected) td = dom.tbody.querySelector('td.cell[data-r="' + r + '"][data-c="' + c + '"]');
      if (!td) return;
    }
    if (td.classList.contains('editing')) return;
    var row = state.rows[r];
    if (!row) return;
    var raw = c < row.length ? row[c] : '';
    var ta = document.createElement('textarea');
    ta.className = 'cell-editor';
    ta.value = raw;
    ta.rows = 1;
    ta.spellcheck = false;
    ta.wrap = 'off';
    td.classList.add('editing');
    td.textContent = '';
    td.appendChild(ta);
    var ed = { r: r, c: c, td: td, ta: ta, done: false };
    state.editing = ed;
    ta.focus();
    if (raw) ta.select(); else ta.setSelectionRange(0, 0);

    function autoSize() {
      ta.style.height = 'auto';
      ta.style.height = Math.max(29, ta.scrollHeight + 2) + 'px';
    }
    ta.addEventListener('input', autoSize);
    ta.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      var p = +td.dataset.p;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commitEdit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelEdit();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        var dir = e.shiftKey ? -1 : 1;
        var nc = c + dir, np = p;
        if (nc >= state.colCount) { nc = 0; np = p + 1; }
        else if (nc < 0) { nc = state.colCount - 1; np = p - 1; }
        commitEdit();
        var next = dom.tbody.querySelector('td.cell[data-p="' + np + '"][data-c="' + nc + '"]');
        if (next) openEditor(next);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        // let the textarea handle it normally
      }
    });
    ta.addEventListener('blur', function () {
      if (state.editing === ed && !ed.done) commitEdit();
    });
    autoSize();
  }

  function cancelEdit() {
    var ed = state.editing;
    if (!ed) return;
    ed.done = true;
    state.editing = null;
    renderBody();
  }

  function commitEdit() {
    var ed = state.editing;
    if (!ed || ed.done) return;
    ed.done = true;
    state.editing = null;
    var r = ed.r, c = ed.c, val = ed.ta.value;
    var row = state.rows[r];
    if (!row) { renderAll(); return; }
    var old = c < row.length ? row[c] : null;
    var oldVal = old == null ? '' : old;
    if (oldVal === val) {
      computeView();
      clampPage();
      renderAll();
      return;
    }
    pushUndo({ type: 'edit', r: r, c: c, old: old, neu: val });
    while (row.length <= c) row.push('');
    row[c] = val;
    state.lowerJoin[r] = undefined;
    state.selected = { r: r, c: c };
    setDirty(true);
    computeView();
    clampPage();
    renderAll();
  }

  /* ---------------------------------------------------------------- *
   *  Row operations & undo / redo
   * ---------------------------------------------------------------- */

  function emptyRow() {
    var arr = new Array(state.colCount);
    for (var i = 0; i < arr.length; i++) arr[i] = '';
    return arr;
  }

  function pushUndo(op) {
    state.undoStack.push(op);
    if (state.undoStack.length > 300) state.undoStack.shift();
    state.redoStack.length = 0;
    updateUndoButtons();
  }

  function applyOp(op, isUndo) {
    if (op.type === 'edit') {
      var row = state.rows[op.r];
      if (!row) return;
      var val = isUndo ? op.old : op.neu;
      while (row.length <= op.c) row.push('');
      row[op.c] = val == null ? '' : val;
      state.lowerJoin[op.r] = undefined;
    } else if (op.type === 'add') {
      if (isUndo) state.rows.splice(op.index, 1);
      else state.rows.splice(op.index, 0, emptyRow());
      state.lowerJoin = [];
    } else if (op.type === 'del') {
      if (isUndo) state.rows.splice(op.index, 0, op.row);
      else state.rows.splice(op.index, 1);
      state.lowerJoin = [];
    }
    if (op.type !== 'edit') rebuildColumns();
  }

  function undo() {
    if (!state.undoStack.length) return;
    if (state.editing) commitEdit();
    var op = state.undoStack.pop();
    applyOp(op, true);
    state.redoStack.push(op);
    setDirty(true);
    computeView();
    clampPage();
    renderAll();
  }

  function redo() {
    if (!state.redoStack.length) return;
    if (state.editing) commitEdit();
    var op = state.redoStack.pop();
    applyOp(op, false);
    state.undoStack.push(op);
    setDirty(true);
    computeView();
    clampPage();
    renderAll();
  }

  function deleteRow(abs) {
    if (!hasData()) return;
    if (abs < ds() || abs >= state.rows.length) return;
    if (state.editing) { state.editing.done = true; state.editing = null; }
    var row = state.rows[abs];
    pushUndo({ type: 'del', index: abs, row: row });
    state.rows.splice(abs, 1);
    state.lowerJoin = [];
    if (state.selected && state.selected.r === abs) state.selected = null;
    setDirty(true);
    rebuildColumns();
    computeView();
    clampPage();
    renderAll();
    var base = state.rows.length - ds();
    toast('已删除第 ' + (abs - ds() + 1) + ' 行（剩 ' + fmt(base) + ' 行，Ctrl+Z 可撤销）');
  }

  function addRow() {
    if (!hasData()) return;
    if (state.editing) commitEdit();
    var idx = state.rows.length;
    state.rows.push(emptyRow());
    pushUndo({ type: 'add', index: idx });
    state.lowerJoin = [];
    rebuildColumns();
    setDirty(true);
    computeView();
    // Without filter/sort, jump to the page that shows the new row.
    if (!state.view) state.page = totalPages();
    else if (state.page > totalPages()) state.page = totalPages();
    renderAll();
    var newRowNo = idx - ds() + 1;
    if (!state.view) {
      var wrap = dom.tablewrap;
      wrap.scrollTop = wrap.scrollHeight;
    }
    toast(state.view ? '已新增空行（第 ' + newRowNo + ' 行）' + (state.total === 0 ? '，当前条件下不可见' : '') : '已新增空行：第 ' + newRowNo + ' 行');
  }

  /* ---------------------------------------------------------------- *
   *  Filtering UI
   * ---------------------------------------------------------------- */

  function updateFpValState() {
    var needs = C.opNeedsValue(dom.fpOp.value);
    dom.fpVal.disabled = !needs;
    if (!needs) dom.fpVal.value = '';
    dom.fpVal.placeholder = needs ? '筛选值' : '（无需填写）';
  }

  function openFilterFor(col) {
    dom.filterPanel.hidden = false;
    dom.btnFilters.classList.add('active');
    renderFilterColOptions();
    if (col != null && col >= 0 && col < state.colCount) dom.fpCol.value = String(col);
    updateFpValState();
    renderFilterList();
    dom.fpVal.focus();
  }

  function addCondition() {
    if (!state.loaded || state.colCount === 0) return;
    var col = +dom.fpCol.value;
    if (isNaN(col)) return;
    var op = dom.fpOp.value;
    var val = dom.fpVal.value;
    if (C.opNeedsValue(op) && val === '') {
      toast('请输入筛选值');
      dom.fpVal.focus();
      return;
    }
    if (op === 'regex') {
      try { new RegExp(val); }
      catch (e) { toast('正则表达式无效：' + e.message); return; }
    }
    state.filters.push({ col: col, op: op, val: C.opNeedsValue(op) ? val : '' });
    dom.fpVal.value = '';
    dom.fpVal.focus();
    applyViewChange({ keepPage: false }, '筛选中…');
  }

  function removeCondition(i) {
    if (i < 0 || i >= state.filters.length) return;
    state.filters.splice(i, 1);
    applyViewChange({ keepPage: false }, '筛选中…');
  }

  function clearFilters() {
    if (!state.filters.length) return;
    state.filters = [];
    applyViewChange({ keepPage: false }, '筛选中…');
  }

  /* ---------------------------------------------------------------- *
   *  Saving
   * ---------------------------------------------------------------- */

  function syncRawAfterSave(text, wantBOM, size) {
    var full = wantBOM ? '\uFEFF' + text : text;
    var bytes = encoder.encode(full);
    state.rawBuffer = bytes.buffer;
    state.fileSize = size != null ? size : bytes.length;
    state.loadedEncoding = 'utf-8';
    state.hadBOM = wantBOM;
  }

  async function save(saveAs) {
    if (!hasData()) return;
    if (state.editing) commitEdit();
    var text;
    try {
      text = C.serializeCSV(state.rows, state.delimiter, state.eol);
    } catch (e) {
      toast('生成 CSV 失败：' + ((e && e.message) || e));
      return;
    }
    var wantBOM = state.hadBOM || state.loadedEncoding !== 'utf-8';
    var blob = new Blob([wantBOM ? '\uFEFF' : '', text], { type: 'text/csv;charset=utf-8' });
    var name = state.fileName || '未命名.csv';
    var encNote = (ENC_NAMES[state.loadedEncoding] || state.loadedEncoding);
    var converted = state.loadedEncoding !== 'utf-8';
    var saveNote = converted ? '（输出编码 UTF-8' + (wantBOM ? ' BOM' : '') + '，原为 ' + encNote + '）' : '';

    // 桌面壳：按真实路径写回原文件；没有路径（新建/粘贴/另存为）走原生保存对话框。
    if (H.isDesktop) {
      var bytes = encoder.encode((wantBOM ? '\uFEFF' : '') + text);
      try {
        if (!saveAs && state.filePath) {
          await H.writeFile(state.filePath, bytes);
          syncRawAfterSave(text, wantBOM, bytes.length);
          setDirty(false);
          renderStats();
          toast('已保存 ' + name + saveNote);
          return;
        }
        var target = await H.saveAs(name, bytes);
        if (!target) return; // 用户取消另存为
        state.filePath = target.path;
        state.fileName = target.name || baseName(target.path) || name;
        syncRawAfterSave(text, wantBOM, bytes.length);
        setDirty(false);
        renderStats();
        toast('已保存 ' + state.fileName + saveNote);
        return;
      } catch (e) {
        toast('保存失败：' + errText(e));
        return;
      }
    }

    if (!saveAs && state.fileHandle) {
      try {
        var w = await state.fileHandle.createWritable();
        await w.write(blob);
        await w.close();
        syncRawAfterSave(text, wantBOM, blob.size);
        setDirty(false);
        renderStats();
        toast('已保存 ' + name + (converted ? '（输出编码 UTF-8' + (wantBOM ? ' BOM' : '') + '，原为 ' + encNote + '）' : ''));
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        console.warn('直接写回失败，改为下载', e);
      }
    }

    if (saveAs && state.canSavePicker) {
      try {
        var h = await window.showSaveFilePicker({ suggestedName: name });
        var w2 = await h.createWritable();
        await w2.write(blob);
        await w2.close();
        state.fileHandle = h;
        state.fileName = h.name;
        syncRawAfterSave(text, wantBOM, blob.size);
        setDirty(false);
        renderStats();
        toast('已保存 ' + h.name);
        return;
      } catch (e2) {
        if (e2 && e2.name === 'AbortError') return;
        console.warn('另存为对话框失败，改为下载', e2);
      }
    }

    // Fallback for browsers without File System Access: download a copy.
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
    syncRawAfterSave(text, wantBOM, blob.size);
    setDirty(false);
    renderStats();
    toast('已导出 ' + name + '（保存在浏览器下载目录）');
  }

  /* ---------------------------------------------------------------- *
   *  New / paste modal
   * ---------------------------------------------------------------- */

  function openNewModal() {
    dom.pasteArea.value = '';
    dom.modalNew.hidden = false;
    setTimeout(function () { dom.pasteArea.focus(); }, 0);
  }

  function closeNewModal() { dom.modalNew.hidden = true; }

  async function newFromModal() {
    var text = dom.pasteArea.value;
    if (!text || text.trim() === '') { toast('没有可载入的内容'); return; }
    closeNewModal();
    await adoptText(text, '未命名.csv', true);
  }

  /* ---------------------------------------------------------------- *
   *  Pagination
   * ---------------------------------------------------------------- */

  function goPage(p) {
    var tp = totalPages();
    if (p < 1) p = 1;
    if (p > tp) p = tp;
    state.page = p;
    renderBody();
    dom.tablewrap.scrollTop = 0;
    dom.tablewrap.scrollLeft = 0;
  }

  /* ---------------------------------------------------------------- *
   *  Event binding
   * ---------------------------------------------------------------- */

  function bindEvents() {
    // --- open / new / save ---
    dom.btnOpen.addEventListener('click', openFileDialog);
    dom.btnOpen2.addEventListener('click', openFileDialog);
    dom.btnNew.addEventListener('click', openNewModal);
    dom.btnNew2.addEventListener('click', openNewModal);
    dom.btnSave.addEventListener('click', function () { save(false); });
    dom.btnSaveAs.addEventListener('click', function () { save(true); });
    dom.fileInput.addEventListener('change', function () {
      var f = dom.fileInput.files && dom.fileInput.files[0];
      if (f) openFromFileObject(f, null);
    });

    // --- tabs ---
    dom.btnNewTab.addEventListener('click', openNewModal);
    dom.tabList.addEventListener('click', function (e) {
      var closeBtn = e.target.closest('.tab-close');
      if (closeBtn) { e.stopPropagation(); closeTab(+closeBtn.dataset.close); return; }
      var tabEl = e.target.closest('.tab');
      if (tabEl) switchTab(+tabEl.dataset.tab);
    });
    dom.tabList.addEventListener('auxclick', function (e) {
      if (e.button !== 1) return; // 中键关闭标签页
      var tabEl = e.target.closest('.tab');
      if (tabEl) { e.preventDefault(); closeTab(+tabEl.dataset.tab); }
    });
    dom.tabList.addEventListener('keydown', function (e) {
      var tabEl = e.target.closest('.tab');
      if (!tabEl) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchTab(+tabEl.dataset.tab); }
      else if (e.key === 'Delete') { e.preventDefault(); closeTab(+tabEl.dataset.tab); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        cycleTab(e.key === 'ArrowRight' ? 1 : -1);
        var act = dom.tabList.querySelector('.tab.active');
        if (act) act.focus();
      }
    });

    // --- delimiter / encoding / header ---
    dom.delimSelect.addEventListener('change', function () {
      var v = dom.delimSelect.value;
      if (v === 'custom') {
        dom.customDelim.hidden = false;
        dom.customDelim.focus();
        return;
      }
      dom.customDelim.hidden = true;
      reparseFromSettings();
    });
    dom.customDelim.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); dom.customDelim.blur(); }
    });
    dom.customDelim.addEventListener('change', function () {
      if (dom.delimSelect.value === 'custom') reparseFromSettings();
    });
    dom.encodingSelect.addEventListener('change', reparseFromSettings);
    dom.hasHeader.addEventListener('change', function () {
      state.hasHeader = dom.hasHeader.checked;
      if (!state.loaded) return;
      rebuildColumns();
      state.sortSpec = [];
      state.filters = [];
      state.lowerJoin = [];
      state.view = null;
      state.page = 1;
      state.selected = null;
      if (state.editing) { state.editing.done = true; state.editing = null; }
      setDirty(true);
      computeView();
      clampPage();
      renderFilterColOptions();
      renderAll();
    });

    // --- search ---
    dom.searchInput.addEventListener('input', function () {
      dom.searchClear.hidden = dom.searchInput.value === '';
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        searchTimer = null;
        state.globalQuery = dom.searchInput.value;
        applyViewChange({ keepPage: false }, '搜索中…');
      }, 150);
    });
    dom.searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        clearTimeout(searchTimer);
        state.globalQuery = dom.searchInput.value;
        applyViewChange({ keepPage: false }, '搜索中…');
      } else if (e.key === 'Escape' && dom.searchInput.value !== '') {
        e.stopPropagation();
        dom.searchInput.value = '';
        dom.searchClear.hidden = true;
        clearTimeout(searchTimer);
        state.globalQuery = '';
        applyViewChange({ keepPage: false }, '搜索中…');
      }
    });
    dom.searchClear.addEventListener('click', function () {
      dom.searchInput.value = '';
      dom.searchClear.hidden = true;
      clearTimeout(searchTimer);
      state.globalQuery = '';
      applyViewChange({ keepPage: false }, '搜索中…');
      dom.searchInput.focus();
    });
    dom.chkCase.addEventListener('change', function () {
      state.caseSensitive = dom.chkCase.checked;
      applyViewChange({ keepPage: false }, '搜索中…');
    });
    dom.chkRegex.addEventListener('change', function () {
      state.useRegex = dom.chkRegex.checked;
      applyViewChange({ keepPage: false }, '搜索中…');
    });

    // --- filter panel ---
    dom.btnFilters.addEventListener('click', function () {
      if (dom.filterPanel.hidden) {
        openFilterFor(null);
      } else {
        dom.filterPanel.hidden = true;
        dom.btnFilters.classList.toggle('active', state.filters.length > 0);
      }
    });
    dom.fpClose.addEventListener('click', function () {
      dom.filterPanel.hidden = true;
      dom.btnFilters.classList.toggle('active', state.filters.length > 0);
    });
    dom.fpOp.addEventListener('change', updateFpValState);
    dom.fpAdd.addEventListener('click', addCondition);
    dom.fpVal.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addCondition(); }
      else if (e.key === 'Escape') { dom.fpVal.value = ''; }
    });
    function onChipClick(e) {
      var x = e.target.closest('.chip-x');
      if (x) { removeCondition(+x.dataset.rm); return; }
      if (e.target.id === 'chipsClear') clearFilters();
    }
    dom.fpList.addEventListener('click', onChipClick);
    dom.chips.addEventListener('click', onChipClick);

    // --- toolbar undo/redo/add ---
    dom.btnUndo.addEventListener('click', undo);
    dom.btnRedo.addEventListener('click', redo);
    dom.btnAddRow.addEventListener('click', addRow);

    // --- table header ---
    dom.thead.addEventListener('click', function (e) {
      if (e.target.closest('.th-input')) return;
      var fbtn = e.target.closest('.th-filter');
      if (fbtn) {
        e.stopPropagation();
        if (!hasData()) return;
        openFilterFor(+fbtn.dataset.filterCol);
        return;
      }
      var th = e.target.closest('th.colhead');
      if (!th || !hasData()) return;
      var c = +th.dataset.c;
      if (e.detail === 1) {
        headerClickSnapshot = {
          spec: state.sortSpec.map(function (s) { return { col: s.col, dir: s.dir }; }),
          page: state.page
        };
        onSortClick(c, e.shiftKey);
      } else if (e.detail === 2) {
        // second click already toggled the sort again: restore pre-click state,
        // then either rename (double-click on the name) or re-apply one toggle.
        if (headerClickSnapshot) {
          state.sortSpec = headerClickSnapshot.spec.map(function (s) { return { col: s.col, dir: s.dir }; });
          state.page = headerClickSnapshot.page;
          computeView();
          clampPage();
          renderAll();
          headerClickSnapshot = null;
        }
        if (e.target.closest('.th-name') && state.hasHeader) {
          var th2 = dom.thead.querySelector('th.colhead[data-c="' + c + '"]');
          if (th2) openHeaderEditor(th2, c);
        } else {
          onSortClick(c, e.shiftKey);
        }
      }
    });

    // --- table body ---
    dom.tbody.addEventListener('click', function (e) {
      var del = e.target.closest('.row-del');
      if (del) {
        e.stopPropagation();
        deleteRow(+del.dataset.del);
        return;
      }
      var td = e.target.closest('td.cell');
      if (td) selectCell(td);
    });
    dom.tbody.addEventListener('dblclick', function (e) {
      var td = e.target.closest('td.cell');
      if (td) { e.preventDefault(); openEditor(td); }
    });

    // --- pager ---
    dom.pgFirst.addEventListener('click', function () { goPage(1); });
    dom.pgPrev.addEventListener('click', function () { goPage(state.page - 1); });
    dom.pgNext.addEventListener('click', function () { goPage(state.page + 1); });
    dom.pgLast.addEventListener('click', function () { goPage(totalPages()); });
    dom.pgInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var n = parseInt(dom.pgInput.value.replace(/[^\d]/g, ''), 10);
        if (!isNaN(n)) goPage(n); else dom.pgInput.value = String(state.page);
        dom.pgInput.blur();
      } else if (e.key === 'Escape') {
        dom.pgInput.value = String(state.page);
        dom.pgInput.blur();
      }
    });
    dom.pgInput.addEventListener('focus', function () { dom.pgInput.select(); });
    dom.pgInput.addEventListener('blur', function () { dom.pgInput.value = String(state.page); });
    dom.pageSize.addEventListener('change', function () {
      state.pageSize = +dom.pageSize.value || 200;
      state.page = 1;
      renderBody();
      dom.tablewrap.scrollTop = 0;
    });

    // --- modal ---
    dom.modalClose.addEventListener('click', closeNewModal);
    dom.modalCancel.addEventListener('click', closeNewModal);
    dom.modalOk.addEventListener('click', newFromModal);
    dom.modalNew.addEventListener('mousedown', function (e) {
      if (e.target === dom.modalNew) closeNewModal();
    });

    // --- copy selected cell ---
    document.addEventListener('copy', function (e) {
      var ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
      if (!state.selected) return;
      var row = state.rows[state.selected.r];
      var v = row && state.selected.c < row.length ? row[state.selected.c] : '';
      if (e.clipboardData) {
        e.clipboardData.setData('text/plain', v);
        e.preventDefault();
        toast('已复制单元格：' + (v.length > 36 ? v.slice(0, 36) + '…' : v));
      }
    });

    // --- global shortcuts ---
    document.addEventListener('keydown', onGlobalKeydown);

    // --- drag & drop（网页版；桌面壳由 Rust 侧接收系统拖放后走 host://open-path） ---
    if (!H.isDesktop) {
      var dragDepth = 0;
      function hasFiles(e) {
        if (!e.dataTransfer) return false;
        var types = e.dataTransfer.types || [];
        for (var i = 0; i < types.length; i++) if (types[i] === 'Files') return true;
        return false;
      }
      window.addEventListener('dragenter', function (e) {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth++;
        dom.dropOverlay.hidden = false;
      });
      window.addEventListener('dragover', function (e) {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      });
      window.addEventListener('dragleave', function (e) {
        if (!hasFiles(e)) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) dom.dropOverlay.hidden = true;
      });
      window.addEventListener('drop', function (e) {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth = 0;
        dom.dropOverlay.hidden = true;
        var f = e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) requestOpenFile(f, null);
      });

      // --- warn before leaving with unsaved edits ---
      window.addEventListener('beforeunload', function (e) {
        if (anyDirty()) { e.preventDefault(); e.returnValue = ''; }
      });
    }
  }

  function onGlobalKeydown(e) {
    var t = e.target;
    var tag = (t && t.tagName) || '';
    var inField = tag === 'INPUT' || tag === 'TEXTAREA' || (t && t.isContentEditable);
    var mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey) {
      var k = (e.key || '').toLowerCase();
      if (k === 'o') { e.preventDefault(); openFileDialog(); return; }
      if (k === 's') { e.preventDefault(); save(e.shiftKey); return; }
      if (k === 'f') { e.preventDefault(); dom.searchInput.focus(); dom.searchInput.select(); return; }
      if (k === 't') { e.preventDefault(); openNewModal(); return; }
      if (k === 'w' && tabs.length) { e.preventDefault(); closeTab(activeTabId); return; }
      if (k === 'tab' && tabs.length > 1) { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); return; }
      if (k === 'z' && !inField) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (k === 'y' && !inField) { e.preventDefault(); redo(); return; }
    }
    if (!inField && (e.key === 'Delete' || e.key === 'Backspace') && state.selected) {
      e.preventDefault();
      clearSelectedCell();
      return;
    }
    if (e.key === 'Escape') {
      if (!dom.modalNew.hidden) { closeNewModal(); return; }
      if (!dom.filterPanel.hidden) {
        dom.filterPanel.hidden = true;
        dom.btnFilters.classList.toggle('active', state.filters.length > 0);
      }
    }
  }

  /* ---------------------------------------------------------------- *
   *  Init
   * ---------------------------------------------------------------- */

  function init() {
    var ids = ['btnOpen', 'btnOpen2', 'btnNew', 'btnNew2', 'btnSave', 'btnSaveAs', 'fileInput', 'delimSelect', 'customDelim',
      'encodingSelect', 'hasHeader', 'searchInput', 'searchClear', 'chkCase', 'chkRegex', 'regexErr', 'btnFilters', 'filterCount',
      'filterPanel', 'fpCol', 'fpOp', 'fpVal', 'fpAdd', 'fpClose', 'fpList', 'chips', 'btnUndo', 'btnRedo', 'btnAddRow',
      'thead', 'tbody', 'grid', 'empty', 'tablewrap', 'fileInfo', 'stats', 'pager', 'pageSize', 'pgFirst', 'pgPrev', 'pgInput',
      'pgTotal', 'pgNext', 'pgLast', 'dropOverlay', 'busy', 'busyText', 'busyBar', 'busyFill', 'toast', 'modalNew', 'pasteArea',
      'modalClose', 'modalCancel', 'modalOk', 'dirtyBadge', 'tabbar', 'tabList', 'btnNewTab'];
    for (var i = 0; i < ids.length; i++) dom[ids[i]] = $(ids[i]);

    dom.fpOp.innerHTML = C.OPS.map(function (o) {
      return '<option value="' + o.id + '">' + escHtml(o.label) + '</option>';
    }).join('');
    canSavePicker = typeof window.showSaveFilePicker === 'function';
    state.canSavePicker = canSavePicker;

    bindEvents();
    syncToolbarFromState();
    updateFpValState();
    renderAll();
    if (H.isDesktop) initHost();
  }

  // 桌面壳：订阅运行中打开事件（第二实例/文件拖放/macOS open-file）+ 取冷启动待打开文件
  async function initHost() {
    if (H.onOpenPath) {
      H.onOpenPath(function (path) {
        if (!path) return;
        openHostPath(path);
      });
    }
    try {
      var pending = await H.takePendingOpen();
      if (pending) await openHostPath(pending);
    } catch (e) {
      console.warn('待打开文件处理失败', e);
    }
  }

  // Public hook (used by tests / scripting): load text directly.
  window.CsvReaderApp = {
    loadText: function (name, text) { return adoptText(String(text), name || '未命名.csv', false); },
    switchTab: function (id) { switchTab(+id); },
    closeTab: function (id) { return closeTab(id == null ? activeTabId : +id); },
    getState: function () {
      return {
        loaded: state.loaded, rows: state.rows, total: state.total, page: state.page, pageSize: state.pageSize,
        view: state.view ? Array.prototype.slice.call(state.view) : null, colCount: state.colCount,
        delimiter: state.delimiter, eol: state.eol, sortSpec: state.sortSpec.map(function (s) { return { col: s.col, dir: s.dir }; }),
        filters: state.filters.map(function (f) { return { col: f.col, op: f.op, val: f.val }; }),
        dirty: state.dirty, fileName: state.fileName, loadedEncoding: state.loadedEncoding, hadBOM: state.hadBOM,
        filePath: state.filePath, isDesktop: !!H.isDesktop, hostKind: H.kind || (H.isDesktop ? 'desktop' : 'web'),
        hasHeader: state.hasHeader, globalQuery: state.globalQuery,
        tabs: tabs.map(function (t) {
          return {
            id: t.id, name: t.state.fileName || '', loaded: t.state.loaded, dirty: t.state.dirty,
            total: t.state.total, delimiter: t.state.delimiter, active: t.id === activeTabId
          };
        }),
        activeTabId: activeTabId
      };
    },
    serialize: function () { return C.serializeCSV(state.rows, state.delimiter, state.eol); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();