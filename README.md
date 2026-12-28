# CSV Reader — 轻量级 CSV 编辑器

单文件、离线、跨平台的 CSV 编辑器：**`CsvReader.html`**（网页版）+ **Tauri 2 桌面壳**（Windows / macOS / Linux 安装包）。
双击用任意现代浏览器（Chrome / Edge / Firefox / Safari）打开即可，无需安装、无需联网，文件只在本机内存里处理。

目录里其它东西是源码、构建脚本、测试和示例数据；日常只用 `CsvReader.html` 一个文件（约 119 KB），拷到 Windows / macOS / Linux 都能跑。桌面版则在其上补了原生文件对话框、`.csv/.tsv/.tab` 文件关联、单实例、系统拖放与关窗确认，详见 [PACKAGING.md](PACKAGING.md)。

> 开源协议：MIT（见 [LICENSE](LICENSE)）。仓库地址：<https://github.com/benny502/csv-reader>

## 功能

| 能力 | 说明 |
| --- | --- |
| 自定义分隔符 | 自动检测（在 `,` `Tab` `;` `\|` 中选最一致的一个）；也可手动选择，或输入任意字符/字符串（如 `\|\|`、`::`、空格）；输入框支持 `\t` 表示制表符。切换后立即按新分隔符重新解析 |
| 编码 | 自动识别 UTF-8（含/不含 BOM）、UTF-16 LE/BE（BOM）、GB18030/GBK（UTF-8 不合法时回退）；也可手动指定 Big5、Shift_JIS、Windows-1252、EUC-KR 等后重新解析 |
| 首行表头 | 勾选时第一行作为列名（双击列名可重命名）；取消勾选后第一行当普通数据，列名显示为 A、B、C… |
| 按列排序 | 单击表头：升序 → 降序 → 取消；**Shift+单击** 追加多列排序（表头显示优先级 1、2…）。纯数字按数值比较（`2 < 10`），其余按 `zh-CN` 排序且识别自然数（`item2 < item10`），数字永远排在文本前，空值始终在最后 |
| 搜索筛选 | 顶部搜索框对所有列做子串搜索并高亮命中；可切换区分大小写 `Aa`、正则模式；支持逐列条件筛选（13 种条件：包含/不包含/等于/不等于/开头是/结尾是/大于/大于等于/小于/小于等于/为空/不为空/正则匹配），多个条件之间是 AND，并与搜索框叠加；条件以标签显示，可单独移除或全部清除 |
| 分页 | 每页 50 / 100 / 200（默认）/ 500 / 1000 / 5000 行；首页、上一页、下一页、末页，输入页码回车跳转；表格 DOM 始终只渲染当前页，百万行也不卡 |
| 编辑 | 双击单元格编辑（多行内容用 `Shift+Enter` 换行）；`Enter` 提交、`Esc` 取消、`Tab` 提交并跳到下一格；单击选中后 `Delete` 清空、`Ctrl+C` 复制；`＋ 新增行`、行尾 `✕` 删除行；`Ctrl+Z / Ctrl+Y` 撤销/重做（单元格编辑、列名修改、增删行） |
| 保存 | `保存`（Chrome/Edge：直接写回原文件；其它浏览器：导出下载副本）；`另存为` 可另选路径。输出时自动给含分隔符、引号、换行、首尾空格的字段加引号并转义 `"` |
| 新建/粘贴 | `新建 / 粘贴文本`：把 CSV/TSV 文本（例如从 Excel 复制的单元格）直接变成可编辑数据，之后可另存为 CSV |
| 多标签页 | 每个打开的文件（或新建/粘贴内容）各占一个标签页：数据、排序、筛选、搜索、页码、撤销栈互不影响；标签上标出未保存的 `●` 圆点；切换标签时自动恢复该文件的分隔符、编码、表头与搜索设置；关闭未保存的标签页前会确认，鼠标中键也能关闭标签 |
| 加载体验 | 解析按时间片异步执行并显示进度，不冻结界面；底部状态栏显示文件名、大小、编码、分隔符、行列数、解析耗时 |
| 跨平台 | 纯原生 HTML/CSS/JS 的单文件，零依赖、零构建产物依赖；跟随系统深色/浅色主题 |

### 实测性能（本机 Edge，200,000 行 × 10 列，约 15 MB）

- 打开并解析：约 **0.2 秒**（含进度渲染）
- 按数值列排序：约 **0.15–0.25 秒**
- 全表关键字搜索：约 **0.3 秒**（首次搜索会建立小写缓存，之后更快）
- 表格 DOM 只渲染当前页（默认 200 行），翻页即时

