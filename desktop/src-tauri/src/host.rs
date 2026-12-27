//! 桌面壳的宿主侧实现：文件对话框、路径读写、待打开队列、脏标记与窗口标题。
//!
//! 约定（与 src/host.js 保持一致）：
//! - 命令参数一律 camelCase 由 Tauri 自动从 Rust 的 snake_case 映射；
//! - 读文件返回 `tauri::ipc::Response`（前端拿到 ArrayBuffer，不走 JSON 数组）；
//! - 写文件首选原始二进制负载 `[u32 LE 路径字节数][UTF-8 路径][文件字节]`，
//!   另提供 base64 兜底命令 `host_write_file_b64`；
//! - 编码判定与 BOM 处理全部在前端完成，Rust 只搬运字节；
//! - 「打开文件」统一走 `host://open-path` 事件 + `host_take_pending_open` 冷启动队列。

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogButtons, MessageDialogKind};

/// 壳维护的窗口状态：未保存标记、关闭确认防重入、冷启动/事件待打开路径队列。
#[derive(Default)]
pub struct HostState {
    dirty: Mutex<bool>,
    close_prompt_open: AtomicBool,
    pending_open: Mutex<VecDeque<String>>,
}

#[derive(Clone, Serialize)]
struct OpenPathPayload {
    path: String,
}

/// 从命令行参数（跳过 argv[0] 与 `-`/`--` 选项）里找第一个真实存在的文件。
pub fn first_file_arg(args: &[String]) -> Option<String> {
    for a in args.iter().skip(1) {
        if a.is_empty() || a.starts_with('-') {
            continue;
        }
        let p = std::path::Path::new(a);
        if p.is_file() {
            return Some(p.to_string_lossy().into_owned());
        }
    }
    None
}

/// 入队并广播一个「打开文件」请求。前端还没监听时由 `host_take_pending_open` 补取。
pub fn queue_open_path<R: Runtime>(app: &AppHandle<R>, path: String) {
    if let Some(state) = app.try_state::<HostState>() {
        if let Ok(mut q) = state.pending_open.lock() {
            q.push_back(path.clone());
        }
    }
    let _ = app.emit("host://open-path", OpenPathPayload { path });
}

fn file_path_to_string(fp: FilePath) -> Option<String> {
    match fp {
        FilePath::Path(p) => Some(p.to_string_lossy().into_owned()),
        FilePath::Url(u) => u
            .to_file_path()
            .ok()
            .map(|p| p.to_string_lossy().into_owned()),
    }
}

/* ----------------------------- 命令 ----------------------------- */

/// 弹出原生「打开」对话框，返回选中的路径（取消返回 None）。
/// 必须是 async：`blocking_*` 只能在非主线程调用。
#[tauri::command]
pub async fn host_pick_open_file(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .set_title("打开 CSV 文件")
        .add_filter("CSV / 文本文件", &["csv", "tsv", "tab", "txt"])
        .add_filter("所有文件", &["*"])
        .blocking_pick_file()
        .and_then(file_path_to_string)
}

/// 弹出原生「另存为」对话框，返回目标路径（取消返回 None）。不负责写文件。
#[tauri::command]
pub async fn host_pick_save_file(app: AppHandle, default_name: String) -> Option<String> {
    app.dialog()
        .file()
        .set_title("另存为")
        .set_file_name(default_name)
        .add_filter("CSV 文件", &["csv"])
        .add_filter("所有文件", &["*"])
        .blocking_save_file()
        .and_then(file_path_to_string)
}

