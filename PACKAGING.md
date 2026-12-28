# CSV Reader 桌面打包方案与实现（Windows / macOS / Linux）

> 目标：在保持「单文件网页版 `CsvReader.html` 零依赖即开即用」的前提下，给 Windows、macOS 各出一套可安装的桌面应用（原生打开/保存对话框、文件关联、单实例、系统拖放、关窗确认），并顺带产出 Linux 包。
>
> 状态：**已落地实现**（阶段 0–3），本机 Windows 已完成编译验证；macOS / Linux 包由 GitHub Actions 构建（见 §9）。
>
> 已确认决策：
> 1. 壳选型：**Tauri 2**（Rust，系统 WebView）；
> 2. 分发范围：**自用**，不做 Windows 代码签名、不做 Apple Developer ID / 公证（macOS 只做 ad-hoc 签名，Windows 首次运行会提示 SmartScreen）；
> 3. 开源协议：**MIT**（见根目录 `LICENSE`）；
> 4. 接管 `.csv` / `.tsv` / `.tab` 双击打开与右键「打开方式」；
> 5. 首版同时带 **Linux** 包（AppImage + deb）。

---

## 1. 产物清单

| 平台 | 产物 | 说明 |
| --- | --- | --- |
| Windows x64 | `CSVReader_<ver>_win_x64_setup.exe` | NSIS 安装包，按当前用户安装（不弹 UAC），开始菜单/桌面快捷方式，注册 `.csv/.tsv/.tab` 关联 |
| Windows x64 | `CSVReader_<ver>_win_x64.msi` | WiX MSI 安装包（企业/管理员静默部署用） |
| Windows x64 | `CSVReader_<ver>_win_x64_portable.zip` | 绿色版：解压即用（依赖 Win10/11 自带的 WebView2） |
| macOS 11+（Intel + Apple Silicon） | `CSVReader_<ver>_mac_universal.dmg` | 通用二进制（universal2），拖入「应用程序」安装；ad-hoc 签名 |
| macOS | `CSVReader_<ver>_mac_universal.app.zip` | `.app` 压缩包（便携分发） |
| Linux x86_64 | `CSVReader_<ver>_linux_x86_64.AppImage` | 单文件 AppImage（需系统有 WebKitGTK 4.1） |
| Linux x86_64 | `CSVReader_<ver>_linux_amd64.deb` | Debian/Ubuntu 安装包（自动拉取 webkit2gtk-4.1 依赖，并在应用菜单注册） |
| 全部 | `SHA256SUMS.txt` | 校验和（发布任务统一生成） |
| 网页版（保留） | `CsvReader.html` | 原有单文件，继续随版本构建，浏览器双击可用 |

支持基线：Windows 10 1809+ / Windows 11（x64）；macOS 11 Big Sur 及以上；主流 x86_64 Linux 桌面（Ubuntu 22.04+/Debian 12+ 等带 WebKitGTK 4.1 的发行版）。

---

## 2. 选型结论：为什么是 Tauri 2

| 方案 | 安装包体积（预估） | 渲染内核 | 前端改动量 | 文件关联/单实例/拖放 | 结论 |
| --- | --- | --- | --- | --- | --- |
| **Tauri 2（Rust）** | 约 3–8 MB（安装包） | Win：WebView2；mac：WKWebView；Linux：WebKitGTK 4.1（均系统自带） | 一层 host 适配（约 150 行 JS，已完成） | 官方配置/插件直接支持 | **采用** |
| Wails v2（Go） | 8–15 MB | 同上 | 同上 | 要自己写更多胶水 | 备选 |
| Electron | 90–130 MB | 自带 Chromium | 零改动 | 成熟 | 不满足「轻量级」 |
| PWA / 安装为应用 | 0 | 本机浏览器 | 零改动 | 无安装包、无文件关联 | 不算正式分发 |

---

## 3. 总体架构：一份前端 + 一层薄适配

