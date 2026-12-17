# Xshots · 推评与知乎截图

一键将 **X / Twitter 推文**、**知乎回答 / 文章 / 想法**及**多选精彩评论**合并生成高清 PNG 分享卡片，直接写入系统剪贴板。**100% 本地渲染，零构建、零登录、零追踪。**

## 效果预览

| 多选主帖与神评 | 一键合并生成高清卡片 |
| :---: | :---: |
| <img src="./assets/demo-select.jpg" alt="多选主帖与评论" width="380" /> | <img src="./assets/demo-result.jpg" alt="合并生成的柔雾卡片" width="380" /> |

## 核心特性

- **双站自适应（X + 知乎）**：按域名自动加载对应站点适配，互不干扰；弹窗自动识别当前页面，两站共用同一套画布风格、清晰度与水印配置。
- **主内容 + 多选神评合图**：在帖子 / 回答 / 文章 / 想法及每条评论右上角点击 `+` 加入多选，通过底部悬浮条一键合并为等宽高清长图（内置轻量 DOM 快照保护，滑出视口或关闭评论弹窗仍可正常导出）。
- **X / Twitter 专属优化**：2～4 张配图默认按原比例全宽竖排，告别原生宫格裁剪；自动适配浅色 / 深色 / 纯黑主题；弹窗内置 **X 原画视频下载**（支持多清晰度 MP4 与 GIF，一键直连官方 `video.twimg.com` 下载）。
- **知乎专属优化**：支持回答、专栏文章、想法及带子回复的父/子评论独立勾选（合并时子回复自动缩进并带竖线引导），自动补全「关注 / 首页」信息流中的外部作者信息，并规范顶部标题留白。
- **三种画布 × 三档清晰度**：支持「柔雾」「夜幕」「原色」与 `1× / 2× / 3×` 倍率，可自由开关互动数据、原文来源与右下角自定义水印。

## 安装方式（无需构建）

1. 下载本项目源码（或解压 `dist/Xshots-1.3.0.zip` 到固定目录）。
2. 在 Chrome / Edge / Brave 地址栏打开 `chrome://extensions`，开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择包含 `manifest.json` 的 `Xshots` 文件夹。
4. 打开或刷新 `x.com` / `zhihu.com` 页面即可使用。

## 目录结构

```text
Xshots/
├── manifest.json       # Chrome Manifest V3 多站点配置
├── shared.js           # 公共配置、站点识别、URL 解析与倍率计算
├── content.js / .css   # X / Twitter 适配与渲染合成引擎
├── sites/x-video-hook.js # X 页面只读视频变体监听器（MAIN world）
├── sites/zhihu.js/.css # 知乎适配、外置作者补全、父子评论与渲染合成引擎
├── background.js       # X & 知乎官方图床安全拉取、视频解析下载与剪贴板调度
├── offscreen.html/js   # 后台剪贴板 PNG 写入
├── popup.html/css/js   # 自适应双站点的统一设置与预览面板
├── icons/              # 扩展图标
├── vendor/             # 本地打包的 html2canvas 1.4.1 (MIT，含现代 CSS 颜色函数兼容补丁)
└── scripts/pack.ps1    # 一键打包发布 ZIP 脚本
```

## 打包发布

在 PowerShell 中运行以下命令，即可生成干净安装包 `dist/Xshots-1.3.0.zip`：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/pack.ps1
```

## 隐私与开源协议

- 详见 [PRIVACY.md](./PRIVACY.md)
- 基于 [MIT License](./LICENSE) 开源
