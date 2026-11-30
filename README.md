# FintLink 个人小站

带 Node.js 可视化配置后台的个人主页。前端使用原生 HTML / CSS / JavaScript，后台使用 Node.js 内置模块，无需安装第三方依赖。

## 启动

需要 Node.js 24 或更高版本。

```bash
node launcher.js
# 或
npm start
```

> `launcher.js` 是稳定启动入口：默认等价于 `node server.js`，同时支持蓝绿发布与零停机滚动重启。也可以继续用 `node server.js` 直接启动，但无法使用蓝绿发布。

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
| `ENABLE_UPDATER` | 启用 | 设为 `0` / `false` / `no` / `off` 关闭后台一键更新；关闭后只能查看版本，不能应用更新 |
| `UPDATE_REPO` | `AXmishell/FintLink-HomePage` | 更新来源仓库，格式为 `owner/repo`；一般无需修改 |
| `UPDATE_BRANCH` | `main` | 默认跟随更新的分支 |
| `UPDATE_SOURCE` | `branch` | 更新目标：`branch` 跟随分支最新提交；`release` 使用最新 Release 的 tag |
| `UPDATE_STRATEGY` | `inplace` | `inplace` 逐文件覆盖；`release` 构建独立版本目录并切换 `current` 软链（蓝绿发布，需用 `launcher.js` 启动） |
| `UPDATE_DELETE_STALE` | 启用 | 设为 `0` / `false` / `no` / `off` 时不删除远端已移除的旧文件 |
| `UPDATE_ZERO_DOWNTIME` | 未启用 | 以 `launcher.js` 启动并设为 `1` 时启用 cluster 滚动重启，更新期间不断服务 |
| `WORKERS` | `1` | 零停机模式下 worker 数量，建议 1~4 |
| `UPDATE_KEEP_RELEASES` | `5` | 蓝绿发布保留的历史版本数量 |
| `GITHUB_TOKEN` | 未设置 | 可选。GitHub 未认证 API 限额为每小时 60 次，频繁检查更新时可配置只读 token |
| `APP_GENERATED_DIR` | `data/generated` | 预生成静态首页的存放目录；蓝绿发布时默认随 `data/` 共享，一般无需修改 |

> 也可以复制 `.env.example` 为 `.env` 并填写，`npm start` 会自动加载；`.env` 已被 `.gitignore` 忽略，不要提交。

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

使用 Node.js 内置测试运行器，覆盖健康检查、未登录访问、敏感文件/源码路径绕过、SEO 注入、静态页面预生成与回退、安全响应头、图片上传校验、退出登录撤销会话，以及更新差异计算、回滚、蓝绿发布切换等场景，无需安装依赖。

## 目录结构

```text
www.fintlink.cn/
├── server.js             # 入口：路由、页面渲染与启动
├── launcher.js           # 稳定启动入口：单进程兼容、蓝绿版本解析与 cluster 零停机
├── lib/                  # 服务端模块
│   ├── paths.js          # 路径常量（支持共享 data/uploads 的蓝绿布局）
│   ├── files.js          # 原子读写工具
│   ├── http.js           # 响应、请求体、Cookie、来源与代理判断
│   ├── domain.js         # 域名归一化与别名域名 301 跳转
│   ├── api.js            # API 路由与处理
│   ├── auth.js           # 密码、TOTP、会话与登录限流
│   ├── config.js         # 站点配置读写与校验
│   ├── upload.js         # 图片类型校验与上传落盘
│   ├── seo.js            # SEO 标签、内嵌配置与页脚脚本注入
│   ├── generate.js       # 预生成静态首页与页脚（保存/启动时生成，请求时优先使用）
│   ├── static.js         # 静态文件与缓存
│   ├── release.js        # 蓝绿发布：current 软链、版本目录与共享目录
│   └── update.js         # 在线更新：检查、下载、校验、备份、回滚与发布
├── package.json
├── .gitignore            # 忽略管理员凭据、临时文件与日志
├── test/
│   ├── security.test.js  # 安全回归测试
│   └── generate.test.js  # 静态预生成与失效回退测试
├── data/                 # 后端数据，位于静态目录之外
│   ├── site.json         # 站点配置数据
│   ├── auth.json         # 管理员账号、密码哈希与 TOTP 密钥
│   ├── generated/        # 预生成的首页、footer.js 与 meta.json（运行时生成）
│   ├── update-status.json# 最近一次在线更新的状态（运行时生成）
│   └── update-log.json   # 在线更新审计日志（运行时生成）
├── .update/              # 更新运行时目录（自动生成，不进入版本库）
│   ├── manifest.json     # 由更新器管理的文件清单，用于清理旧文件
│   ├── backups/<时间戳>/  # 就地更新的备份
│   └── releases/<版本>/   # 蓝绿发布的完整代码快照
├── current -> .update/releases/<版本>  # 蓝绿发布时指向当前版本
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

> 所有可通过浏览器直接访问的静态文件都放在 `www/` 下；`data/`、`lib/`、`server.js`、`package.json` 位于其外层，不会进入静态文件服务范围。`data/generated/` 中的预生成首页只由 `/` 路由读取，同样不能通过静态路径直接访问。

## 后台可配置内容

登录 `/admin` 后可以修改：

- **站点信息**：Logo、背景视频、页脚文案与备案信息、页脚自定义 JS
- **SEO 设置**：页面标题、描述、关键词、作者、canonical、收录规则、Favicon、Open Graph / Twitter 分享信息，以及多域名别名
- **个人资料**：头像图片/头像文字、昵称、简介、个人网址、社交图标
- **关于本站**：首页个人名片下方的导语、正文段落、速览信息与时间线，可单独开关
- **站点导航**：子站卡片，可指向站内页面（如 `#home`）或其他网站
- **常用工具**：导航栏工具下拉菜单
- **友情链接**：导航栏一级入口，以及页面内的说明文字、联系邮箱、友链卡片
- **账号安全**：管理员账号、密码修改、TOTP 密钥查看/启用/重置（启用后密钥自动隐藏）