```
┌────────────────── 共用前端（src/ → dist/index.html）──────────────────┐
│  core.js（解析/检测/排序/筛选/序列化——纯逻辑，零改动）                 │
│  app.js（界面/状态机）──► host.js（加载时探测环境）                     │
│                              ├─ WebHost：showOpenFilePicker / input + 下载 │
│                              └─ DesktopHost：invoke('host_*') / listen('host://open-path') │
└────────────────────────────────────────────────────────────────────────┘
                │                                         │
        ┌───────▼────────┐                       ┌────────▼─────────┐
        │ Tauri Rust 壳   │  Win: WebView2        │ 同一份 Rust 代码  │  mac: WKWebView
        │ host_* commands │  NSIS / MSI / zip     │  universal 构建   │  DMG / zip
        │ host.rs/lib.rs  │                       │  Linux: WebKitGTK │  AppImage / deb
        └────────────────┘                       └──────────────────┘
```

**核心原则（已按此实现）**

- 业务逻辑只在 `core.js` + `app.js`：编码识别、引号转义、排序、筛选、序列化全部不动；编码转换永远在 JS 里做，Rust 壳只搬字节（`Vec<u8> ↔ ArrayBuffer`），不碰文本内容。
- 网页版与桌面版共用同一份 `dist/index.html`：`host.js` 在页面加载时探测 `window.__TAURI__`（`withGlobalTauri: true` 注入），有壳就用 `DesktopHost`，否则 `WebHost`，浏览器行为与原来完全一致。
- 不引入 Tauri 的 `fs` / `shell` / `http` 插件，权限走 8 个自定义命令，能力边界清晰，无需写一堆目录 scope 配置。

---

## 4. 宿主适配层与壳接口契约

### 4.1 `src/host.js` 接口（app.js 只依赖它）

| 方法 / 事件 | 返回 | 说明 |
| --- | --- | --- |
| `host.isDesktop` / `host.kind` | `boolean` / `'web' \| 'tauri'` | WebHost 为 `false` / `'web'` |
| `host.openFile()` | `{ path, name, bytes: ArrayBuffer } \| null` | 原生打开对话框 → 读字节；取消返回 `null` |
| `host.readPath(path)` | `{ path, name, bytes: ArrayBuffer }` | 关联打开 / 拖放 / 第二实例传路径时按路径读字节 |
| `host.takePendingOpen()` | `string \| null` | 冷启动时由文件关联传入的路径（取一次即出队） |
| `host.onOpenPath(cb)` | `unlisten()` | 运行中再次收到「打开文件」（第二实例 / 系统拖放 / macOS `Opened`） |
| `host.writeFile(path, bytes)` | `true` | 写回已有路径（原子写），失败抛错 |
| `host.saveAs(defaultName, bytes)` | `{ path, name } \| null` | 原生另存为对话框 → 写入；取消返回 `null` |
| `host.setDirty(dirty)` | — | 同步未保存标记给壳，供关窗拦截 |
| `host.setTitle(title)` | — | 同步标题栏（`● 文件名 — CSV Reader`），WKWebView 不联动 `document.title` |

WebHost 的 `openFile/writeFile/saveAs` 在浏览器模式下仍在 `app.js` 里走原逻辑（File System Access API → 下载兜底），`host.js` 只提供环境探测与桌面实现。

### 4.2 Rust 侧命令与事件（`desktop/src-tauri/src/host.rs`）

