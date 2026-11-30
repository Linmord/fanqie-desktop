Go + React + TypeScript + 系统 WebView（Windows 用 WebView2，macOS 用 WebKit）。一个文件双击运行，浏览器里就是完整客户端。

**平台可用性**：只有 Windows x64 经过本机验证；macOS / Linux 桌面版由 CI 交叉编译产出，未经真机测试。

**新增**：正文页一键加入/移出书架、正文页跳书籍详情、书架「离线」选项卡、开源与关于里检查更新
**修复**：书籍状态恒显示「已完结」、段评翻页报错

没签名：Windows 在 SmartScreen 点「仍要运行」，macOS 在「隐私与安全性」放行，报损坏执行 `xattr -cr <文件>`，Linux 先 `chmod +x`。
