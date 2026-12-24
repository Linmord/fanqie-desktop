Go + React + TypeScript + Webview_go

**2.0.4：修复桌面端 WebView2 用户数据目录与登录态丢失**

2.0.4 修复桌面端每个新版本在 %APPDATA% 下新建 EBWebView 目录导致登录态丢失的问题：WebView2 用户数据现已固定到 %LOCALAPPDATA%\fanqie-desktop\WebView2，旧版登录态首次启动自动迁移并清理遗留旧目录。

**桌面端 WebView2 用户数据**
- 桌面端（`fanqie-app`、`fanqie-dev`、`fanqie-reader`）的 WebView2 用户数据目录统一固定为 `%LOCALAPPDATA%\fanqie-desktop\WebView2`，不同版本、所有窗口共用同一份登录态。
- 修复每个新版本 exe 都会在 `%APPDATA%` 下按 exe 文件名新建一份 `EBWebView` 目录，导致升级后需要重新登录、登录态丢失的问题。
- 首次启动自动查找并迁移旧版 `%APPDATA%\<旧 exe 名>\EBWebView` 登录态：优先当前 exe 同名目录，其次选择最近修改的 fanqie 白名单旧目录；同盘直接原子改名，跨盘完整复制后再改名，避免留下半截 profile。
- 迁移失败时本次启动回退使用旧目录且不删除任何旧数据，下次启动继续重试迁移；仅在迁移成功后清理遗留的 fanqie 旧版本目录，并避免误删其它程序或用户数据。
- 可用 `FANQIE_WEBVIEW_DATA_DIR` 或 `WEBVIEW2_USER_DATA_FOLDER` 指定独立用户数据目录，便于并行调试。

**升级说明**：本版为桌面端修复，无数据格式与接口变更，可直接覆盖安装或替换程序；旧版 WebView2 登录态会在首次启动时自动迁移，迁移成功后旧的 `%APPDATA%\fanqie-*.exe` 遗留目录会被清理。

**平台可用性**：Windows x64 桌面端修复；macOS / Linux 桌面版由 CI 构建，未经真机手测。Linux 桌面版需要 GTK 3 / WebKitGTK 4.1 与 glibc 2.39+。

未签名提示：Windows 在 SmartScreen 点「仍要运行」；macOS 在「隐私与安全性」放行，提示损坏时执行 `xattr -cr <文件>`；Linux 先 `chmod +x`。数据保存在系统配置目录，启动加 `-data-dir ./data` 可作为绿色版使用。