| command / 事件 | 入参 | 出参 | 实现要点 |
| --- | --- | --- | --- |
| `host_pick_open_file` | — | `path \| null` | `tauri-plugin-dialog` 的 `blocking_pick_file`（`async fn`，不在主线程阻塞）；过滤 `csv/tsv/tab/txt` + 所有文件 |
| `host_read_file` | `path` | `tauri::ipc::Response(bytes)` | 前端直接拿到 `ArrayBuffer`，不走 JSON 数组 |
| `host_pick_save_file` | `defaultName` | `path \| null` | 只选路径不写文件 |
| `host_write_file` | `tauri::ipc::Request` 原始二进制负载 | `()` | 负载格式 `[u32 LE pathLen][utf8 path][bytes]`；同目录临时文件 + 保留原权限（unix）+ rename 原子覆盖；目标为符号链接时写到真实文件；失败自动清理临时文件 |
| `host_write_file_b64` | `path, data`（base64） | `()` | 兜底通道：仅当前端调用原始二进制命令抛错时自动降级（`host.js` 内置） |
| `host_take_pending_open` | — | `path \| null` | 冷启动待打开队列出队 |
| `host_set_dirty` | `dirty` | — | 供 `WindowEvent::CloseRequested` 判断 |
| `host_set_title` | `title` | — | 更新主窗口标题 |
| 事件 `host://open-path` | payload `{ path }` | — | 第二实例 argv / 系统拖放 / macOS `RunEvent::Opened` 统一入队并广播 |

**关键细节**

- **二进制 IPC**：读用 `tauri::ipc::Response`，写用原始请求体，大文件不经过 JSON 数组。
- **拖放**：`dragDropEnabled: true` 时系统文件拖放不进 HTML5 `drop`，由 Rust 在 `WindowEvent::DragDrop(DragDropEvent::Drop { paths })` 里转成 `host://open-path`；网页版继续走 HTML5 拖放。
- **单实例**：`tauri-plugin-single-instance` 最先注册，第二个进程把 argv 里的文件转给已运行实例并 `unminimize/show/set_focus`。
- **冷启动**：Windows/Linux 从 `std::env::args()` 取第一个存在的文件参数；macOS 走 `RunEvent::Opened { urls }`（在 `app.run` 回调里 `cfg(target_os = "macos")`）。前端 `init()` 先订阅事件再 `takePendingOpen()`，不会丢路径。
- **关窗确认**：Rust 拦截 `WindowEvent::CloseRequested`，`dirty == true` 时 `prevent_close()` 并弹原生确认框（`OkCancelCustom("关闭", "取消")`，`AtomicBool` 防重入）；确认后清脏标记并 `app.exit(0)`。不依赖 `beforeunload`（WKWebView 不可靠）。
- **快捷键不双触发**：不建原生 `Ctrl/Cmd+S/O` 加速键，沿用页面内 `keydown`（已兼容 `metaKey`）。

---

## 5. 目录结构（实际落位）

```
Reader/
├─ CsvReader.html                  # 网页版成品（单文件）
├─ dist/index.html                 # 桌面壳前端产物（构建生成，.gitignore）
├─ LICENSE                         # MIT
├─ PACKAGING.md                    # 本文件
├─ README.md
├─ src/
│  ├─ core.js
│  ├─ host.js                      # WebHost + DesktopHost 适配层（新增）
│  ├─ app.js                       # 接入 host 接口
│  ├─ style.css
│  └─ template.html
├─ scripts/
│  ├─ build-web.mjs                # 产出 dist/index.html + CsvReader.html（版本号取自 tauri.conf.json）
│  └─ gen-icons.mjs                # 纯 Node 生成 png/ico/icns 图标
├─ desktop/
│  ├─ package.json                 # devDependency: @tauri-apps/cli ^2.13.1（+ package-lock.json）
│  ├─ app-icon.png                 # 1024 主图标（gen-icons 产出）
│  └─ src-tauri/
│     ├─ Cargo.toml / build.rs / Cargo.lock
│     ├─ tauri.conf.json
│     ├─ capabilities/default.json # core:default（事件监听等）
│     ├─ icons/                    # 32x32.png / 128x128.png / 128x128@2x.png / icon.png / icon.ico / icon.icns
│     │                            # （由 scripts/gen-icons.mjs 生成，不入库；npm run build / CI 自动生成）
│     └─ src/{main.rs, lib.rs, host.rs}
├─ test/
│  ├─ e2e.mjs                      # 网页版 E2E（22 步）
│  ├─ e2e-desktop.mjs              # 桌面适配层 mock E2E（11 步，注入假 window.__TAURI__）
│  ├─ e2e-tabs.mjs                 # 多标签页 E2E（11 步）
│  ├─ core.test.cjs / bench.cjs / cdp.mjs / shots.mjs / make_fixtures.py / fixtures/
├─ samples/示例数据.csv
└─ .github/workflows/release.yml   # tag 触发三平台构建 + 发布
```