修改后点击右上角「保存更改」，刷新前台页面即可看到效果。

> 页脚自定义 JS 保存在 `site.json` 的 `site.footerScript` 中，服务端通过 `/footer.js` 提供，并在首页解析完成后执行。填写时直接写 JS 代码，不要包含 `<script>` 标签。它可以读取和修改页面 DOM，等同于前台代码权限；请只粘贴可信内容。受站点 CSP 限制，代码不能加载外部脚本或使用 `eval`。

> 「站点信息」页提供「填入运行时间模板」按钮，会生成一段在页脚显示「本站已运行 X 天 X 小时 X 分 X 秒」的代码，默认建站日期为 `2024-01-01`，把代码中的 `START` 改成实际上线时间即可。

> SEO 信息会在后台保存时预生成到 `data/generated/index.html`，请求 `/` 时直接发送这份 HTML；前台脚本也会同步更新这些标签。生成文件缺失、配置被手工修改或模板随版本更新时，会自动回退到 Node.js 按请求注入，不会出现空白页。

> 预生成产物位于 `data/generated/`，不会作为静态目录暴露。后台保存成功后立即重建；服务启动时也会重建一次，以覆盖模板升级和生成文件丢失的情况。生成失败不会影响保存，前台会继续使用按请求注入。

## 图片上传

后台的站点 Logo、Favicon、分享图片和头像图片都支持直接上传：

- 点击图片预览框或「上传图片」按钮选择文件，上传成功后会自动填入图片地址，再点击右上角「保存更改」生效。
- 支持 PNG、JPEG、GIF、WebP、AVIF、ICO 和 SVG，单个文件最大 5 MB。
- 图片保存在 `www/uploads/`，通过 `/uploads/文件名` 访问。文件名由原文件名和内容哈希组成，相同图片重复上传不会产生重复文件。
- 上传只接受真实图片内容（按文件头校验），伪装成图片的 HTML 等文件会被拒绝。
- 上传的 SVG 在被直接打开时会附带更严格的 CSP，禁止执行脚本。

> `www/uploads/` 已在 `.gitignore` 中忽略，备份站点时请连同该目录一起备份。

## 在线更新

后台「系统更新」页可以从 GitHub 检查并安装新版本，适合由 pm2、systemd 或宝塔守护的部署环境。

### 默认启用与关闭

在线更新默认启用，无需额外配置。需要关闭时：

```bash
# Linux / macOS
ENABLE_UPDATER=0 SESSION_SECRET="足够长的随机字符串" node launcher.js
```

```powershell
# Windows PowerShell
$env:ENABLE_UPDATER='0'; $env:SESSION_SECRET='足够长的随机字符串'; node launcher.js
```

- 设为 `0` / `false` / `no` / `off` 时，「系统更新」只显示版本信息，不提供一键更新。
- 建议同时固定 `SESSION_SECRET`。使用 `launcher.js` 且未设置时，会自动生成并保存到 `.update/session-secret`，多 worker 与重启后会话保持一致。

