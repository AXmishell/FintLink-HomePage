'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const cluster = require('node:cluster');

/*
 * 兜底自启动：
 * 宝塔「默认项目 / 传统项目」、nohup、直接 `node server.js` 等没有 pm2 / systemd 的环境，
 * 直接启动本文件时自动切到内置 launcher（cluster 单 worker）。这样更新完成后由 launcher
 * 自行滚动替换 worker，不再依赖外部守护拉起进程。
 *
 * 关闭方式：UPDATE_ZERO_DOWNTIME=0（退回单进程，更新后需手动重启）
 *           或 FINTLINK_NO_LAUNCHER=1（完全不使用内置 launcher）
 */
function builtinLauncherDisabled() {
  if (/^(0|false|no|off)$/i.test(String(process.env.UPDATE_ZERO_DOWNTIME || '').trim())) return true;
  return /^(1|true|yes|on)$/i.test(String(process.env.FINTLINK_NO_LAUNCHER || '').trim());
}

if (require.main === module &&
    cluster.isPrimary &&
    process.env.FINTLINK_LAUNCHER !== '1' &&
    !builtinLauncherDisabled()) {
  try {
    console.log('[server] 未检测到外部守护，使用内置 launcher 启动（更新后自动重启）');
    require('./launcher');
    return;
  } catch (err) {
    console.warn('[server] 内置 launcher 不可用，继续以单进程运行：' + err.message);
  }
}

const { WWW_ROOT, DATA_FILE } = require('./lib/paths');
const { TRUST_PROXY, json, text, sendHtml, isSameOrigin, securityHeadersFor } = require('./lib/http');
const { readConfig } = require('./lib/config');
const auth = require('./lib/auth');
const { injectSeo, injectSiteConfig, injectFooterScript } = require('./lib/seo');
const { serveStatic } = require('./lib/static');
const { handleApi } = require('./lib/api');
const { aliasRedirectUrl } = require('./lib/domain');
const generate = require('./lib/generate');
const update = require('./lib/update');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

if (!fs.existsSync(WWW_ROOT)) {
  console.error('缺少静态站点目录: ' + WWW_ROOT);
  process.exit(1);
}

/* ============ 页面 ============ */

async function readPage(name) {
  return fsp.readFile(path.join(WWW_ROOT, name), 'utf8');
}

async function serveIndex(req, res, config) {
  // 后台保存后已经生成好完整 HTML，优先直接发送，避免每次请求重复注入。
  if (config) {
    try {
      const generated = await generate.loadFresh(config);
      if (generated) return sendHtml(req, res, generated.html, 'no-store');
    } catch (err) {
      console.error('[generate]', err);
    }
  }

  return serveDynamicIndex(req, res, config);
}

/* 生成文件缺失、配置被手工修改或模板版本不匹配时的兜底路径。 */
async function serveDynamicIndex(req, res, config) {
  let html;
  try {
    html = await readPage('index.html');
  } catch (err) {
    return text(res, 404, 'Not Found');
  }

  try {
    config = config || await readConfig();
    html = injectSeo(html, config);
    html = injectSiteConfig(html, config);
    html = injectFooterScript(html, config);
  } catch (err) {
    console.error('[seo]', err);
  }

  // 入口页包含运行时配置，禁止缓存，避免 App 内置浏览器复用旧快照。
  sendHtml(req, res, html, 'no-store');
}

async function serveFooterScript(req, res) {
  let code = '';
  try {
    const config = await readConfig();
    const generated = await generate.loadFresh(config);
    if (generated) {
      code = generated.footer;
    } else if (config && config.site && typeof config.site.footerScript === 'string') {
      code = config.site.footerScript;
    }
  } catch (err) {
    console.error('[footer]', err);
  }

  const body = Buffer.from(code, 'utf8');
  res.writeHead(200, Object.assign({
    'Content-Type': 'text/javascript; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin'
  }, securityHeadersFor(req)));
  if (req.method === 'HEAD') return res.end();
  res.end(body);
}

async function serveAdmin(req, res) {
  let html;
  try {
    html = await readPage('admin.html');
  } catch (err) {
    return text(res, 404, 'Not Found');
  }

  // 视图切换由 www/js/admin.js 根据 /api/admin/session 完成
  sendHtml(req, res, html, 'no-store');
}