`tauri.conf.json` 关键项（实际值）：

```jsonc
{
  "productName": "CSV Reader",
  "version": "1.0.0",                         // 版本号单一来源；build-web.mjs 注入 HTML
  "identifier": "com.benny.csvreader",
  "build": {
    "beforeBuildCommand": "node ../scripts/build-web.mjs --dist-only",   // 相对 desktop/
    "frontendDist": "../../dist"
  },
  "app": {
    "withGlobalTauri": true,
    "windows": [{ "label": "main", "title": "CSV Reader", "width": 1280, "height": 820,
                  "minWidth": 720, "minHeight": 480, "dragDropEnabled": true }],
    "security": { "csp": null }               // 纯本地页面；CSP 收紧见 §12 备注
  },
  "bundle": {
    "targets": "all",
    "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.icns", "icons/icon.ico"],
    "fileAssociations": [
      { "ext": "csv", "name": "CSV 文件", "mimeType": "text/csv", "role": "Editor" },
      { "ext": "tsv", "name": "TSV 文件", "mimeType": "text/tab-separated-values", "role": "Editor" },
      { "ext": "tab", "name": "TAB 文件", "mimeType": "text/tab-separated-values", "role": "Editor" }
    ],
    "windows": {
      "webviewInstallMode": { "type": "embedBootstrapper" },
      "nsis": { "installMode": "currentUser", "languages": ["SimpChinese", "English"] },
      "wix": { "language": "zh-CN" }
    },
    "macOS": { "minimumSystemVersion": "11.0", "signingIdentity": "-" },
    "linux": { "appimage": { "bundleMediaFramework": false } }
  }
}
```

> CSP 说明：当前 `csp: null`。原因是前端单文件依赖内联 `<script>`/`<style>`，写死 CSP 且不带 `'unsafe-inline'` 会直接白屏；后续如果收紧，需要给内联脚本加 nonce 或改为外链文件，并保留 `connect-src 'self' ipc: http://ipc.localhost`。

---

## 6. 本机构建（Windows）

环境：Rust stable（MSVC 工具链，需 ≥ 1.85 左右，最新依赖用到 edition 2024，本机原 1.80 不够已 `rustup update stable`，实测 1.101.0）+ VS 2022 的「使用 C++ 的桌面开发」+ Node 22。

```powershell
cd desktop
npm install                    # 安装 @tauri-apps/cli（实测 2.13.1）
npm run build                  # 等价于 npx tauri build：先跑 build-web.mjs 再编译并打全部 Windows 包
# 只出某一个包：
npx tauri build --bundles nsis
npx tauri build --bundles msi
```

产物位置（默认 target 在 `desktop/src-tauri/target/`；若本机设置了 `CARGO_TARGET_DIR` 则以该目录为准）：

- `<target>/release/csv-reader.exe`
- `<target>/release/bundle/nsis/CSV Reader_<ver>_x64-setup.exe`
- `<target>/release/bundle/msi/CSV Reader_<ver>_x64_zh-CN.msi`

**本机（国内网络）实测时额外用到的环境变量**（都不是仓库配置，按需临时设置）：

```powershell
$env:RUSTUP_TOOLCHAIN='stable'                    # 环境里的 RUSTUP_TOOLCHAIN=1.80.0 会覆盖默认工具链，必须切到新版
$env:CARGO_TARGET_DIR='C:\Users\Benny\csvreader-target'   # 见 §12 第 1 条（D 盘 target 触发 os error 145 时绕开）
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE='https://gh-proxy.com/https://github.com/<owner>/<repo>/releases/download/<version>/<asset>'
# ↑ Tauri 打包器下载 WiX / NSIS 工具链走 GitHub 被墙时用镜像（打包器内置支持的官方环境变量）
```

**要点**

