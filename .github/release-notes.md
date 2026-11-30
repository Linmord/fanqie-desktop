## v1.2.0

这个版本换了个形态：**一个文件就是全部**。

以前要装 Tauri 桌面外壳或者自己编译 Rust 后端，现在后端用 Go 重写成单文件服务，前端直接内嵌在二进制里，下载对应平台的那一个文件、双击运行，浏览器里就是完整客户端。Rust 代码已经全部删掉，本仓库只剩前端。

### 下载

| 系统 | 文件 |
| --- | --- |
| Windows x64 / arm64 | `fanqie-server-1.2.0-windows-amd64.exe` / `-arm64.exe` |
| macOS Apple 芯片 / Intel | `fanqie-server-1.2.0-darwin-arm64` / `-amd64` |
| Linux x86_64 / arm64 | `fanqie-server-1.2.0-linux-amd64` / `-arm64` |

校验和在同一页的 `SHA256SUMS.txt`。

### 首次运行

- Windows：SmartScreen 拦截时点「更多信息 → 仍要运行」。
- macOS：没有签名，第一次打开在「系统设置 → 隐私与安全性」里点「仍要打开」；提示文件损坏时执行 `xattr -cr <文件>`。
- Linux：`chmod +x fanqie-server-1.2.0-linux-amd64` 后运行。

启动后会自动打开浏览器（`-open=false` 可关掉）。数据默认在系统配置目录（Windows `%APPDATA%\fanqie-go\data`，macOS `~/Library/Application Support/fanqie-go`，Linux `~/.config/fanqie-go`），加 `-data-dir ./data` 可改成绿色版。

### 这一版的功能

- **发现好书**：App 侧真实榜单——推荐 / 完本 / 番茄 / 黑马 / 热搜 / 听书 / 巅峰，加上男频女频精选与新书，「换一批」随时刷新
- **阅读历史**：拉取账号下的全部阅读记录（重启 App 也在），包括只点开过封面没读正文的书，章节行显示「书封页」
- **听书倍速**：加到 2.5x、3x
- **离线下载**：整本缓存到本地，书架上显示进度，断网也能读
- **目录缓存**：从正文返回目录页不再重新加载，滚动位置也记得
- **修复**：书籍状态一直显示「已完结」、收藏专辑分页导致翻页报错

### 源码说明

前端（本仓库）是开源的；后端 Go 服务只发布二进制，不公开源码。想自己改界面，`npm run dev` 连一个已经下好的 `fanqie-server` 即可，见 README。

## 早期版本

v1.1.x 及更早是 Tauri + Rust 的桌面外壳，已停止维护并从 Releases 下架。
