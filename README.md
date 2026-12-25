# YouTube 桌面客户端（WebKitGTK 版）

基于 WebKitGTK 4.1 + PyGObject 的 YouTube 独立桌面应用，面向 Deepin 25 Linux 定制。

## 功能特性

- **多账号隔离**：每个账号独立 WebContext / profile，登录态持久化，免二次登录
- **无标签页 / 地址栏**：纯净单页浏览模式
- **广告拦截**：Content Filter 规则 + 播放器广告状态检测快进
- **字幕翻译**：直接在 YouTube 原生字幕上替换文本，保留原生样式，复用 Google 翻译免费接口（多 client 降级）
- **评论 / 直播聊天翻译**
- **SponsorBlock**：自动跳过赞助、自我推广、订阅提醒、片头片尾等片段
- **原生全屏**：绕开 WebKitGTK 2.54 在 Deepin 25 上的 HTML5 全屏崩溃 bug，改用 `GtkWindow.fullscreen()` + 影院模式
- **内置插件设置面板**：播放器控制栏图标，可配置开关、字幕样式、跳过类别等

## 运行

依赖系统 Python 3.12 + PyGObject + WebKitGTK 4.1：

```bash
/usr/bin/python3 youtube_app.py
```

应用数据（登录态、配置、过滤规则缓存）保存在 `~/.local/share/youtube-app/`，首次运行自动创建。

## 快捷键

| 按键 | 功能 |
|------|------|
| F11 | 全屏切换 |
| Ctrl+T | 回到首页 |
| Ctrl+R | 刷新 |
| Ctrl+Left / Right | 后退 / 前进 |
| Ctrl+Shift+D | 诊断播放器结构 |

## 文件说明

| 文件 | 作用 |
|------|------|
| `youtube_app.py` | 主程序：窗口、账号、全屏、翻译后端、消息处理 |
| `translate.js` | 字幕 / 评论 / 聊天翻译 |
| `adblock.js` | 播放器广告检测与快进 |
| `adblock-rules.json` | WebKit Content Filter 规则 |
| `fullscreen.js` | 全屏按钮拦截，转发给原生窗口 |
| `sponsorblock.js` | SponsorBlock 片段跳过 |
| `plugin-ui.js` | 控制栏设置图标与配置面板 |