/// 读文件：原始字节直接作为 ArrayBuffer 返回给前端。
#[tauri::command]
pub fn host_read_file(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("读取文件失败：{e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 写文件（首选通道）：原始二进制负载 `[u32 LE pathLen][utf8 path][bytes]`。
/// 先写同目录临时文件再 rename，避免写一半损坏原文件。
#[tauri::command]
pub fn host_write_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let raw: &[u8] = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.as_slice(),
        _ => return Err("无效的写入请求（需要原始二进制负载）".to_string()),
    };
    if raw.len() < 4 {
        return Err("无效的写入请求（负载过短）".to_string());
    }
    let path_len = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
    if raw.len() < 4 + path_len {
        return Err("无效的写入请求（路径长度越界）".to_string());
    }
    let path = std::str::from_utf8(&raw[4..4 + path_len])
        .map_err(|_| "无效的文件路径编码".to_string())?;
    let data = &raw[4 + path_len..];
    write_file_atomic(path, data)
}

/// 写文件（兜底通道）：base64 文本参数，仅当运行环境不支持原始二进制负载时使用。
#[tauri::command]
pub fn host_write_file_b64(path: String, data: String) -> Result<(), String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| format!("解码写入内容失败：{e}"))?;
    write_file_atomic(&path, &bytes)
}

/// 取走冷启动/早到事件里排队的待打开路径（前端初始化时调用一次）。
#[tauri::command]
pub fn host_take_pending_open(state: State<'_, HostState>) -> Option<String> {
    state
        .pending_open
        .lock()
        .ok()
        .and_then(|mut q| q.pop_front())
}

/// 前端同步未保存标记，供 Rust 在窗口关闭时决定是否弹确认。
#[tauri::command]
pub fn host_set_dirty(state: State<'_, HostState>, dirty: bool) {
    if let Ok(mut d) = state.dirty.lock() {
        *d = dirty;
    }
}

/// 同步窗口标题（文件名 + 未保存圆点）。
#[tauri::command]
pub fn host_set_title(window: tauri::WebviewWindow, title: String) {
    let _ = window.set_title(&title);
}

/* ----------------------------- 内部实现 ----------------------------- */

/// 原子写：同目录临时文件 → 保留原权限（unix）→ rename 覆盖。
/// 目标为符号链接时写到链接指向的真实文件。
fn write_file_atomic(path: &str, data: &[u8]) -> Result<(), String> {
    let original = std::path::Path::new(path);
    let resolved: std::path::PathBuf;
    let target: &std::path::Path = match std::fs::symlink_metadata(original) {
        Ok(meta) if meta.file_type().is_symlink() => {
            resolved = std::fs::canonicalize(original)
                .map_err(|e| format!("解析符号链接失败：{e}"))?;
            &resolved
        }
        _ => original,
    };

    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "无效的文件路径".to_string())?;
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无效的文件名".to_string())?;
    let tmp = parent.join(format!(
        ".{}.csvreader-tmp-{}",
        file_name,
        std::process::id()
    ));

    std::fs::write(&tmp, data).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("写入失败：{e}")
    })?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(target) {
            let mode = meta.permissions().mode();
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(mode));
        }
    }

    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("保存失败：{e}"));
    }
    Ok(())
}

/// 窗口关闭拦截：有未保存修改时阻止关闭并弹原生确认框。
pub fn handle_close_request(w: &tauri::WebviewWindow, api: &tauri::CloseRequestApi) {
    let app = w.app_handle();
    let Some(state) = app.try_state::<HostState>() else {
        return;
    };
    let dirty = state.dirty.lock().map(|d| *d).unwrap_or(false);
    if !dirty {
        return;
    }
    api.prevent_close();
    // 连续点击关闭时只弹一个框
    if state.close_prompt_open.swap(true, Ordering::SeqCst) {
        return;
    }

    let w2 = w.clone();
    app.dialog()
        .message("有未保存的修改，确定要关闭吗？未保存的内容将会丢失。")
        .title("CSV Reader")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "关闭".to_string(),
            "取消".to_string(),
        ))
        .show(move |confirmed| {
            let app2 = w2.app_handle();
            if let Some(st) = app2.try_state::<HostState>() {
                st.close_prompt_open.store(false, Ordering::SeqCst);
            }
            if confirmed {
                if let Some(st) = app2.try_state::<HostState>() {
                    if let Ok(mut d) = st.dirty.lock() {
                        *d = false;
                    }
                }
                app2.exit(0);
            }
        });
}