- **NSIS（主）**：`installMode: currentUser` → 装到 `%LOCALAPPDATA%\CSV Reader`，不弹 UAC；向导语言简体中文/英文；默认创建开始菜单快捷方式，安装器可选桌面快捷方式；卸载自动清注册表关联。
- **MSI**：WiX 打包（Tauri 首次构建会自动下载 WiX 工具集）。
- **WebView2**：Win11 / 新版 Win10 自带；`embedBootstrapper` 会在缺失时联网装 Runtime（安装包多约 1.5 MB）。完全离线分发可改 `offlineInstaller`（包体约 +100 MB）。
- **文件关联**：`fileAssociations` 写入 `HKCU\Software\Classes`（csv/tsv/tab → 对应 ProgID），不强制抢占默认；双击 CSV 若未设过默认会弹「打开方式」，勾选记住即可；右键「打开方式 → 选择其他应用 → CSV Reader」也可用。
- **签名**：自用不签名，首次运行 SmartScreen 提示「更多信息 → 仍要运行」；对外分发再补证书（`bundle.windows.certificateThumbprint / digestAlgorithm / timestampUrl`）。
- **国内网络拉 crates.io 慢**：本机可在 `desktop/src-tauri/.cargo/config.toml` 临时放 rsproxy 镜像（见 §12），不入库。

---

## 7. macOS 打包方案

**硬约束：macOS 包必须在 macOS 上构建**（Xcode Command Line Tools + Rust + Node 22），Windows 不能交叉产出 `.app/.dmg`。没有 Mac 时用 GitHub Actions `macos-15`（arm64）runner（见 §9；`macos-14` 镜像已于 2026-11-02 被 GitHub 下线，别再使用）。

```bash
cd desktop && npm ci
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npx tauri build --target universal-apple-darwin --bundles app,dmg
# 产物：
#   desktop/src-tauri/target/universal-apple-darwin/release/bundle/dmg/CSV Reader_<ver>_universal.dmg
#   desktop/src-tauri/target/universal-apple-darwin/release/bundle/macos/CSV Reader.app
```

**要点**