### 两种发布方式

| 方式 | 配置 | 说明 |
| --- | --- | --- |
| 就地覆盖 | `UPDATE_STRATEGY=inplace`（默认） | 只覆盖有变化的文件，旧文件备份到 `.update/backups/<时间戳>/` |
| 蓝绿发布 | `UPDATE_STRATEGY=release` | 把新版本完整构建到 `.update/releases/<版本>/`，校验通过后原子切换 `current` 软链，旧版本保留可回切 |

蓝绿发布必须用 `launcher.js` 启动：`launcher.js` 每次启动/重启都会解析 `current`，worker 从当前版本目录运行，而 `data/` 与 `www/uploads/` 始终指向部署根目录，不会随版本复制。

### 工作方式

1. 「检查更新」读取 GitHub 目标分支（默认 `main`）的最新提交，逐个比对 Git blob SHA。
2. 「立即更新」需要重新输入当前密码；启用 TOTP 时还需要动态验证码。
3. 只下载有变化的文件，校验大小与 SHA 后写入暂存目录。
4. 按策略写入：
   - `inplace`：先备份原文件，再原子覆盖；失败自动回滚。
   - `release`：以当前版本为基线构建新版本目录，写入并校验关键文件后切换 `current`；失败删除半成品，旧版本不受影响。
5. 更新完成后写入 `data/update-status.json` 与审计日志 `data/update-log.json`。
6. 重启方式按优先级选择：
   - `launcher.js` + `UPDATE_ZERO_DOWNTIME=1`：通过 IPC 让 cluster 先拉起新 worker，就绪后再排空旧 worker，实现零停机；
   - 检测到 pm2 / systemd：退出进程交给管理器拉起；
   - 都没有：状态变为「等待重启」，需要手动重启。

### 零停机示例

```bash
# pm2（推荐 fork 模式启动 launcher.js）
UPDATE_ZERO_DOWNTIME=1 WORKERS=2 pm2 start launcher.js --name fintlink

# systemd 的 ExecStart 同样改为 node launcher.js，并设置环境变量 UPDATE_ZERO_DOWNTIME=1
```

> 零停机依赖 cluster 共享端口与 `SESSION_SECRET`。若未固定密钥，`launcher.js` 会自动持久化；直接 `node server.js` 启动则仍会在重启后要求重新登录。
>
> 请使用 pm2 的 fork 模式（单实例）启动 `launcher.js`，不要同时启用 pm2 cluster 模式，否则多个 launcher 会各自监听同一端口导致冲突。

### 删除旧文件

更新器会把每次成功发布的文件清单写入 `.update/manifest.json`。下次更新时，远端已删除、且清单中记录过的文件会被备份后删除；用户自己添加的文件、`data/`、`www/uploads/`、`.env*`、日志和入口文件不会删除。需要保留旧文件时设置 `UPDATE_DELETE_STALE=0`。

### 安全与限制

- 更新源固定为 `UPDATE_REPO` 指定的仓库，只通过 HTTPS 访问 GitHub，不能改成任意地址。
- 始终不会覆盖 `data/`、`www/uploads/`、`.git/`、`node_modules/`、`.update/`、`current`、`.env*` 和日志文件，站点配置与上传图片不受影响。
- 默认跟随分支最新提交；发布版落后于分支时不会被用来降级。需要稳定版可设置 `UPDATE_SOURCE=release`。
- 远端 `package.json` 版本低于当前版本时会阻止更新；可通过远端修正版本号后重新检查。
- GitHub API 未认证限额为每小时 60 次；国内服务器若无法访问 GitHub，需要为 Node.js 进程配置代理（如 `HTTPS_PROXY`）。
- 更新过程中进程被强制中断时，可就地更新可从 `.update/backups/<时间戳>/` 取回文件；蓝绿发布可直接把 `current` 指回旧版本目录后重启。
- `.update/`、`data/update-status.json`、`data/update-log.json` 已加入 `.gitignore`，不会进入版本库。
- 同一部署目录只允许一个更新任务（`.update/update.lock`），多实例共享目录时可避免并发覆盖。

> 在线更新本质上允许远端代码在本机执行，请只使用可信仓库，并务必启用 TOTP。

## 两步验证（TOTP）

