# FintLink 个人小站

带 Node.js 可视化配置后台的个人主页。前端使用原生 HTML / CSS / JavaScript，后台使用 Node.js 内置模块，无需安装第三方依赖。

## 启动

需要 Node.js 24 或更高版本。

```bash
node server.js
# 或
npm start
```

启动后访问：

- 前台：<http://localhost:3000>
- 后台：<http://localhost:3000/admin>

首次启动会自动创建管理员账号：

- 账号：`admin`
- 密码：`admin123`
- TOTP：默认未启用，登录后可在「账号安全」中配置并启用

> 管理员账号只会在 `data/auth.json` 不存在时初始化一次。之后账号、密码和 TOTP 都在后台「账号安全」中修改。

> 登录会话保存在 HttpOnly Cookie 中。未设置 `SESSION_SECRET` 时，服务重启后需要重新登录。退出登录会使所有已签发会话失效；修改账号、密码或 TOTP 后，旧会话同样会立即失效。升级到当前版本后，旧格式的会话 token 会失效，重新登录即可。

## 可选环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址，仅本机访问可设为 `127.0.0.1` |
| `SESSION_SECRET` | 每次启动随机生成 | 固定会话签名密钥；设置后重启服务不会强制重新登录，多实例部署时必须保持一致 |
| `TRUST_PROXY` | 未启用 | 设为 `1` 时从 `X-Forwarded-For` 读取客户端 IP 用于登录限流，并按 `X-Forwarded-Proto` 判断 HTTPS（HSTS 与 Secure Cookie）。**仅在可信反向代理之后启用**，否则这些头可被伪造 |

```bash
# Linux / macOS
PORT=3000 SESSION_SECRET="请替换为足够长的随机字符串" TRUST_PROXY=1 node server.js
```

```powershell
# Windows PowerShell
$env:PORT='3000'; $env:SESSION_SECRET='请替换为足够长的随机字符串'; $env:TRUST_PROXY='1'; node server.js
```

## 测试

```bash
npm test
```

使用 Node.js 内置测试运行器，覆盖健康检查、未登录访问、敏感文件/源码路径绕过、SEO 注入、安全响应头、图片上传校验与退出登录撤销会话等场景，无需安装依赖。

## 目录结构

```text
www.fintlink.cn/
├── server.js             # 入口：路由、页面渲染与启动
├── lib/                  # 服务端模块
│   ├── paths.js          # 路径常量
│   ├── files.js          # 原子读写工具
│   ├── http.js           # 响应、请求体、Cookie、来源与代理判断
│   ├── domain.js         # 域名归一化与别名域名 301 跳转
│   ├── api.js            # API 路由与处理
│   ├── auth.js           # 密码、TOTP、会话与登录限流
│   ├── config.js         # 站点配置读写与校验
│   ├── upload.js         # 图片类型校验与上传落盘
│   ├── seo.js            # SEO 标签、内嵌配置与页脚脚本注入
│   └── static.js         # 静态文件与缓存
├── package.json
├── .gitignore            # 忽略管理员凭据、临时文件与日志
├── test/
│   └── security.test.js  # 安全回归测试
├── data/                 # 后端数据，位于静态目录之外
│   ├── site.json         # 站点配置数据
│   └── auth.json         # 管理员账号、密码哈希与 TOTP 密钥
└── www/                  # 静态站点根目录
    ├── index.html        # 前台页面
    ├── admin.html        # 后台页面
    ├── css/
    │   ├── style.css     # 前台样式
    │   └── admin.css     # 后台样式
    ├── js/
    │   ├── script.js     # 前台交互与配置渲染
    │   └── admin.js      # 后台配置界面
    ├── images/
    │   └── logo-fanghui.svg
    ├── uploads/          # 后台上传的图片（默认不提交 Git）
    └── assets/           # 预留静态资源
```

> 所有可通过浏览器访问的静态文件都放在 `www/` 下；`data/`、`lib/`、`server.js`、`package.json` 位于其外层，不会进入静态文件服务范围。

## 后台可配置内容

登录 `/admin` 后可以修改：

- **站点信息**：Logo、背景视频、页脚文案与备案信息、页脚自定义 JS
- **SEO 设置**：页面标题、描述、关键词、作者、canonical、收录规则、Favicon、Open Graph / Twitter 分享信息，以及多域名别名
- **个人资料**：头像图片/头像文字、昵称、简介、个人网址、社交图标
- **站点导航**：子站卡片，可指向站内页面（如 `#home`）或其他网站
- **常用工具**：导航栏工具下拉菜单
- **友情链接**：导航栏一级入口，以及页面内的说明文字、联系邮箱、友链卡片
- **账号安全**：管理员账号、密码修改、TOTP 密钥查看/启用/重置

修改后点击右上角「保存更改」，刷新前台页面即可看到效果。

> 页脚自定义 JS 保存在 `site.json` 的 `site.footerScript` 中，服务端通过 `/footer.js` 提供，并在首页解析完成后执行。填写时直接写 JS 代码，不要包含 `<script>` 标签。它可以读取和修改页面 DOM，等同于前台代码权限；请只粘贴可信内容。受站点 CSP 限制，代码不能加载外部脚本或使用 `eval`。

> 「站点信息」页提供「填入运行时间模板」按钮，会生成一段在页脚显示「本站已运行 X 天 X 小时 X 分 X 秒」的代码，默认建站日期为 `2024-01-01`，把代码中的 `START` 改成实际上线时间即可。