- **通用二进制**：Apple Silicon + Intel 一份 dmg；arm64 上运行未签名二进制会被系统直接杀，所以**至少 ad-hoc 签名**（`signingIdentity: "-"`）。
- **Gatekeeper**：本机构建/本机拷贝不受影响；经浏览器下载或 AirDrop 带隔离属性，首次需「右键 → 打开」，或 `xattr -dr com.apple.quarantine "/Applications/CSV Reader.app"`。
- **文件关联**：`fileAssociations` 写进 `Info.plist` 的 `CFBundleDocumentTypes`（`role: Editor`，不抢默认）；双击 CSV / 拖到 Dock 图标走 `RunEvent::Opened { urls }`。
- **以后要正式分发**：Apple Developer Program → Developer ID Application 证书；构建 env 补 `APPLE_CERTIFICATE`（base64 p12）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID`，并把 `signingIdentity` 从 `"-"` 改为证书名；Tauri bundler 会自动 hardened runtime + `notarytool` 公证 + staple。
- **WKWebView 差异**：没有 `showOpenFilePicker`/`createWritable`，桌面模式下所有打开/保存都走 `DesktopHost`；`document.title` 不联动窗口标题，用 `host_set_title`。

---

## 8. Linux 打包方案（首版附带）

- 在带 WebKitGTK 4.1 的发行版上构建（CI 用 `ubuntu-24.04`），依赖：`libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev patchelf build-essential curl wget file`。
- CI 里显式指定 `--bundles deb,appimage`，不构建 rpm（runner 默认没有 `rpmbuild`，需要时再补）。
- 产物：`CSVReader_<ver>_linux_x86_64.AppImage`、`CSVReader_<ver>_linux_amd64.deb`；给 `.AppImage` 加执行权限后直接运行；`.deb` 会自动写入 `.desktop` 文件与 `.csv/.tsv` MIME 关联（`update-desktop-database`）。
- 与 Win/mac 共用同一套 Rust 代码与 `fileAssociations`（Linux 下生成/注册 `.desktop`）；单实例插件在 Linux 通过 D-Bus 生效；冷启动路径同样取 argv。
- 本机没有 Linux 环境，**Linux 包只能在 CI 或 Linux 机器上构建验证**。

---

## 9. CI 发布流（`.github/workflows/release.yml`）

- 触发方式（都会在三大平台构建）：
  - push tag `v*`：构建并发布该 tag 的 GitHub Release；
  - `workflow_dispatch` 手动触发，默认 `publish = true`：构建完成**直接发布 GitHub Release**，tag 自动取 `v` + `tauri.conf.json` 的 `version`（tag 不存在由 `softprops/action-gh-release` 自动创建；已存在则更新 Release 并覆盖附件）；
  - `workflow_dispatch` 且把 `publish` 取消勾选：只构建，产物作为 Actions artifact 上传，不发 Release。
- 矩阵：`windows-latest`（`--bundles nsis,msi`）、`macos-15`（`--target universal-apple-darwin --bundles app,dmg`；GitHub 已于 2026-11-02 下线 `macos-14` 镜像，首次用 `macos-14` 时作业直接被取消报 `configuration 'macos-14-arm64-us-default' is not supported`）、`ubuntu-24.04`（`--bundles deb,appimage`）。
- 流程：`checkout` → `setup-node 22` → `desktop/` 下 `npm ci` → Rust stable（mac 额外 `rustup target add aarch64-apple-darwin x86_64-apple-darwin`）→ `Swatinem/rust-cache@v2` → Linux 装系统依赖 → `node scripts/gen-icons.mjs` 生成图标 → `npx tauri build ...`（beforeBuildCommand 自动生成 `dist/index.html`）→ 各平台把产物改名为 §1 的规范名 → `upload-artifact`。
- `publish` job（tag 推送或手动触发且 `publish=true`）：`checkout` 读版本 → `download-artifact` 合并 → 生成 `SHA256SUMS.txt` → `softprops/action-gh-release@v2` 上传全部文件（带 `tag_name` / `name` / `target_commitish`）并生成 Release notes。工作流顶层已有 `permissions: contents: write`，使用内置 `GITHUB_TOKEN` 即可建 tag 和 Release，无需额外 Secrets。
- 发版步骤：改 `tauri.conf.json` / `desktop/package.json` 的版本号 → 提交推送 → 两种方式任选：① Actions 页面手动 Run workflow（默认直接发布）；② `git tag v1.x.x && git push origin v1.x.x`。
- 首次 Rust 编译 Windows 约 6–10 分钟（后续有缓存会快很多）。
- 签名相关的 env（Apple 证书等）默认不配置，自用 ad-hoc；workflow 内有注释说明以后如何追加。

---

## 10. 前端改动与测试（已完成）

| 文件 | 改动 |
| --- | --- |
| `src/host.js`（新） | `WebHost` + `DesktopHost`（探测 `window.__TAURI__`，封装 `invoke` / `event.listen`；写文件原始二进制负载拼装、base64 兜底、未知错误透传） |
| `src/app.js` | ① `openFileDialog` 桌面分支走 `H.openFile()`；② 新增 `openBytes(buf, meta)` 统一 File 与路径两种来源，`state.filePath` 与 `state.fileHandle` 分开存；③ 新增 `openHostPath`，`initHost()` 先订阅 `onOpenPath` 再 `takePendingOpen`，并在 `init()` 末尾调用；④ `save()` 桌面分支：原路径 → `H.writeFile` 原子写；无路径/另存为 → `H.saveAs`，取消直接返回；失败 toast「保存失败：…」且不清脏标记；⑤ 拖放与 `beforeunload` 仅在 WebHost 下注册；⑥ `setDirty`/`updateTitle` 同步 `H.setDirty` / `H.setTitle`；⑦ `adoptText` 清空 `filePath`；⑧ `getState()` 增加 `filePath / isDesktop / hostKind` |
| `src/template.html` | 头部加 `app-version` meta；`core.js` 前引入 `/*__HOST__*/` 占位 |
| `scripts/build-web.mjs` | 替代原 `build.mjs`（根 `build.mjs` 变薄包装）：内联 host/core/app/style，注入版本号，写 `CsvReader.html` 与 `dist/index.html`（`--dist-only` 供 Tauri 使用） |
| `scripts/gen-icons.mjs`（新） | 纯 Node 绘制蓝色渐变圆角方块 + 白色表格线，输出 32/128/256/512/1024 PNG、多尺寸 ICO（≤128 BMP、256 PNG）、ICNS（16–1024 PNG 块） |
| `test/cdp.mjs` | 新增 `reload()`、`addInitScript()`（`Page.addScriptToEvaluateOnNewDocument`） |
| `test/e2e-desktop.mjs`（新） | 注入模拟 `window.__TAURI__`（实现 8 个命令 + `event.listen`）走真实 `CsvReader.html`：环境探测、冷启动待打开、原生打开/取消、编辑→脏标记+标题、Ctrl+S 原始负载写回、另存为/取消、运行中 `open-path` 事件（干净/脏+确认否/是）、读失败 toast、粘贴新建→Ctrl+S 触发另存为、原始写入失败自动降级 base64、无 console error |

**测试命令与结果**

```powershell
node --test test/core.test.cjs    # 17/17
node test/e2e.mjs                 # 22/22（网页版无回归）
node test/e2e-desktop.mjs         # 11/11（桌面适配层）
node test/e2e-tabs.mjs            # 11/11（多标签页）
```

**真实壳手工检查清单（Windows 本机）**：双击 `.csv` 关联打开 → 标题显示文件名 → 编辑后标题出现 `●` → 关闭弹「未保存」确认（取消不关、确认退出）→ Ctrl+S 写回（另开程序确认内容为 UTF-8）→ 另存为 → 拖文件进窗口（新标签页打开）→ 第二次双击另一个 CSV 复用同一窗口并在新标签页打开、旧标签页内容保留（单实例）→ 关闭有未保存修改的标签页会确认 → 标签切换后各自分隔符/编码/排序/搜索互不影响 → 中文路径/中文文件名 → 只读文件保存失败有 toast。

---

## 11. 实施阶段（均已完成）

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| 0 | `host.js` 适配层、`app.js` 接点、构建脚本、DesktopHost mock E2E | 完成（11/11 + 22/22） |
| 1 | Tauri 壳：commands、拖放、单实例、冷启动队列、关窗确认、图标；Windows 出 NSIS + MSI + portable | 完成（本机编译验证，见 §13） |
| 2 | CI 三平台构建（mac universal dmg / Linux AppImage+deb / Windows） | workflow 已就绪，推 tag 或手动触发即可出包 |
| 3 | LICENSE、README、PACKAGING.md、Release 产物命名与校验和 | 完成 |
| 4 | 多标签页：标签栏、每标签页独立状态/工具栏同步、关闭确认与快捷键 | 完成（e2e-tabs 11/11） |

---

## 12. 风险与注意事项

1. **Rust 版本**：最新 Tauri 2 依赖使用 edition 2024，需要较新的 Rust stable（1.80 会报 `feature edition2024 is required`）；本机已把 stable 更新到 1.101.0，构建时用 `RUSTUP_TOOLCHAIN=stable`（环境里若设置了旧版本覆盖需清掉）。
2. **国内网络**：crates.io 直连可能极慢（实测索引 2.4 MB 要 40 多秒）；本机可在 `desktop/src-tauri/.cargo/config.toml` 临时写 rsproxy 镜像（`[source.crates-io] replace-with = "rsproxy-sparse"` + `[source.rsproxy-sparse] registry = "sparse+https://rsproxy.cn/index/"`），构建完删除，**不要提交**（已加入 `.gitignore`）；打包工具（WiX/NSIS）下载用 `TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE`；CI 上不需要。
2.1. **本机 target 目录异常（os error 145）**：在 `D:\Program Files\...\desktop\src-tauri\target` 下编译时，`proc-macro2` / `thiserror` 的构建脚本清理 `out\probe` 目录报 `目录不是空的 (os error 145)`（疑似 D 盘该路径的文件系统/防护软件行为）；用 `CARGO_TARGET_DIR=C:\Users\Benny\csvreader-target` 绕开后编译正常，已在 build 时设置。若在自己机器上构建不出此问题则无需设置。
3. **macOS / Linux 未在本机验证**：本机只有 Windows；mac/Linux 依赖 GitHub Actions 首次跑通，若 `RunEvent::Opened` 或 Linux `.desktop` 关联有细节差异，以 CI 报错为准调整。
4. **WKWebView / WebKitGTK 兼容性**：当前前端只用了保守的 CSS/JS（`color-scheme`、flex、`Intl.Collator('zh-CN',{numeric:true})`、`TextDecoder('gb18030')`），均在 Safari/WebKit 可用范围；需在真机确认中文字体回退与深色模式跟随系统。
5. **只读文件 / 无权限路径**：写回失败时 `host_write_file` 返回错误文案，前端 toast「保存失败：…」并保留脏标记，用户可改用另存为。Windows 上若原文件被其他程序独占打开，rename 覆盖会失败（原文件不受损）。
6. **保存原子性**：Rust 侧已是「同目录临时文件 + rename」；异常崩溃最多残留一个隐藏的 `.<name>.csvreader-tmp-<pid>` 文件，不会损坏原文件。
7. **CSP**：目前 `csp: null`（内联脚本原因，见 §5 备注），前端纯本地无网络请求、未启用 fs/shell/http 插件；若要收紧需改模板为非内联 + 配 `connect-src 'self' ipc: http://ipc.localhost`。
8. **WebView2 缺失**：仅极精简 Win10 会遇到，`embedBootstrapper` 会在安装时联网补装；不支持 Win7/8。
9. **编码语义不变**：保存恒为 UTF-8（原 UTF-8 保留 BOM 状态；原 GBK/UTF-16 写 UTF-8 BOM 并在提示里标明「原为 …」）；Rust 壳不改变这个规则。

