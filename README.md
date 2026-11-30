# 番茄小说桌面版

非官方的番茄小说客户端，支持 macOS / Windows / Linux 和浏览器。

> ⚠️ 仅供学习与技术研究，严禁商用。使用前请阅读 [免责声明](./DISCLAIMER.md)。

![发现页](./docs/screenshots/home.jpg)

## 这个 fork 改了什么

上游是 [MoYiC6/fanqie-desktop](https://github.com/MoYiC6/fanqie-desktop)（Tauri + Rust）。这个 fork 把**后端换成了 Go 网关**，并修了一批上游的问题：

| | 说明 |
| --- | --- |
| Go 网关 | Rust 后端逐接口移植为 Go（[fanqie-go](https://github.com/Linmord/fanqie-go)），`fanqie-server` 直接托管前端，**纯浏览器也能跑**，不必装 Tauri |
| 阅读历史 | 接入 App 的 `read_history/list` 接口，能拉到全部阅读记录，包括只点开过封面、没进正文的书 |
| 榜单 | 发现页改用 App 侧真实榜单（推荐 / 完本 / 番茄 / 黑马 / 热搜 / 听书 / 巅峰…），支持换一批 |
| 离线下载 | 整本下载到本地，书架显示下载进度，断网也能读 |
| 听书倍速 | 上限从 2x 提到 3x（补上 2.5x） |
| 修复 | 书籍状态全显示「已完结」、从正文返回目录页重新加载 |

## 功能

- **发现 / 搜索 / 详情**：App 侧榜单、按书名或作者搜索、完整目录
- **书架 / 历史**：本地书架随时可用；扫码登录后同步云书架与阅读进度
- **阅读器**：正文无章节限制、连续章节流、双页翻页、目录抽屉、书签、章内搜索、字号行距与四种主题可调
- **听书**：官方音频 + AI 朗读，0.75–3 倍速，支持媒体键
- **段评**：每段评论数、楼中楼回复、点赞发评
- **摸鱼**：透明置顶小窗 + 老板键 `⌥Q`

## 快速开始

### 浏览器 / 本地服务（推荐）

先在 [fanqie-go](https://github.com/Linmord/fanqie-go) 构建网关，再让它托管本仓库的前端：

```bash
cd fanqie-desktop && npm install && npm run build

cd ../fanqie-go
go build -o bin/fanqie-server ./cmd/fanqie-server
./bin/fanqie-server -addr 127.0.0.1:8787 -static ../fanqie-desktop/dist
```

打开 <http://127.0.0.1:8787/>，侧栏登录番茄账号即可。

### 桌面端（Tauri）

```bash
npm install
npm run dev      # 开发模式
npm run build    # 打包当前平台
```

需要 Node.js 18+ 和 [Rust 工具链](https://www.rust-lang.org/tools/install)。

## 技术栈

Tauri 2 · React 18 · TypeScript · Vite 6 · Ant Design 5 · Tailwind CSS 3 · Zustand 5 · Go（网关）

## 致谢

[Jees996/fanqie-novel-downloader](https://github.com/Jees996/fanqie-novel-downloader)（App 接口签名与正文解密）·
[naiyQAQ/fanqie-assistant](https://github.com/naiyQAQ/fanqie-assistant)（加解密实现参考）

## 免责声明

本项目是非官方第三方客户端，与番茄小说及北京字节跳动科技有限公司无任何关联。仅供个人学习与技术研究，严禁商用或传播受版权保护的内容。完整条款见 [DISCLAIMER.md](./DISCLAIMER.md)。

## 许可证

[MIT](./LICENSE)
