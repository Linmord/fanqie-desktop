# 番茄小说桌面版

非官方的番茄小说客户端。**下载一个文件，双击就能用**——前端已经内嵌在后端里，不用装 Node、Rust 或任何运行时。

<img src="./docs/screenshots/home.jpg" width="880" alt="发现页">

> ⚠️ 仅供学习与技术研究，严禁商用。见[免责声明](./DISCLAIMER.md)。

## 下载

到 [Releases](https://github.com/Linmord/fanqie-desktop/releases) 按系统取一个文件：

| 系统 | 文件 |
| --- | --- |
| Windows x64 / arm64 | `fanqie-server-<版本>-windows-amd64.exe` / `-arm64.exe` |
| macOS 芯片 / Intel | `-darwin-arm64` / `-darwin-amd64` |
| Linux x64 / arm64 | `-linux-amd64` / `-arm64` |

双击（macOS / Linux 先 `chmod +x`）会起本地服务并自动打开浏览器。没签名，首次被 SmartScreen 或「无法验证开发者」拦一下，放行即可；macOS 提示「已损坏」执行 `xattr -cr <文件>`。

数据默认在系统配置目录（Windows `%APPDATA%\fanqie-go\data`），加 `-data-dir ./data` 就是绿色版。

## 功能

- **发现 / 搜索**：App 侧真实榜单（推荐 / 完本 / 番茄 / 黑马 / 热搜 / 听书 / 巅峰…），换一批随时刷
- **书架 / 历史**：云书架同步；「历史」能拉到全部阅读记录，包括只点开过封面没读正文的书
- **阅读器**：连续章节、双页翻页、书签、章内搜索、四种主题、字号行距可调
- **听书**：官方音频 + AI 朗读，0.75–3 倍速，支持媒体键
- **段评**：段末评论数、楼中楼、点赞发评
- **离线下载**：整本缓存，断网可读；还有透明置顶小窗（老板键 `⌥Q`）

## 本地开发

```bash
npm install && npm run dev            # Vite 跑在 5173
./fanqie-server -open=false           # 另开一个终端跑网关，令牌在启动日志里
# 浏览器打开 http://localhost:5173/?token=<令牌>
```

其他命令：`npm run typecheck`、`npm run build:web`。

## 说明

前端（本仓库）开源；后端 Go 服务只发布二进制，源码不公开。界面通过 WebSocket 调本地服务。

感谢上游 [MoYiC6/fanqie-desktop](https://github.com/MoYiC6/fanqie-desktop)、[Jees996/fanqie-novel-downloader](https://github.com/Jees996/fanqie-novel-downloader)、[naiyQAQ/fanqie-assistant](https://github.com/naiyQAQ/fanqie-assistant)。

[MIT](./LICENSE)
