<p align="center">
  <img src="./src/assets/logo.png" alt="番茄小说桌面版 Logo" width="92" height="92" />
</p>

<h1 align="center">番茄小说桌面版</h1>

<p align="center">
  <strong>把小说、漫画、短剧和听书，装进一个干净顺手的桌面客户端。</strong>
</p>

<p align="center">
  Go · React · TypeScript · WebView · 本地优先 · 跨平台
</p>

<p align="center">
  <a href="https://github.com/Linmord/fanqie-desktop/releases/latest">
    <img src="https://img.shields.io/github/v/release/Linmord/fanqie-desktop?style=flat-square&amp;label=release&amp;color=C96442" alt="最新版本" />
  </a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555555?style=flat-square" alt="支持平台" />
  <img src="https://img.shields.io/badge/stack-Go%20%2B%20React%20%2B%20TypeScript-1F6F8B?style=flat-square" alt="技术栈" />
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-3F7D4E?style=flat-square" alt="开源协议" />
  </a>
</p>

<p align="center">
  <a href="#界面预览"><strong>界面预览</strong></a> ·
  <a href="#功能全景"><strong>功能全景</strong></a> ·
  <a href="#下载与运行"><strong>下载与运行</strong></a> ·
  <a href="#系统架构"><strong>系统架构</strong></a> ·
  <a href="#本地开发"><strong>本地开发</strong></a> ·
  <a href="./DISCLAIMER.md"><strong>免责声明</strong></a>
</p>

> [!WARNING]
> 本项目是非官方第三方客户端，与番茄小说及北京字节跳动科技有限公司无任何关联，仅供学习与技术研究，**严禁商用**。使用前请阅读 [免责声明](./DISCLAIMER.md)。

---

## 为什么是它

| 你想要的 | 它能做到 |
| --- | --- |
| **一个客户端看完所有内容** | 小说、漫画、短剧、听书共享同一套发现、搜索、书架、历史与阅读/播放体验，不再在多个工具之间来回切换。 |
| **像桌面软件一样顺手** | Go 桌面壳内嵌前端与网关，调用系统 WebView，单文件双击即开；无需 Node、浏览器插件或额外运行时环境。 |
| **断网也还能用** | 书架、历史、阅读进度与已缓存的章节正文、漫画图片、听书音频和短剧视频都保存在本机，断网仍可继续读、听、看。 |
| **账号和隐私留在本地** | 登录 Cookie、设备指纹、书架、设置和播放偏好只写在本机；支持多账号隔离、每个账号独立设备指纹与自定义数据目录。 |
| **细节有人打磨** | 全应用主题联动、自定义背景与动效、全局返回/全屏热区、阅读器手势、开书翻页动画、统一加载卡片和重做的「开源与关于」页面。 |

## 界面预览

<p align="center">
  <img src="./docs/screenshots/home.png" alt="首页：发现好书、实时榜单与统一导航" width="100%" />
</p>
<p align="center"><sub><strong>发现</strong> · 实时榜单、多榜单切换、侧栏打开的标签与最近在看</sub></p>

<table align="center">
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/screenshots/drama.png" alt="短剧播放页：选集、清晰度、弹幕与本地播放" width="100%" />
      <br />
      <sub><strong>短剧</strong> · 在线播放、清晰度切换、选集与弹幕</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/screenshots/audio-book.png" alt="听书：正文高亮与播放控制" width="100%" />
      <br />
      <sub><strong>听书</strong> · 正文跟随、倍速与播放控制</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/screenshots/audio-man.png" alt="真人主播：口播稿与字幕" width="100%" />
      <br />
      <sub><strong>真人主播</strong> · 分集、口播稿与字幕同步</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/screenshots/comic.jpg" alt="漫画阅读：双页视野与自动阅读" width="100%" />
      <br />
      <sub><strong>漫画</strong> · 滚读/翻页、双页视野与自动阅读</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/screenshots/reader.jpg" alt="小说阅读器：主题、排版与书签" width="100%" />
      <br />
      <sub><strong>阅读器</strong> · 多种主题、排版缩放与书签</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/screenshots/bookshelf.jpg" alt="书架：分组、分类与阅读进度" width="100%" />
      <br />
      <sub><strong>书架</strong> · 云同步、分组、分类与批量管理</sub>
    </td>
  </tr>
</table>