---

## 13. 本机验证记录

- `node --test test/core.test.cjs`：17/17 通过。
- `node test/e2e.mjs`：22/22 通过（网页版无回归）。
- `node test/e2e-desktop.mjs`：11/11 通过（桌面适配层 mock）。
- `node test/e2e-tabs.mjs`：11/11 通过（多标签页）。
- `cargo check`（Rust 1.101.0 / tauri 2.13.1 / tauri-plugin-dialog 2.9.0 / tauri-plugin-single-instance 2.5.5）：通过，无警告。
- Windows 本机 `npx tauri build`（release + LTO）：编译通过并成功产出全部 Windows 包，已按发布命名整理到 `release/`（不提交，见 `.gitignore`）：

| 产物 | 大小 |
| --- | --- |
| `release/CSVReader_1.0.0_win_x64_setup.exe`（NSIS，含 WebView2 bootstrapper） | 2.97 MB |
| `release/CSVReader_1.0.0_win_x64.msi`（WiX，zh-CN） | 3.66 MB |
| `release/CSVReader_1.0.0_win_x64_portable.zip`（`CSVReader.exe` + `README.md`） | 1.42 MB（exe 本体 3.31 MB） |
| `release/SHA256SUMS.txt` | — |

- 真实 exe 冒烟：`csv-reader.exe "samples\示例数据.csv"` 启动后窗口正常显示、标题变为 `示例数据.csv — CSV Reader` —— 说明冷启动文件参数 → 待打开队列 → 前端 `takePendingOpen` → `host_read_file` 二进制 IPC → 解析 → `host_set_title` 全链路在真实 WebView2 里跑通。
- 未在本机验证（受环境限制，交给 CI / 实机）：NSIS 安装器实际安装流程与卸载、Windows 文件关联在资源管理器里的双击/右键打开、macOS universal 包与 Linux 包。
- GitHub Actions（macOS universal / Linux AppImage+deb）：需推仓库并打 tag 后验证。