1. 使用管理员账号登录后台，进入「账号安全」。
2. 未启用时每次刷新后台都会生成新的待启用密钥，请以页面当前显示的密钥为准；也可以点击「重新生成密钥」立即换一把（只需要当前密码）。
3. 将 TOTP 密钥手动添加到 Google Authenticator、Microsoft Authenticator 等验证器 App，或复制 otpauth 链接生成二维码。
4. 输入当前密码和验证器生成的 6 位验证码，点击「启用 TOTP」。
5. 启用后，密钥与 otpauth 链接会从接口和页面中隐藏；如需更换，使用「重新生成 TOTP 密钥」并重新启用。
6. 启用后，登录页的验证码输入框会在账号密码验证通过后自动出现，下次登录需要同时输入账号、密码和动态验证码。

未启用的待配置密钥会在每次刷新后台时自动轮换，轮换本身不会使当前会话失效；如果已经录入验证器，请以刷新后页面显示的密钥为准。启用、重置 TOTP 或修改账号后，当前会话会自动续签，其他旧会话立即失效。

如果丢失验证器，可以删除 `data/auth.json` 后重启服务，系统会重新初始化管理员账号（会清除原密码与 TOTP 配置）。

## 数据与备份

站点配置保存在 `data/site.json`，管理员账号与 TOTP 密钥保存在 `data/auth.json`，后台上传的图片保存在 `www/uploads/`。备份这两个文件并复制 `www/uploads/` 目录即可完整备份站点。

> 蓝绿发布时程序代码位于 `.update/releases/<版本>/`，上述站点数据仍在部署根目录，不随版本变化；需要保留回滚能力时再备份 `.update/releases/`。

> `data/auth.json` 已加入 `.gitignore`，**不要提交到 Git 仓库或公开分享**。它是明文密码哈希与 TOTP 密钥，泄露后等同于后台失守；如怀疑泄露，请立即修改密码并重置 TOTP。

前台通过 `GET /api/site` 读取配置，页脚自定义 JS 通过 `GET /footer.js` 加载。后台接口：

- `POST /api/login` 登录（账号、密码；启用 TOTP 时需再提交验证码）
- `POST /api/logout` 退出
- `GET /api/admin/session` 登录状态
- `GET /api/admin/config` 读取配置（需登录）
- `PUT /api/admin/config` 保存配置（需登录）
- `POST /api/admin/upload?name=avatar.png` 上传图片，请求体为图片原始二进制（需登录，最大 5 MB）
- `GET /api/admin/account` 读取管理员账号与 TOTP 信息（需登录；启用后不返回密钥）
- `PUT /api/admin/account` 修改管理员账号/密码（需登录）
- `POST /api/admin/account/totp/enable` 启用 TOTP（需登录）
- `POST /api/admin/account/totp/reset` 重新生成 TOTP 密钥（需登录）
- `POST /api/admin/account/totp/refresh` 刷新未启用的待配置 TOTP 密钥（需登录）
- `GET /api/admin/update/status` 读取更新状态与最近结果（需登录）
- `POST /api/admin/update/check` 检查 GitHub 是否有新版本（需登录）
- `POST /api/admin/update/apply` 应用更新（需登录，并重新验证密码/TOTP）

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
- 首页在后台保存和进程启动时预生成到 `data/generated/`，由 Node 直接发送，避免每次请求重复注入。如果想让 Nginx 直接托管 `/`，需要把首页指向 `data/generated/index.html`，并在 Nginx 侧自行实现别名域名 301 与安全响应头，否则会丢失现有行为。
- 建议通过 Nginx / Caddy 反向代理并启用 HTTPS；在代理后运行时设置 `TRUST_PROXY=1`，并固定 `SESSION_SECRET`。
- 静态文件访问已做规范化检查（反斜杠、大小写、点段、符号链接），`data/`、`server.js`、`package.json`、隐藏文件均无法通过 HTTP 读取。
- 已为页面设置 CSP、`X-Frame-Options`、`X-Content-Type-Options`、`Referrer-Policy` 等安全响应头；HTTPS 请求额外下发 HSTS。
- 修改账号、密码或 TOTP 会立即使所有旧登录会话失效。
- 使用 `pm2`、`systemd` 等工具守护 Node.js 进程，入口建议使用 `launcher.js`：
  - 普通部署：`pm2 start launcher.js --name fintlink`；
  - 零停机：`UPDATE_ZERO_DOWNTIME=1 WORKERS=2 pm2 start launcher.js --name fintlink`。
- 蓝绿发布需要 `launcher.js` 解析 `current`；直接 `node server.js` 时更新会拒绝 release 策略，避免覆盖了文件却仍运行旧代码。