> SEO 信息会由 Node.js 服务直接注入到返回的 `www/index.html` 头部，便于搜索引擎和社交平台读取；前台脚本也会同步更新这些标签。

## 图片上传

后台的站点 Logo、Favicon、分享图片和头像图片都支持直接上传：

- 点击图片预览框或「上传图片」按钮选择文件，上传成功后会自动填入图片地址，再点击右上角「保存更改」生效。
- 支持 PNG、JPEG、GIF、WebP、AVIF、ICO 和 SVG，单个文件最大 5 MB。
- 图片保存在 `www/uploads/`，通过 `/uploads/文件名` 访问。文件名由原文件名和内容哈希组成，相同图片重复上传不会产生重复文件。
- 上传只接受真实图片内容（按文件头校验），伪装成图片的 HTML 等文件会被拒绝。
- 上传的 SVG 在被直接打开时会附带更严格的 CSP，禁止执行脚本。

> `www/uploads/` 已在 `.gitignore` 中忽略，备份站点时请连同该目录一起备份。

## 两步验证（TOTP）

1. 使用管理员账号登录后台，进入「账号安全」。
2. 将 TOTP 密钥手动添加到 Google Authenticator、Microsoft Authenticator 等验证器 App，或复制 otpauth 链接生成二维码。
3. 输入当前密码和验证器生成的 6 位验证码，点击「启用 TOTP」。
4. 启用后，下次登录需要同时输入账号、密码和动态验证码。

如果丢失验证器，可以删除 `data/auth.json` 后重启服务，系统会重新初始化管理员账号（会清除原密码与 TOTP 配置）。

## 数据与备份

站点配置保存在 `data/site.json`，管理员账号与 TOTP 密钥保存在 `data/auth.json`，后台上传的图片保存在 `www/uploads/`。备份这两个文件并复制 `www/uploads/` 目录即可完整备份站点。

> `data/auth.json` 已加入 `.gitignore`，**不要提交到 Git 仓库或公开分享**。它是明文密码哈希与 TOTP 密钥，泄露后等同于后台失守；如怀疑泄露，请立即修改密码并重置 TOTP。

前台通过 `GET /api/site` 读取配置，页脚自定义 JS 通过 `GET /footer.js` 加载。后台接口：

- `POST /api/login` 登录（账号、密码、TOTP 验证码）
- `POST /api/logout` 退出
- `GET /api/admin/session` 登录状态
- `GET /api/admin/config` 读取配置（需登录）
- `PUT /api/admin/config` 保存配置（需登录）
- `POST /api/admin/upload?name=avatar.png` 上传图片，请求体为图片原始二进制（需登录，最大 5 MB）
- `GET /api/admin/account` 读取管理员账号与 TOTP 信息（需登录）
- `PUT /api/admin/account` 修改管理员账号/密码（需登录）
- `POST /api/admin/account/totp/enable` 启用 TOTP（需登录）
- `POST /api/admin/account/totp/reset` 重新生成 TOTP 密钥（需登录）

## 多域名

站点采用「主域 + 别名」模式，主域由 `site.url` 决定，别名保存在 `site.aliasHosts` 中，可在后台「SEO 设置 → 多域名」按行填写。

- 访问别名域名的 `GET` / `HEAD` 请求会返回 `301`，跳转到主域并保留路径与查询串，例如 `https://fintlink.cn/about?x=1` → `https://www.fintlink.cn/about?x=1`。
- `/api/*` 不做跳转，避免后台的 `POST` / `PUT` 请求被改写；因此在别名域上调用接口仍然可用，但后台页面本身会跳到主域。
- 别名校验只接受主机名：不要带 `https://`、端口或路径，最多 20 个，且不能重复。
- 未知域名默认不跳转，仍按原样返回站点内容。
- 主域与别名的 DNS 都要解析到服务器；HTTPS 证书需要覆盖所有域名，或在 Nginx / Caddy 层直接完成 301。
- 反向代理需要正确传递 `Host` 头；启用 `TRUST_PROXY=1` 后会优先读取 `X-Forwarded-Host`。
- 同源校验会归一化默认端口：反代把 `Host` 写成 `example.com:443` / `example.com:80` 时，仍与浏览器发来的 `Origin: https://example.com` 视为同源；非标准端口（如 `:8443`）必须完全一致。浏览器带 `Sec-Fetch-Site: same-origin` 时直接放行，因此即使反代把 `Host` 改成内网地址也不会误报「跨站请求被拒绝」。
- 宝塔「反向代理」默认可能使用 `proxy_set_header Host $host:$server_port;`，推荐改为 `proxy_set_header Host $http_host;`，原样保留浏览器请求的域名与端口。

## 部署提示

- 请务必在首次登录后修改默认密码，并启用 TOTP。
- 静态文件根目录为 `www/`；使用 Nginx / Caddy 托管静态文件时，不要把项目根目录直接设为 web root。
- 建议通过 Nginx / Caddy 反向代理并启用 HTTPS；在代理后运行时设置 `TRUST_PROXY=1`，并固定 `SESSION_SECRET`。
- 静态文件访问已做规范化检查（反斜杠、大小写、点段、符号链接），`data/`、`server.js`、`package.json`、隐藏文件均无法通过 HTTP 读取。
- 已为页面设置 CSP、`X-Frame-Options`、`X-Content-Type-Options`、`Referrer-Policy` 等安全响应头；HTTPS 请求额外下发 HSTS。
- 修改账号、密码或 TOTP 会立即使所有旧登录会话失效。
- 使用 `pm2`、`systemd` 等工具守护 Node.js 进程。
