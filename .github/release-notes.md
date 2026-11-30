## 这个版本有什么

这一版把后端从 Rust 重写成了 Go 网关，前端也补了一批功能：

- **阅读历史**：能拉到番茄账号下的全部阅读记录（不只是书架），包括只点开过封面没读正文的书，章节行显示「书封页」。
- **发现好书**：换成 App 侧的榜单——推荐 / 完本 / 番茄 / 黑马 / 热搜 / 听书 / 巅峰，以及男频女频的精选与新书，「换一批」随时刷新。
- **离线下载**：整本按需缓存到本地，读完断网也能看。
- **听书倍速**：加到 2.5x 与 3x。
- **目录缓存**：从正文页返回章节目录不再重新加载，滚动位置也会记住。
- **修复**：书籍状态误显示「已完结」；收藏专辑分页导致的翻页报错；桌面端榜单命令缺失导致打包失败。

## 下载

| 系统 | 文件 |
| --- | --- |
| macOS（Apple 芯片） | `*-mac-arm64.dmg` |
| macOS（Intel） | `*-mac-x64.dmg` |
| Windows | `*-win-x64.exe` |
| Linux | `*-linux-x86_64.AppImage` |

## 首次打开

安装包都没有做代码签名，首次打开需要手动放行：

- **macOS**：提示「无法验证开发者」时，在「系统设置 → 隐私与安全性」里点「仍要打开」；提示「已损坏，无法打开」时，在终端执行 `xattr -cr /Applications/番茄小说.app`。
- **Windows**：SmartScreen 拦截时，点「更多信息 → 仍要运行」。
- **Linux**：`chmod +x fanqie-desktop-*.AppImage` 后运行。

## 项目

- 桌面端前端：https://github.com/Linmord/fanqie-desktop
- Go 网关（也可以在浏览器里直接用）：https://github.com/Linmord/fanqie-go

## 免责声明

本项目是非官方第三方客户端，仅供学习与技术研究，严禁商用。使用前请阅读[免责声明](https://github.com/Linmord/fanqie-desktop/blob/main/DISCLAIMER.md)。