超过 12 万行时，排序/搜索前会先显示“排序中…/搜索中…”遮罩再计算，避免看起来像卡死。

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+O` | 打开文件（新标签页） |
| `Ctrl+T` | 新建标签页（打开粘贴文本弹窗） |
| `Ctrl+W` | 关闭当前标签页（未保存会确认；桌面版生效） |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 下一个 / 上一个标签页（桌面版生效） |
| `Ctrl+S` / `Ctrl+Shift+S` | 保存 / 另存为 |
| `Ctrl+F` | 聚焦搜索框（`Esc` 清空搜索） |
| `Ctrl+Z` / `Ctrl+Y`（或 `Ctrl+Shift+Z`） | 撤销 / 重做（焦点不在输入框时） |
| 编辑单元格时 `Enter` / `Shift+Enter` / `Esc` / `Tab` / `Shift+Tab` | 提交 / 换行 / 取消 / 提交并移动 |
| 选中单元格后 `Delete` | 清空内容 |
| 选中单元格后 `Ctrl+C` | 复制该单元格文本 |

也支持把文件直接拖到窗口任意位置打开。每次打开或拖入新文件都在新标签页中进行，不会覆盖已打开的文件。有未保存修改时，标签页圆点、标题栏和右上角会有提示；关闭未保存的标签页或关闭窗口前会确认。

> 普通浏览器会优先占用 `Ctrl+T` / `Ctrl+W` / `Ctrl+Tab`（对应浏览器自己的标签页操作）；在浏览器里请用标签栏的 `＋` / `✕` 或鼠标中键切换、关闭标签页，桌面版中这几个快捷键由应用自身处理。

## 桌面版（Windows / macOS / Linux）

桌面壳用 **Tauri 2**（系统 WebView，Rust 只搬字节，解析/编码/排序/保存逻辑与网页版完全共用）。

| 平台 | 安装包 | 说明 |
| --- | --- | --- |
| Windows x64 | `CSVReader_<ver>_win_x64_setup.exe` / `.msi` / `_portable.zip` | NSIS 按当前用户安装（免 UAC）；MSI 给静默部署；zip 解压即用 |
| macOS 11+ | `CSVReader_<ver>_mac_universal.dmg` / `.app.zip` | Intel + Apple Silicon 通用二进制；ad-hoc 签名，首次打开需右键 → 打开 |
| Linux x86_64 | `CSVReader_<ver>_linux_x86_64.AppImage` / `_linux_amd64.deb` | 需要系统有 WebKitGTK 4.1 |

桌面版相对网页版多出的能力：

- 原生「打开 / 另存为」对话框；`Ctrl+S` 直接原子写回原文件（同目录临时文件 + rename，不损坏原文件）
- 接管 `.csv` / `.tsv` / `.tab` 双击打开与右键「打开方式」
- 单实例：再次双击 CSV 复用已开窗口，在新标签页中打开（同一路径若已有未修改的标签页则直接切过去）
- 系统文件拖进窗口直接在新标签页中打开
- 关闭窗口时若任一标签页有未保存修改，弹原生确认框
- 保存仍遵守同一编码规则：统一输出 UTF-8（UTF-8 保留原 BOM 状态；GBK/UTF-16 源写 UTF-8 BOM 并在提示里说明）

从源码构建（需要 Rust stable、VS 2022 C++ 桌面开发或 Xcode CLT、Node 22）：

```powershell
cd desktop
npm install
npm run build          # 先构建前端 dist/index.html，再由 Tauri 编译并打当前平台安装包
```

三平台安装包由 GitHub Actions 自动构建并发布到 Releases：在 Actions 页面手动触发 `release`（默认直接发布 Release，tag 为 `v` + `tauri.conf.json` 版本号），或推送 `v*` tag（`git tag v1.0.0 && git push origin v1.0.0`）。详细方案、签名说明与 CI 见 [PACKAGING.md](PACKAGING.md)。

## 保存与编码说明

- 浏览器没有内置 GBK 等编码的**编码器**，所以保存统一输出 **UTF-8**：
  - 原文件是 UTF-8：保持原来的 BOM 状态（有 BOM 写 BOM，没有就不写）；
  - 原文件是 UTF-16 或 GBK/GB18030 等：输出 **UTF-8 带 BOM**（方便 Excel 正确识别中文），保存提示里会说明；
  - 如需其它编码，保存后的文件可用其它工具转码。
- Chrome / Edge（含 `file://` 本地打开）支持 File System Access API，`保存` 会直接写回原文件；Firefox / Safari 或无法写回时会退回为浏览器下载一份副本（保存在下载目录）。
- 桌面版没有浏览器限制：总是直接写回原路径（新建/粘贴内容首次保存走原生「另存为」）。

## 已知限制