/* ============ HTTP 入口 ============ */

async function handleRequest(req, res) {
  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch (err) {
    return text(res, 400, 'Bad Request');
  }

  if (pathname.startsWith('/api/')) {
    if (!SAFE_METHODS.has(req.method) && !isSameOrigin(req)) {
      return json(res, 403, { error: '跨站请求被拒绝' });
    }
    return handleApi(req, res, pathname);
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return text(res, 405, 'Method Not Allowed');
  }

  let config = null;
  try {
    config = await readConfig();
  } catch (err) {
    console.error('[config]', err);
  }

  const redirectUrl = aliasRedirectUrl(req, config);
  if (redirectUrl) {
    res.writeHead(301, {
      Location: redirectUrl,
      'Content-Length': 0,
      'Cache-Control': 'no-store'
    });
    return res.end();
  }

  const routePath = pathname.toLowerCase();

  if (routePath === '/' || routePath === '/index.html') {
    return serveIndex(req, res, config);
  }

  if (routePath === '/admin' || routePath === '/admin/' || routePath === '/admin.html') {
    return serveAdmin(req, res);
  }

  if (routePath === '/footer.js') {
    return serveFooterScript(req, res);
  }

  return serveStatic(req, res, pathname);
}

const server = http.createServer(function (req, res) {
  handleRequest(req, res).catch(function (err) {
    console.error('[server]', err);
    if (!res.headersSent) return text(res, 500, 'Internal Server Error');
    res.destroy();
  });
});

server.on('clientError', function (err, socket) {
  if (err.code === 'ECONNRESET' || !socket.writable) {
    socket.destroy();
    return;
  }
  socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
});

server.on('error', function (err) {
  if (err && err.code === 'EADDRINUSE') {
    console.error('端口已被占用: ' + PORT);
  } else {
    console.error('[server]', err);
  }
  process.exit(1);
});

server.keepAliveTimeout = 5000;
server.headersTimeout = 20000;
server.requestTimeout = 30000;

/* ============ 启动 / 关停 ============ */

async function start() {
  if (!fs.existsSync(DATA_FILE)) {
    console.error('缺少配置文件: ' + DATA_FILE);
    process.exit(1);
  }

  const initializedAuth = await auth.ensureAuthFile();

  await update.cleanupStale();

  // 启动时重建一次：覆盖模板升级、生成文件丢失以及手工修改配置的情况。
  // 生成失败不阻塞启动，请求会回退到按请求注入。
  try {
    await generate.generate();
  } catch (err) {
    console.error('[generate] 预生成静态首页失败，将使用按请求注入:', err);
  }

  server.listen(PORT, HOST, function () {
    console.log('站点已启动: http://localhost:' + PORT);
    console.log('配置后台:  http://localhost:' + PORT + '/admin');
    if (TRUST_PROXY) {
      console.log('已启用 TRUST_PROXY，登录限流将使用 X-Forwarded-For 的第一个地址。');
    }
    if (initializedAuth) {
      console.log('已初始化管理员账号: ' + initializedAuth.username);
      console.log('初始密码: admin123');
      console.log('请登录后台修改账号密码，并在「账号安全」中启用 TOTP。');
    }
    // 告诉 launcher 当前 worker 已就绪，可以开始切换流量。
    if (cluster.isWorker && typeof process.send === 'function') {
      process.send({ type: 'ready', pid: process.pid });
    }
  });
}

start().catch(function (err) {
  console.error('[server]', err);
  process.exit(1);
});

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('收到 ' + signal + '，正在关闭服务…');
  server.close(function () {
    process.exit(0);
  });
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
  setTimeout(function () {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    process.exit(0);
  }, 5000).unref();
}

process.on('SIGINT', function () { shutdown('SIGINT'); });
process.on('SIGTERM', function () { shutdown('SIGTERM'); });

// launcher 滚动重启时先排空旧 worker，再退出。
if (cluster.isWorker && typeof process.send === 'function') {
  process.on('message', function (message) {
    if (message && message.type === 'shutdown') shutdown('launcher');
  });
  process.on('disconnect', function () { shutdown('launcher'); });
}