## 功能全景

### 发现与内容

| 模块 | 能力 |
| --- | --- |
| **发现页** | 推荐、漫画、短剧、听书、完本、番茄、黑马、热搜、听书榜、巅峰等真实榜单；支持换一批、榜单缓存与记录进度。 |
| **搜索** | 同时检索书籍、漫画、短剧与听书，按类型分组展示。 |
| **详情与目录** | 书籍详情、完整目录、章节预览与云端进度；漫画、有声书、小说统一使用新版详情接口。 |
| **其他改编** | 聚合同一原著下的多季与多部改编剧，支持漫剧 / 真人剧 / AI 剧 / 听书分类筛选、批量探活、系列折叠与封面缓存。 |

### 阅读与漫画

| 模块 | 能力 |
| --- | --- |
| **小说阅读器** | 连续章节、双页翻页、书签、章内搜索、字号/行距/页宽调整、阅读缩放、自动阅读（滚动/翻页）与正文重载。 |
| **主题与字体** | 象牙、纸张、羊皮纸、护眼绿、雾蓝、夜间、墨黑等主题；可导入自定义 TTF/OTF 字体；支持背景图片、模糊、透明度、遮罩与鼠标动效。 |
| **漫画阅读** | 上下滚动 / 日漫 / 普通三种翻页，自然 / 双页 / 三页视野，跨章连读、预载张数、自动阅读与离线逐图缓存。 |
| **阅读交互** | 四角与侧边热区按几何避让正文；菜单/抽屉/弹窗打开时不拦截正文操作；开书时以摊开书本持续翻页作为加载动画。 |

### 听书与真人主播

| 模块 | 能力 |
| --- | --- |
| **真人主播 / AI 朗读** | 自动识别有声资源能力；真人书展示主播分集、口播稿与逐字字幕，AI 书在正文中走 TTS 朗读。 |
| **原小说直达** | 听书榜/推荐里的有声书自动反查原小说，从首页或书架点击直接进入对应正文并开始播放。 |
| **播放体验** | 0.75–3 倍速、音量/静音统一面板、定时关闭、媒体键、倍速与音色记忆；音色按书跨重启保存。 |
| **主播面板** | 全屏口播稿、分集目录、播放进度、字幕跟随与离开 3 秒自动恢复；迷你播放器支持贴边收起为侧边标签。 |

### 短剧

| 模块 | 能力 |
| --- | --- |
| **播放与选集** | 分集列表、上一集/下一集、自动续播下一季、画中画、全屏、0.5–5 倍速、画面比例（完整 / 裁切 / 拉伸）、音量记忆与键盘控制。 |
| **清晰度** | 设置中的「默认清晰度」只是默认偏好；播放器内可随时切换 360p–1080p 多档清晰度并保留当前进度，显式选档不会静默降级。 |
| **片源与缓存** | 官网公开明文片源经网关 Range 代理加速；其余集数走新版 App 签名取流与本地解密转码。各清晰度独立缓存，兼容旧缓存与自动选择最高已缓存档。 |
| **评论与弹幕** | 剧评、集评、回复、楼中楼、点赞、作者/置顶/楼主徽标、SVIP 贴纸与粉丝称号；弹幕、表情选择与表情弹幕渲染。 |
| **下载与管理** | 单集/批量下载、真实下载与转码进度、准备遮罩、下载任务列表与缓存资源按书清理；角落显示当前任务状态。 |

### 书架、历史与离线

| 模块 | 能力 |
| --- | --- |
| **云书架** | 登录后同步番茄云书架，兼容小说与有声书；本地书架同时保留分组、排序与筛选。 |
| **历史记录** | 合并云端历史与本地最近阅读/观看记录，覆盖小说、漫画、短剧、听书；书卡显示当前章节/集数与进度。 |
| **离线缓存** | 整本小说、漫画逐图、听书音频、短剧视频均可离线；断网时优先读本地，失败时给出可读提示。 |
| **批量操作** | 书架批量选择、取消收藏；离线批量删除带实时进度与中止，失败项自动保留。 |

### 账号、设备与外观