- 受浏览器内存限制，建议单个文件在几百 MB 以内（15 MB 约 0.2 秒，100 MB 级别约 1–2 秒）。
- 多字符分隔符（如 `||`）自动检测只覆盖 `,` `Tab` `;` `|`，这类文件请在“分隔符 → 自定义…”里填写。
- 不解析、不保留 CSV 注释或转义扩展语法（按 RFC 4180 引号规则解析，宽松处理闭合引号后的多余字符）。
- 所有修改都发生在内存中，只有点“保存”才写盘；未保存关闭会提示。

## 目录结构

> 桌面版（Windows / macOS / Linux）的打包方案、接口契约、签名与 CI 见 [PACKAGING.md](PACKAGING.md)。

```
Reader/
├─ CsvReader.html        ← 成品：网页版单文件（由 scripts/build-web.mjs 生成，直接使用）
├─ LICENSE               ← MIT 开源协议
├─ PACKAGING.md          ← 桌面打包方案与实现说明
├─ samples/
│  └─ 示例数据.csv        ← 可直接拖入试用（含引号、逗号、换行、空值、空格）
├─ src/
│  ├─ core.js            ← 纯逻辑：解析、分隔符/编码检测、序列化、排序、筛选条件
│  ├─ host.js            ← 宿主适配层：WebHost（浏览器）/ DesktopHost（Tauri 壳）
│  ├─ app.js             ← 界面状态与交互
│  ├─ style.css          ← 样式（含深色模式）
│  └─ template.html      ← 页面骨架
├─ scripts/
│  ├─ build-web.mjs      ← 内联生成 dist/index.html（桌面壳用）和 CsvReader.html
│  └─ gen-icons.mjs      ← 生成 png / ico / icns 应用图标（纯 Node）
├─ desktop/              ← Tauri 2 桌面壳工程
│  ├─ package.json       ← @tauri-apps/cli 构建脚本（build 前自动生成图标）
│  └─ src-tauri/         ← Rust 壳（src/host.rs、src/lib.rs、tauri.conf.json；图标由 gen-icons.mjs 生成，不入库）
├─ build.mjs             ← 兼容入口（等价于 node scripts/build-web.mjs）
├─ .github/workflows/release.yml  ← 打 tag 自动出三平台安装包
└─ test/
   ├─ core.test.cjs      ← core 单元测试（node --test）
   ├─ bench.cjs          ← core 微基准（默认 30 万行）
   ├─ cdp.mjs            ← 无依赖的 Edge/Chrome headless CDP 客户端
   ├─ e2e.mjs            ← 网页版端到端测试（22 步）
   ├─ e2e-desktop.mjs    ← 桌面适配层测试（注入模拟 window.__TAURI__，11 步）
   ├─ e2e-tabs.mjs       ← 多标签页端到端测试（11 步）
   ├─ shots.mjs          ← 截图冒烟（空状态/深色/编辑态/窄屏）
   ├─ make_fixtures.py   ← 生成 fixtures（GBK、UTF-16、TSV、|| 分隔等，生成物不入库）
   └─ fixtures/          ← 测试用样例文件（首次跑测试前执行 python test/make_fixtures.py）
```

## 开发与测试

需要 Node 22+（端到端测试用系统已安装的 Edge 或 Chrome，无 npm 依赖）；`test/fixtures/` 里的 GBK/UTF-16 样例与桌面图标都由脚本生成、不入库，克隆后先跑一次生成命令。

```powershell
# 生成测试样例（克隆后首次 / 清理后需要）
python test/make_fixtures.py

# 修改 src/ 后重新生成 dist/index.html 和 CsvReader.html
node build.mjs

# 纯逻辑单元测试（17 项）
node --test test/core.test.cjs

# 网页版浏览器端到端测试（需要 Node 22 的 WebSocket/fetch，自动启动 headless Edge）
node test/e2e.mjs

# 桌面适配层端到端测试（模拟 Tauri 宿主）
node test/e2e-desktop.mjs

# 多标签页端到端测试
node test/e2e-tabs.mjs

# 截图冒烟（输出到 test/tmp/）
node test/shots.mjs

# 纯逻辑性能基准（可选行数参数）
node test/bench.cjs 300000

# 重新生成应用图标（npm run build 会自动先跑；单独执行用这个）
node scripts/gen-icons.mjs

# 构建当前平台桌面安装包（需要 Rust stable）
cd desktop; npm install; npm run build
```

测试入口与页面之间另有 `window.CsvReaderApp` 小接口（`loadText(name, text)`、`switchTab(id)`、`closeTab(id)`、`getState()`、`serialize()`），仅供自动化测试/脚本使用，不影响正常界面操作。