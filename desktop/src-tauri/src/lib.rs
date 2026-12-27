//! CSV Reader 桌面壳（Tauri 2）入口。
//!
//! 负责：
//! - 注册插件（原生对话框、单实例）与宿主命令（见 host.rs）；
//! - 冷启动参数里的文件路径入队；
//! - 窗口关闭确认（未保存时弹原生对话框）与系统级文件拖放；
//! - 运行中再次打开文件（第二实例 argv / 系统拖放 / macOS `RunEvent::Opened`）统一走 `host://open-path`。

mod host;

use host::{
    first_file_arg, handle_close_request, host_pick_open_file, host_pick_save_file, host_read_file,
    host_set_dirty, host_set_title, host_take_pending_open, host_write_file, host_write_file_b64,
    queue_open_path, HostState,
};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    let initial_path = first_file_arg(&args);

    let app = tauri::Builder::default()
        // 单实例插件要最先注册：第二实例启动时把 argv 里的文件转给已有窗口
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(path) = first_file_arg(&argv) {
                queue_open_path(app, path);
            }
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(HostState::default())
        .invoke_handler(tauri::generate_handler![
            host_pick_open_file,
            host_pick_save_file,
            host_read_file,
            host_write_file,
            host_write_file_b64,
            host_take_pending_open,
            host_set_dirty,
            host_set_title,
        ])
        .setup(move |app| {
            let handle = app.handle();
            // 冷启动带文件（Windows/Linux 文件关联传 argv；macOS 走 RunEvent::Opened）
            if let Some(path) = initial_path {
                queue_open_path(handle, path);
            }
            if let Some(win) = app.get_webview_window("main") {
                let w = win.clone();
                win.on_window_event(move |event| match event {
                    // 有未保存修改时阻止关闭并弹原生确认框
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        handle_close_request(&w, api);
                    }
                    // 系统文件拖放（dragDropEnabled: true 时由壳接收，前端收 host://open-path）
                    tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                        for p in paths {
                            if p.is_file() {
                                queue_open_path(w.app_handle(), p.to_string_lossy().into_owned());
                            }
                        }
                    }
                    _ => {}
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building CSV Reader");

    app.run(move |app_handle, event| {
        // macOS：双击关联文件 / 拖到 Dock 图标时不会重启进程，而是发 Opened 事件
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event {
            for url in urls {
                if let Ok(p) = url.to_file_path() {
                    if p.is_file() {
                        queue_open_path(app_handle, p.to_string_lossy().into_owned());
                    }
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, &event);
    });
}