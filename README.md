# 番茄小说桌面版

Go + React + TypeScript + Webview_go


> ⚠️ 仅供学习与技术研究，严禁商用。见[免责声明](./DISCLAIMER.md)。

## 前端展示
<p align="center">
  <img src="./docs/screenshots/home.png" width="880" height="500" alt="发现页：实时榜单，左侧栏带打开的标签、下载任务与最近在看">
</p>

<p align="center">
  <img src="./docs/screenshots/audio-book.png" width="880" height="500" alt="听书：正文高亮与真人主播播放条">
</p>

<p align="center">
  <img src="./docs/screenshots/audio-man.png" width="880" height="500" alt="真人主播：口播稿与字幕时间轴">
</p>

<p align="center">
  <img src="./docs/screenshots/comic.jpg" width="880" height="500" alt="漫画阅读：双页视野，底部导航带自动阅读开关">
</p>

<table align="center">
  <tr>
        <td align="left" valign="top">
      <img src="./docs/screenshots/comic-portrait.jpg" width="200" height="400" alt="漫画竖屏：单页大图，适合条漫与竖版分镜">
    </td>
    <td align="right" valign="top">
      <img src="./docs/screenshots/drama.png" width="700" alt="短剧播放页：选集、弹幕字幕与本地转码播放">
    </td>
    </tr>
</table>

## 功能

- **发现 / 搜索**：App 侧真实榜单（推荐 / 漫画 / 短剧 / 完本 / 番茄 / 黑马 / 热搜 / 听书 / 巅峰），换一批随时刷
- **短剧**：书城短剧推荐、播放页，本地转码(需配置ffmepg目录）
- **书架 / 历史**：云书架同步；「历史」能拉到全部阅读记录，包括只点开过封面没读正文的书；书架支持分组（分组栏筛选、右键书籍移到分组、右键分组重命名或删除）
- **阅读器**：连续章节、双页翻页、书签、章内搜索、四种主题（跟随应用 / 象牙 / 纸张 / 羊皮纸 / 护眼绿 / 雾蓝 / 夜间 / 墨黑）、字号行距可调，可导入自己的 ttf/otf 字体；自动阅读（滚动和翻页两种模式都支持，停留时长可调，手动一碰就暂停）；正文疑似截断时给提示与「重新加载」
- **漫画**：图片流阅读，上下滚动 / 日漫 / 普通三种翻页，跨章连读（翻到章末继续滑就接下一话），自动阅读（底部导航开关 + 设置里调速度、预载张数），离线逐图下载；书架、历史、离线里的漫画封面带「漫」字角标
- **听书**：官方音频 + AI 朗读，0.75–3 倍速，支持媒体键
- **段评**：段末评论数、楼中楼、点赞发评
- **离线下载**：整本缓存，断网可读；漫画连图片一起下，断网照样翻

## 本地开发

```bash
npm install && npm run dev            # Vite 跑在 5173
./fanqie-server -open=false           # 另开一个终端跑网关，令牌在启动日志里
# 浏览器打开 http://localhost:5173/?token=<令牌>
```

其他命令：`npm run typecheck`、`npm run build:web`。

## 数据存储与应用说明

**数据存放**：书架、阅读进度、书签、阅读设置、书架分组（`shelf_groups.json`）都是本地 JSON，默认在系统配置目录——Windows `%APPDATA%\fanqie-go\data`、macOS `~/Library/Application Support/fanqie-go/data`、Linux `~/.config/fanqie-go/data`；离线下载的正文放在同目录的 `chapters/` 里，导入的字体在 `fonts/`（清单 `fonts.json`）。启动时加 `-data-dir ./data` 就是绿色版，整个目录可以随身带。

**账号**：扫码登录后令牌只写在本机 `data/account.json`，点「退出登录」即删除；不上传任何服务器，除了番茄自己的接口。

**运行方式**：`fanqie-desktop-*` 是带窗口的桌面版，双击就开；`fanqie-server-*` 是无窗口版本，加 `-open` 会用默认浏览器打开同一个界面，适合扔在服务器或 NAS 上。

**平台与签名**：只有 Windows x64 经过本机验证；macOS、Linux 的桌面版由 CI 交叉编译产出，没有真机验证。所有产物都没签名——Windows 首次运行在 SmartScreen 点「仍要运行」，macOS 在「隐私与安全性」里放行，提示「已损坏」就执行 `xattr -cr <文件>`，Linux 先 `chmod +x`。

## 致谢

[MoYiC6/fanqie-desktop](https://github.com/MoYiC6/fanqie-desktop) ·
[Jees996/fanqie-novel-downloader](https://github.com/Jees996/fanqie-novel-downloader) ·
[naiyQAQ/fanqie-assistant](https://github.com/naiyQAQ/fanqie-assistant)

这一版从上游合入的部分：新版请求签名 x-gorgon / x-helios / x-medusa（[#16](https://github.com/MoYiC6/fanqie-desktop/pull/16)）、单章正文接口与诊断日志（[#15](https://github.com/MoYiC6/fanqie-desktop/pull/15)）、四种阅读主题（[#14](https://github.com/MoYiC6/fanqie-desktop/pull/14)）、书架分组与导入字体（[#9](https://github.com/MoYiC6/fanqie-desktop/pull/9)）。

[MIT](./LICENSE)
