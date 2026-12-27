// 发布构建下隐藏 Windows 控制台窗口；debug 构建保留控制台便于看日志。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    csv_reader_lib::run()
}