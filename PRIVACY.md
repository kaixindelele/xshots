# Xshots（推评与知乎截图）隐私说明

Xshots 仅在用户主动点击截图按钮后，于浏览器本地将选中的 X / Twitter 帖子、知乎回答 / 文章 / 想法及评论渲染为 PNG 图片。

- **零后端与追踪**：不设服务器、账号体系、统计分析或遥测，绝不上传任何内容或截图。
- **最小页面与媒体读取**：仅声明 `activeTab`（仅在用户主动点击扩展图标时读取当前标签页域名）以及 X / 知乎官方域名访问权限；为在截图中还原头像、配图、公式与视频封面，以及在用户主动点击时下载 X 原画视频，扩展仅向官方媒体域名（X：`pbs.twimg.com`、`abs.twimg.com`、`video.twimg.com`、`cdn.syndication.twimg.com`；知乎：`*.zhimg.com`、`static.zhihu.com`、`www.zhihu.com/equation`）请求公开媒体资源，不携带 Cookie 凭据，绝不经由第三方后端。
- **本地存储与下载**：画布风格、清晰度与水印偏好仅保存在本机 `chrome.storage.local` 中；仅在用户主动点击「下载 MP4」时调用浏览器 `downloads` 权限将官方 MP4 保存到本地。
- **剪贴板安全**：仅声明 `clipboardWrite` 与 `offscreen` 权限用于将生成的 PNG 写入系统剪贴板（支持浏览器切到后台时完成复制），复制完成后立即销毁隐藏页面，从不读取剪贴板内容。

Xshots 是开源独立工具，与 X Corp. 及北京智者天下科技（知乎）均无隶属或合作关系。
