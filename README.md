# 番茄小说桌面版

非官方的番茄小说客户端。前端（本仓库）开源，后端是 Go 写的本地服务（源码私有，只发布二进制），前端已经内嵌在服务端里——**下载一个文件，双击就有完整界面**，不需要装 Node、Rust 或任何运行时。

> ⚠️ 仅供学习与技术研究，严禁商用。使用前请阅读 [免责声明](./DISCLAIMER.md)。

## 下载

到 [Releases](https://github.com/Linmord/fanqie-desktop/releases) 按系统取一个文件：

| 系统 | 文件 |
| --- | --- |
| Windows x64 | `fanqie-server-<版本>-windows-amd64.exe` |
| Windows arm64 | `fanqie-server-<版本>-windows-arm64.exe` |
| macOS Apple 芯片 | `fanqie-server-<版本>-darwin-arm64` |
| macOS Intel | `fanqie-server-<版本>-darwin-amd64` |
| Linux x86_64 | `fanqie-server-<版本>-linux-amd64` |
| Linux arm64 | `fanqie-server-<版本>-linux-arm64` |

双击（macOS / Linux 先 `chmod +x`）就会起本地服务并自动打开系统浏览器。没有签名，首次可能被 SmartScreen 或「无法验证开发者」拦一下，放行即可；macOS 提示「已损坏」时执行 `xattr -cr <文件>`。

数据默认存在系统配置目录（Windows `%APPDATA%\fanqie-go\data`，macOS `~/Library/Application Support/fanqie-go/data`，Linux `~/.config/fanqie-go/data`），登录态、离线章节都在里面。想做成绿色版就加 `-data-dir ./data`，数据就落在程序旁边的 `data/`，整个文件夹拷走即可。

## 功能

- **发现 / 搜索 / 详情**：App 侧真实榜单（推荐 / 完本 / 番茄 / 黑马 / 热搜 / 听书 / 巅峰…），按书名或作者搜索
- **书架 / 历史**：本地书架；扫码登录后同步云书架与阅读进度，「历史」页能拉到全部阅读记录，包括只点开过封面没读正文的书
- **阅读器**：正文无章节限制、连续章节流、双页翻页、目录抽屉、书签、章内搜索、字号行距与四种主题
- **听书**：官方音频 + AI 朗读，0.75–3 倍速，支持媒体键
- **段评**：每段评论数、楼中楼回复、点赞发评
- **离线下载**：整本缓存到本地，断网也能读
- **摸鱼**：透明置顶小窗 + 老板键 `⌥Q`

## 本地开发

需要 Node.js 18+ 和一个 `fanqie-server`（从 Releases 下一个即可）。

```bash
npm install
npm run dev            # Vite 起在 http://localhost:5173
```

再把网关跑起来，然后带令牌打开开发地址：

```bash
./fanqie-server -addr 127.0.0.1:8787 -data-dir ./data -open=false
# 令牌在启动日志里，也可以读 data/ws-token.txt
# 浏览器打开 http://localhost:5173/?token=<令牌>
```

其他命令：`npm run typecheck` 类型检查、`npm run build:web` 只构建前端（产物打包进服务端）。

## 技术栈

React 18 · TypeScript · Vite · Ant Design 5 · Tailwind CSS 3 · Zustand 5；界面通过 WebSocket 调本地 Go 服务。

## 致谢

上游 [MoYiC6/fanqie-desktop](https://github.com/MoYiC6/fanqie-desktop)（原 Tauri + Rust 版，本仓库从这里 fork）·
[Jees996/fanqie-novel-downloader](https://github.com/Jees996/fanqie-novel-downloader)（App 接口签名与正文解密）·
[naiyQAQ/fanqie-assistant](https://github.com/naiyQAQ/fanqie-assistant)（加解密实现参考）

## 免责声明

本项目是非官方第三方客户端，与番茄小说及北京字节跳动科技有限公司无任何关联。仅供个人学习与技术研究，严禁商用或传播受版权保护的内容。完整条款见 [DISCLAIMER.md](./DISCLAIMER.md)。

## 许可证

[MIT](./LICENSE)