| 模块 | 能力 |
| --- | --- |
| **多账号** | 扫码登录多个番茄账号，侧栏账号菜单快速切换、添加或退出；书架、历史、侧栏标签和播放记录按账号隔离。 |
| **设备身份** | 每个账号独立保存设备指纹与 DID/IID；设置里可查看当前设备、编辑品牌/型号/系统参数、选择预置画像、切换自动注册/固定身份或重新生成指纹。 |
| **分账号偏好** | 短剧清晰度、倍速、画面比例、弹幕、音量/静音、短剧进度与竖屏状态、听书记录按账号分别记忆。 |
| **界面细节** | 设置分为通用 / 外观 / 存储 / 设备指纹；全局左上角返回热区、右上角全屏热区、统一四点加载动画 + 主题卡片，以及重做的「开源与关于」弹窗。 |

## 下载与运行

最新版：**[v1.7.0](https://github.com/Linmord/fanqie-desktop/releases/tag/v1.7.0)** · [全部 Releases](https://github.com/Linmord/fanqie-desktop/releases)

v1.7.0 提供以下单文件产物：

| 平台 | 桌面版（双击打开窗口） | 服务端版（浏览器访问） |
| --- | --- | --- |
| Windows x64 | `fanqie-desktop-1.7.0-windows-amd64.exe` | `fanqie-server-1.7.0-windows-amd64.exe` |
| Windows arm64 | — | `fanqie-server-1.7.0-windows-arm64.exe` |
| macOS Apple Silicon | `fanqie-desktop-1.7.0-darwin-arm64` | `fanqie-server-1.7.0-darwin-arm64` |
| macOS Intel | `fanqie-desktop-1.7.0-darwin-amd64` | `fanqie-server-1.7.0-darwin-amd64` |
| Linux x64 | `fanqie-desktop-1.7.0-linux-amd64` | `fanqie-server-1.7.0-linux-amd64` |
| Linux arm64 | — | `fanqie-server-1.7.0-linux-arm64` |

**桌面版**：双击即可启动，内嵌前端、Go 网关与系统 WebView，无需 Node 或浏览器。

**服务端版**：适合浏览器访问或放在 NAS / 服务器上；启动后加 `-open` 会自动打开默认浏览器，也支持 `-addr`、`-data-dir`、`-token`、`-open=false`：

```bash
./fanqie-server-1.7.0-linux-amd64 -open
# 指定端口与绿色数据目录
./fanqie-server-1.7.0-linux-amd64 -addr 127.0.0.1:8787 -data-dir ./data -open=false
```

macOS / Linux 下载后先加执行权限：

```bash
chmod +x ./fanqie-desktop-1.7.0-darwin-arm64
./fanqie-desktop-1.7.0-darwin-arm64
```

> [!NOTE]
> **平台状态**：Windows x64 经本机实测与真实接口验证；macOS 与 Linux 产物由 CI 构建，未经真机手测。Linux 桌面版需要 GTK 3 / WebKitGTK 4.1 与 glibc 2.39+。
>
> **未签名提示**：Windows 首次运行请在 SmartScreen 选择「仍要运行」；macOS 在「隐私与安全性」中放行，若提示已损坏执行 `xattr -cr <文件>`；Linux 先 `chmod +x`。

## 系统架构

```mermaid
flowchart LR
  UI["React + TypeScript + Vite 界面"]
  Shell["Go 桌面壳 / 系统 WebView"]
  Server["Go 网关 fanqie-server"]
  Local["本地 JSON / 章节缓存 / 漫画图 / 音频 / 短剧缓存"]
  Upstream["番茄 App / 网页接口"]
  Media["ffmpeg / ffprobe"]

  UI <-->|"WebSocket RPC"| Server
  Shell -->|"内嵌并启动"| Server
  Server <--> Local
  Server <--> Upstream
  Server -->|"解密转码 / HEIC 转换"| Media
```

- **前端**：React 18 + TypeScript + Vite + Ant Design，位于 `fanqie-desktop` 仓库（本仓库）。
- **网关**：Go 实现的 `fanqie-server`，负责签名请求、设备注册与恢复、账号管理、解密、缓存与本地媒体处理；源码位于配套的私有仓库 `fanqie-go`。
- **桌面壳**：`fanqie-app` 把服务端与前端打进单个可执行文件，启动时释放并拉起本地服务，用系统 WebView 打开窗口；同样可以只用服务端版通过浏览器访问。
- **数据**：全部以本机文件和 JSON 保存；业务逻辑集中在 `internal/`，WebSocket 与 HTTP 只是薄适配层。

## 本地开发

### 环境要求

- Node.js 20+（CI 使用 Node.js 22）
- Go 1.27.3+（以 `fanqie-go/go.mod` 为准）
- `ffmpeg` / `ffprobe`：使用短剧解密转码与 HEIC 图片转换时需要

### 前端

```bash
git clone https://github.com/Linmord/fanqie-desktop.git
cd fanqie-desktop
npm install
npm run dev
```

常用检查：

```bash
npm run typecheck   # TypeScript 类型检查
npm test            # Node 单元测试
npm run build       # Vite 生产构建
```

### 连接本地网关

前端通过 WebSocket 连接 Go 网关。配套的 `fanqie-go` 源码仓库目前为私有仓库；外部用户可以从前端 Release 下载对应平台的 `fanqie-server` 二进制，有源码权限的开发者也可在 `fanqie-go` 中构建并启动网关：

```bash
./fanqie-server -open=false
```

另开终端运行前端后，浏览器打开 `http://localhost:5173/?token=<启动日志中的令牌>`。网关提供 WebSocket 与静态托管，桌面端和服务端版共用同一套前端产物。

### 构建桌面版

在 `fanqie-go` 仓库根目录执行（Windows 需要 Go + gcc / MSYS2）：

```powershell
pwsh -File scripts\build-app.ps1 -Version dev
```

产物位于 `dist/fanqie-desktop.exe`。正式发布由打 tag 触发 CI，一次构建六平台服务端与四平台桌面单文件，并生成 `SHA256SUMS.txt`。

## 数据与隐私

- **数据目录**：默认在系统配置目录下（Windows `%APPDATA%\fanqie-go\data`，macOS `~/Library/Application Support/fanqie-go/data`，Linux `~/.config/fanqie-go/data`）；启动加 `-data-dir ./data` 即为绿色版。
- **账号信息**：多账号 Cookie 存在本机 `accounts.json`（仅当前用户可读），当前账号镜像到 `account.json`；`device.json` 保存设备注册信息、指纹和取流状态。请勿分享数据目录。
- **本地存储**：书架、设置、书签、分组、阅读/听书/短剧进度与偏好均为本地 JSON；离线正文在 `chapters/`，导入字体在 `fonts/`（清单 `fonts.json`）。
- **网络行为**：除向番茄官方接口请求内容与检查 GitHub 更新外，不上传本地数据。
- **清理与迁移**：设置 → 存储可按类型查看和迁移数据目录、逐项清理缓存；登录信息不受影响。

## 参与贡献

欢迎提交 [Issue](https://github.com/Linmord/fanqie-desktop/issues) 反馈问题或建议。提交 Issue 时请尽量附上平台、版本号、复现步骤与相关日志（请先移除 Cookie、设备 ID 等隐私信息）。

发布流程：前端版本 PR 合并到 `main` 后，在网关仓库打 `v*` tag，CI 会构建六平台产物并同步 Release 与 `version.json` 到本仓库。

## 致谢

项目的接口签名、解密与客户端实现参考了以下开源项目：

| 项目 | 说明 |
| --- | --- |
| [MoYiC6/fanqie-desktop](https://github.com/MoYiC6/fanqie-desktop) | 上游 Tauri 桌面项目 |
| [Jees996/fanqie-novel-downloader](https://github.com/Jees996/fanqie-novel-downloader) | App 接口签名与正文解密参考 |
| [naiyQAQ/fanqie-assistant](https://github.com/naiyQAQ/fanqie-assistant) | 上游参考的加解密实现 |

同时感谢上游合入的请求签名、章节接口、阅读主题、书架分组与导入字体等改进（[#16](https://github.com/MoYiC6/fanqie-desktop/pull/16)、[#15](https://github.com/MoYiC6/fanqie-desktop/pull/15)、[#14](https://github.com/MoYiC6/fanqie-desktop/pull/14)、[#9](https://github.com/MoYiC6/fanqie-desktop/pull/9)）。

## 许可与声明

- 代码以 [MIT License](./LICENSE) 开源。
- 第三方组件与移植声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
- 本项目仅供学习与技术研究，**严禁商用**；请支持正版并阅读完整的 [免责声明](./DISCLAIMER.md)。

<p align="center">
  <sub>如果这个项目对你有帮助，欢迎点亮 Star 支持持续维护。</sub>
</p>
