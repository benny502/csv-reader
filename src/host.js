/*!
 * CSV Reader — host.js
 * 平台适配层：浏览器（WebHost）与 Tauri 桌面壳（DesktopHost）共用一套接口。
 * 桌面壳在页面加载前注入 window.__TAURI__（tauri.conf.json: withGlobalTauri = true），
 * 这里只负责把打开/保存/路径事件翻成统一方法，不包含任何业务逻辑。
 */
(function (root) {
  'use strict';

  function toArrayBuffer(v) {
    if (v instanceof ArrayBuffer) return v;
    if (ArrayBuffer.isView(v)) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
    if (Array.isArray(v)) return new Uint8Array(v).buffer;
    return new ArrayBuffer(0);
  }

  function asU8(bytes) {
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  }

  // 写入请求的二进制负载： [4 字节小端路径长度][UTF-8 路径][文件字节]
  function buildWritePayload(path, bytes) {
    var data = asU8(bytes);
    var pathBytes = new TextEncoder().encode(path);
    var out = new Uint8Array(4 + pathBytes.length + data.length);
    new DataView(out.buffer).setUint32(0, pathBytes.length, true);
    out.set(pathBytes, 4);
    out.set(data, 4 + pathBytes.length);
    return out;
  }

  function bytesToBase64(bytes) {
    var data = asU8(bytes);
    var chunks = [];
    for (var i = 0; i < data.length; i += 0x8000) {
      chunks.push(String.fromCharCode.apply(null, data.subarray(i, i + 0x8000)));
    }
    return btoa(chunks.join(''));
  }

  function baseName(p) {
    if (!p) return '';
    var parts = String(p).split(/[\\/]/);
    return parts[parts.length - 1] || String(p);
  }

  /* ---------------------------------------------------------------- *
   *  WebHost：普通浏览器。打开/保存的浏览器实现仍在 app.js 里
   *  （File System Access API → 回退 input / 下载）。
   * ---------------------------------------------------------------- */
  var WebHost = {
    isDesktop: false,
    kind: 'web',
    async openFile() { return null; },
    async readPath() { throw new Error('浏览器模式不支持按路径读取'); },
    async takePendingOpen() { return null; },
    onOpenPath() { return function () {}; },
    async writeFile() { return false; },
    async saveAs() { return null; },
    setDirty() {},
    setTitle() {}
  };

  /* ---------------------------------------------------------------- *
   *  DesktopHost：Tauri v2 壳（desktop/src-tauri/src/host.rs）
   * ---------------------------------------------------------------- */
  function createDesktopHost(T) {
    var invoke = T.core.invoke;

    function call(cmd, args) {
      return args === undefined ? invoke(cmd) : invoke(cmd, args);
    }

    var host = {
      isDesktop: true,
      kind: 'tauri',

      // 打开对话框 → 壳返回路径 → 再取字节（二进制响应，直接是 ArrayBuffer）
      async openFile() {
        var path = await call('host_pick_open_file');
        if (!path) return null;
        return host.readPath(path);
      },

      async readPath(path) {
        var bytes = toArrayBuffer(await call('host_read_file', { path: path }));
        return { path: path, name: baseName(path), bytes: bytes };
      },

      async takePendingOpen() {
        var p = await call('host_take_pending_open');
        return p || null;
      },

      // 运行中再次收到「打开文件」：第二实例 / macOS open-file / 系统拖放
      onOpenPath(cb) {
        if (!T.event || typeof T.event.listen !== 'function') return function () {};
        var pending = T.event.listen('host://open-path', function (ev) {
          var path = ev && ev.payload && ev.payload.path;
          if (path) cb(path);
        });
        return function () {
          Promise.resolve(pending).then(function (un) {
            try { un(); } catch (e) { /* ignore */ }
          }).catch(function () { /* ignore */ });
        };
      },

      async writeFile(path, bytes) {
        try {
          // 首选：原始二进制请求（大文件不走 JSON 数组）
          await call('host_write_file', buildWritePayload(path, bytes));
        } catch (eRaw) {
          // 兜底：base64 命令（仅当壳不支持原始负载时走到这里）
          await call('host_write_file_b64', { path: path, data: bytesToBase64(bytes) });
        }
        return true;
      },

      async saveAs(defaultName, bytes) {
        var path = await call('host_pick_save_file', { defaultName: defaultName || '未命名.csv' });
        if (!path) return null;
        await host.writeFile(path, bytes);
        return { path: path, name: baseName(path) };
      },

      setDirty(dirty) {
        try { call('host_set_dirty', { dirty: !!dirty }); } catch (e) { /* ignore */ }
      },

      setTitle(title) {
        try { call('host_set_title', { title: String(title) }); } catch (e) { /* ignore */ }
      }
    };
    return host;
  }

  function detectHost() {
    try {
      var T = root.__TAURI__;
      if (T && T.core && typeof T.core.invoke === 'function') return createDesktopHost(T);
    } catch (e) { /* fall through to web */ }
    return WebHost;
  }

  root.CsvHost = detectHost();
  // 供测试或特殊环境手动注入
  root.CsvHost.createDesktopHost = createDesktopHost;
  root.CsvHost.WebHost = WebHost;
})(typeof window !== 'undefined' ? window : this);