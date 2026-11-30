'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.TEST_PORT) || 4319;
const BASE = 'http://127.0.0.1:' + PORT;
const TEST_USERNAME = 'admin';
const TEST_PASSWORD = 'test-password-123';
const TEST_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

let child;
let runRoot;

function decodeBase32(input) {
  const clean = String(input || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totpCode(secret, step) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(step));
  const digest = crypto.createHmac('sha1', decodeBase32(secret)).update(buffer).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary =
    ((digest[offset] & 127) << 24) |
    ((digest[offset + 1] & 255) << 16) |
    ((digest[offset + 2] & 255) << 8) |
    (digest[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, '0');
}

function currentTotp(secret) {
  return totpCode(secret, Math.floor(Date.now() / 30000));
}

function seedTestData() {
  runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fintlink-test-'));
  fs.cpSync(path.join(ROOT, 'www'), path.join(runRoot, 'www'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'lib'), path.join(runRoot, 'lib'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(runRoot, 'server.js'));
  fs.copyFileSync(path.join(ROOT, 'launcher.js'), path.join(runRoot, 'launcher.js'));

  const dataDir = path.join(runRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const config = {
    site: {
      name: 'FintLink Test',
      title: 'FintLink Test · 首页',
      description: '测试站点描述',
      url: 'https://example.com',
      aliasHosts: ['alias.example', 'gpcn.cc', 'www.gpcn.cc'],
      robots: 'index,follow'
    },
    profile: { socials: [] },
    nav: { sites: [], tools: [] },
    friends: { items: [] }
  };
  fs.writeFileSync(path.join(dataDir, 'site.json'), JSON.stringify(config, null, 2) + '\n');

  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(TEST_PASSWORD, salt, 64);
  const now = new Date().toISOString();
  const auth = {
    username: TEST_USERNAME,
    passwordSalt: salt.toString('hex'),
    passwordHash: hash.toString('hex'),
    totpSecret: TEST_TOTP_SECRET,
    totpEnabled: false,
    createdAt: now,
    updatedAt: now
  };
  fs.writeFileSync(path.join(dataDir, 'auth.json'), JSON.stringify(auth, null, 2) + '\n', { mode: 0o600 });
}

async function waitForServer() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(BASE + '/api/health');
      if (response.ok) return;
    } catch (err) {
      // 服务尚未就绪
    }
    await new Promise(function (resolve) { setTimeout(resolve, 100); });
  }
  throw new Error('测试服务启动超时');
}

function requestWithHost(pathname, host, options) {
  options = options || {};
  return new Promise(function (resolve, reject) {
    const req = http.request({
      host: '127.0.0.1',
      port: PORT,
      path: pathname,
      method: options.method || 'GET',
      headers: Object.assign({ Host: host }, options.headers || {})
    }, function (res) {
      res.resume();
      res.on('end', function () {
        resolve({ status: res.statusCode, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function login() {
  const response = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: TEST_USERNAME, password: TEST_PASSWORD })
  });
  assert.equal(response.status, 200);
  const setCookie = response.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie.startsWith('site_admin='), '登录后应下发会话 Cookie');
  return cookie;
}

function logout(cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  return fetch(BASE + '/api/logout', {
    method: 'POST',
    headers,
    body: '{}'
  });
}

function stopChild() {
  return new Promise(function (resolve) {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(function () {
      child.kill('SIGKILL');
      resolve();
    }, 4000);
    child.once('exit', function () {
      clearTimeout(timer);
      resolve();
    });
    child.kill();
  });
}

before(async function () {
  seedTestData();
  child = spawn(process.execPath, ['server.js'], {
    cwd: runRoot,
    // 测试关心 HTTP 行为，不用内置 cluster，避免 Windows 上清理子进程不稳定。
    env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1', UPDATE_ZERO_DOWNTIME: '0' }),
    stdio: 'ignore'
  });
  await waitForServer();
});

after(async function () {
  await stopChild();
  if (runRoot) {
    fs.rmSync(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('健康检查可用', async function () {
  const response = await fetch(BASE + '/api/health');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
});

test('未登录无法读取后台配置', async function () {
  const response = await fetch(BASE + '/api/admin/config');
  assert.equal(response.status, 401);
});

test('敏感文件与源码无法通过静态路径读取', async function () {
  const paths = [
    '/data/auth.json',
    '/data/site.json',
    '/data/generated/index.html',
    '/data/generated/meta.json',
    '/data/generated/footer.js',
    '/data%5Cauth.json',
    '/data%5Csite.json',
    '/Data/auth.json',
    '/DATA%5CAUTH.JSON',
    '/data%5C..%5Cdata/auth.json',
    '/images/%2e%2e/data/auth.json',
    '/images/../data/auth.json',
    '//data/auth.json',
    '/server.js',
    '/SERVER.JS',
    '/package.json',
    '/PACKAGE.JSON',
    '/.git/config',
    '/.env',
    '/%2e%2e/server.js',
    '/..%5Cserver.js'
  ];

  for (const item of paths) {
    const response = await fetch(BASE + item, { redirect: 'manual' });
    assert.equal(response.status, 404, item + ' 应返回 404，实际为 ' + response.status);
    await response.arrayBuffer();
  }
});

test('首页由服务端注入 SEO、配置与安全响应头', async function () {
  const response = await fetch(BASE + '/');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store', '入口页应禁止缓存');
  assert.match(response.headers.get('content-type') || '', /text\/html/);
  assert.ok(response.headers.get('content-security-policy'));
  assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');

  const html = await response.text();
  assert.ok(html.includes('id="site-config"'), '应内嵌站点配置');
  assert.ok(html.includes('<meta property="og:title"'), '应注入 Open Graph 标题');
  assert.ok(html.includes('<link rel="canonical"'), '应注入 canonical');

  assert.ok(html.includes('href="/css/style.css"'), '样式应使用根绝对路径');
  assert.ok(html.includes('src="/js/script.js"'), '脚本应使用根绝对路径');
  assert.ok(!html.includes('href="css/style.css"'), '不应再使用相对样式路径');
  assert.ok(!html.includes('src="js/script.js"'), '不应再使用相对脚本路径');
  assert.ok(!html.includes('src="./images/'), '图片不应使用相对路径');

  // 配置必须仍在入口脚本之前注入，页面才能同步读取
  const configIndex = html.indexOf('id="site-config"');
  const scriptIndex = html.indexOf('src="/js/script.js"');
  assert.ok(configIndex !== -1 && scriptIndex !== -1 && configIndex < scriptIndex);
});

test('首页优先使用预生成文件，生成标记缺失时回退到按请求注入', async function () {
  const generatedDir = path.join(runRoot, 'data', 'generated');
  const html = fs.readFileSync(path.join(generatedDir, 'index.html'), 'utf8');
  const metaFile = path.join(generatedDir, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));

  assert.ok(html.includes('id="site-config"'));
  assert.equal(meta.generator, 1);
  assert.ok(meta.configHash);
  assert.ok(meta.templateKey);

  // 模拟产物被清理或写入失败：meta.json 是提交标记，缺失时不能使用旧 HTML。
  const backup = fs.readFileSync(metaFile);
  fs.rmSync(metaFile);
  try {
    const response = await fetch(BASE + '/');
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes('id="site-config"'));
  } finally {
    fs.writeFileSync(metaFile, backup);
  }
});

test('静态资源从 www 目录正常提供', async function () {
  const files = ['/css/style.css', '/css/admin.css', '/js/script.js', '/js/admin.js', '/images/logo-fanghui.svg'];
  for (const file of files) {
    const response = await fetch(BASE + file);
    assert.equal(response.status, 200, file + ' 应可访问');
    assert.ok(Number(response.headers.get('content-length')) > 0);
    assert.ok(response.headers.get('etag'));
    await response.arrayBuffer();
  }
});

test('别名域名 301 跳转到主域并保留路径与查询串', async function () {
  const hosts = ['alias.example', 'gpcn.cc', 'www.gpcn.cc'];

  for (const host of hosts) {
    const page = await requestWithHost('/about?from=alias', host);
    assert.equal(page.status, 301, host + ' 的页面请求应 301');
    assert.equal(page.headers.location, 'https://example.com/about?from=alias');
  }

  // 静态资源同样要跳转主域，避免别名域上出现“页面在旧域、资源在新域”的跨域组合
  for (const host of hosts) {
    const asset = await requestWithHost('/css/style.css', host);
    assert.equal(asset.status, 301, host + ' 的静态资源请求应 301');
    assert.equal(asset.headers.location, 'https://example.com/css/style.css');
  }
});

test('别名域名的 Host 大小写、端口与末尾点会被归一化', async function () {
  const response = await requestWithHost('/admin', 'ALIAS.EXAMPLE.:4319');
  assert.equal(response.status, 301);
  assert.equal(response.headers.location, 'https://example.com/admin');
});

test('反向代理把默认端口写进 Host 时仍判定为同源', async function () {
  function post(host, headers) {
    return requestWithHost('/api/logout', host, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: '{}'
    });
  }

  // 宝塔等反代常把 $host:$server_port 传给上游：Origin 里的默认端口会被浏览器省略
  assert.equal((await post('example.com:443', { Origin: 'https://example.com' })).status, 200);
  assert.equal((await post('example.com:80', { Origin: 'http://example.com' })).status, 200);
  assert.equal((await post('example.com.:443', { Origin: 'https://example.com' })).status, 200);

  // 非标准端口必须完全一致
  assert.equal((await post('example.com:8443', { Origin: 'https://example.com:8443' })).status, 200);
  assert.equal((await post('example.com:8443', { Origin: 'https://example.com:9443' })).status, 403);

  // 跨站来源仍然拒绝
  assert.equal((await post('example.com:443', { Origin: 'https://evil.example' })).status, 403);

  // 浏览器声明 same-origin 时，即使反代把 Host 改成内网地址也放行
  assert.equal((await post('10.0.0.5:3000', {
    Origin: 'https://example.com',
    'Sec-Fetch-Site': 'same-origin'
  })).status, 200);
});

test('主域与未知域名不会被重定向', async function () {
  const primary = await requestWithHost('/', 'example.com:4319');
  assert.equal(primary.status, 200);

  const unknown = await requestWithHost('/', 'unknown.example');
  assert.equal(unknown.status, 200);
});

test('别名域名的 API 请求不会被 301', async function () {
  const health = await requestWithHost('/api/health', 'alias.example');
  assert.equal(health.status, 200);

  const logoutResponse = await requestWithHost('/api/logout', 'alias.example', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
  });
  assert.equal(logoutResponse.status, 200);
});

test('入口路由大小写变体仍走服务端注入', async function () {
  const indexResponse = await fetch(BASE + '/INDEX.HTML');
  assert.equal(indexResponse.status, 200);
  const indexHtml = await indexResponse.text();
  assert.ok(indexHtml.includes('id="site-config"'));

  const adminResponse = await fetch(BASE + '/ADMIN');
  assert.equal(adminResponse.status, 200);
  assert.equal(adminResponse.headers.get('cache-control'), 'no-store');
  assert.ok((await adminResponse.text()).includes('后台登录'));
});

test('畸形 Cookie 不会导致服务端 500', async function () {
  const adminResponse = await fetch(BASE + '/admin', { headers: { Cookie: 'site_admin=%' } });
  assert.equal(adminResponse.status, 200);

  const sessionResponse = await fetch(BASE + '/api/admin/session', { headers: { Cookie: 'site_admin=%' } });
  assert.equal(sessionResponse.status, 200);
  assert.equal((await sessionResponse.json()).loggedIn, false);
});

test('退出登录会撤销旧 token，匿名退出不会影响现有会话', async function () {
  const cookie = await login();

  const anonymousLogout = await logout(null);
  assert.equal(anonymousLogout.status, 200);

  const stillLoggedIn = await fetch(BASE + '/api/admin/session', { headers: { Cookie: cookie } });
  assert.equal((await stillLoggedIn.json()).loggedIn, true);

  const authenticatedLogout = await logout(cookie);
  assert.equal(authenticatedLogout.status, 200);
  assert.match(authenticatedLogout.headers.get('set-cookie') || '', /Max-Age=0/);

  const persistedAuth = JSON.parse(fs.readFileSync(path.join(runRoot, 'data', 'auth.json'), 'utf8'));
  assert.equal(persistedAuth.sessionVersion, 1, '退出登录后应持久化会话版本');

  const revokedSession = await fetch(BASE + '/api/admin/session', { headers: { Cookie: cookie } });
  assert.equal((await revokedSession.json()).loggedIn, false);

  const revokedConfig = await fetch(BASE + '/api/admin/config', { headers: { Cookie: cookie } });
  assert.equal(revokedConfig.status, 401);

  const freshCookie = await login();
  const freshSession = await fetch(BASE + '/api/admin/session', { headers: { Cookie: freshCookie } });
  assert.equal((await freshSession.json()).loggedIn, true);
  await logout(freshCookie);
});

const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
  '0000000a49444154789c6360000002000154a24f6d0000000049454e44ae426082',
  'hex'
);

async function uploadImage(body, name, headers) {
  return fetch(BASE + '/api/admin/upload?name=' + encodeURIComponent(name), {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'image/png' }, headers || {}),
    body: body
  });
}

test('图片上传需要登录，并按文件头校验类型', async function () {
  const anonymous = await uploadImage(PNG_BYTES, 'anonymous.png');
  assert.equal(anonymous.status, 401);
  await anonymous.arrayBuffer();

  const cookie = await login();

  const uploaded = await uploadImage(PNG_BYTES, '../头像.png', { Cookie: cookie });
  assert.equal(uploaded.status, 201);
  const data = await uploaded.json();
  assert.equal(data.ok, true);
  assert.match(data.url, /^\/uploads\/[a-z0-9._-]+\.png$/);
  assert.equal(data.type, 'image/png');
  assert.equal(data.size, PNG_BYTES.length);

  const file = await fetch(BASE + data.url);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), PNG_BYTES);

  const stored = path.join(runRoot, 'www', data.url.replace(/^\//, ''));
  assert.ok(fs.existsSync(stored), '上传的图片应保存到 www/uploads');

  const fake = await uploadImage('<!DOCTYPE html><script>alert(1)</script>', 'evil.png', { Cookie: cookie });
  assert.equal(fake.status, 400);
  await fake.arrayBuffer();

  const empty = await uploadImage('', 'empty.png', { Cookie: cookie });
  assert.equal(empty.status, 400);
  await empty.arrayBuffer();

  await logout(cookie);
});

test('上传的 SVG 直接访问时附带禁止脚本的 CSP', async function () {
  const cookie = await login();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  const uploaded = await uploadImage(svg, 'logo.svg', { Cookie: cookie, 'Content-Type': 'image/svg+xml' });
  assert.equal(uploaded.status, 201);
  const data = await uploaded.json();
  assert.match(data.url, /^\/uploads\/[a-z0-9._-]+\.svg$/);

  const file = await fetch(BASE + data.url);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/svg+xml');
  assert.match(file.headers.get('content-security-policy') || '', /default-src 'none'/);
  await file.arrayBuffer();

  await logout(cookie);
});

test('页脚自定义 JS 可保存并由 /footer.js 提供', async function () {
  const cookie = await login();
  const config = JSON.parse(fs.readFileSync(path.join(runRoot, 'data', 'site.json'), 'utf8'));
  const code = 'document.documentElement.dataset.footerScript = "ok";';
  config.site.footerScript = code;

  const save = await fetch(BASE + '/api/admin/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(config)
  });
  assert.equal(save.status, 200);

  const script = await fetch(BASE + '/footer.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') || '', /javascript/);
  assert.equal(script.headers.get('cache-control'), 'no-store');
  assert.equal(await script.text(), code);

  const indexResponse = await fetch(BASE + '/');
  const html = await indexResponse.text();
  assert.ok(html.includes('<script src="/footer.js" defer></script>'), '配置后首页应加载 /footer.js');
  assert.ok(!html.includes('footerScript'), '自定义 JS 不应重复内嵌到页面配置中');

  await logout(cookie);
});

test('别名域名配置会校验并归一化为小写', async function () {
  const cookie = await login();
  const config = JSON.parse(fs.readFileSync(path.join(runRoot, 'data', 'site.json'), 'utf8'));

  const invalid = Object.assign({}, config, {
    site: Object.assign({}, config.site, { aliasHosts: ['https://bad.example'] })
  });
  const badResponse = await fetch(BASE + '/api/admin/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(invalid)
  });
  assert.equal(badResponse.status, 400);
  assert.match((await badResponse.json()).error, /aliasHosts/);

  config.site.aliasHosts = ['WWW.Alias.Example'];
  const save = await fetch(BASE + '/api/admin/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(config)
  });
  assert.equal(save.status, 200);

  const saved = await fetch(BASE + '/api/admin/config', { headers: { Cookie: cookie } });
  assert.deepEqual((await saved.json()).site.aliasHosts, ['www.alias.example']);

  config.site.aliasHosts = ['alias.example', 'gpcn.cc', 'www.gpcn.cc'];
  await fetch(BASE + '/api/admin/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(config)
  });
  await logout(cookie);
});

test('关于本站配置会校验并保存', async function () {
  const cookie = await login();
  const config = JSON.parse(fs.readFileSync(path.join(runRoot, 'data', 'site.json'), 'utf8'));

  const invalid = Object.assign({}, config, {
    about: { enabled: 'yes' }
  });
  const badResponse = await fetch(BASE + '/api/admin/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(invalid)
  });
  assert.equal(badResponse.status, 400);
  assert.match((await badResponse.json()).error, /about\.enabled/);

  config.about = {
    enabled: true,
    title: '关于本站',
    intro: '站点简介',
    paragraphs: ['第一段', '第二段'],
    facts: [{ label: '建站时间', value: '2024' }],
    timeline: [{ date: '2024', title: '开始', desc: '第一版上线' }]
  };
  const save = await fetch(BASE + '/api/admin/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(config)
  });
  assert.equal(save.status, 200);

  const saved = await fetch(BASE + '/api/admin/config', { headers: { Cookie: cookie } });
  const about = (await saved.json()).about;
  assert.equal(about.enabled, true);
  assert.deepEqual(about.paragraphs, ['第一段', '第二段']);
  assert.deepEqual(about.facts, [{ label: '建站时间', value: '2024' }]);

  await logout(cookie);
});

test('TOTP 未启用时可轮换密钥，启用后隐藏密钥并保持当前会话', async function () {
  let cookie = await login();

  const initialResponse = await fetch(BASE + '/api/admin/account', { headers: { Cookie: cookie } });
  assert.equal(initialResponse.status, 200);
  const initial = await initialResponse.json();
  assert.equal(initial.totpEnabled, false);
  assert.equal(initial.totpSecret, TEST_TOTP_SECRET);
  assert.ok(initial.otpauthUri);

  const refreshResponse = await fetch(BASE + '/api/admin/account/totp/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: '{}'
  });
  assert.equal(refreshResponse.status, 200);
  const refreshed = await refreshResponse.json();
  assert.equal(refreshed.totpEnabled, false);
  assert.notEqual(refreshed.totpSecret, initial.totpSecret, '刷新后台时应轮换未启用的密钥');

  const afterRefresh = await fetch(BASE + '/api/admin/account', { headers: { Cookie: cookie } });
  assert.equal(afterRefresh.status, 200, '轮换待配置密钥不应使当前会话失效');
  const afterRefreshAccount = await afterRefresh.json();
  assert.equal(afterRefreshAccount.totpSecret, refreshed.totpSecret, '普通读取不应再次轮换密钥');

  const resetResponse = await fetch(BASE + '/api/admin/account/totp/reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ password: TEST_PASSWORD })
  });
  assert.equal(resetResponse.status, 200);
  const resetAccount = await resetResponse.json();
  assert.equal(resetAccount.totpEnabled, false);
  assert.notEqual(resetAccount.totpSecret, refreshed.totpSecret, '重新生成密钥也应轮换');

  const resetCookie = (resetResponse.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(resetCookie.startsWith('site_admin='), '轮换密钥后应续签当前会话');

  const renewed = await fetch(BASE + '/api/admin/account', { headers: { Cookie: resetCookie } });
  assert.equal(renewed.status, 200);
  assert.equal((await renewed.json()).totpSecret, resetAccount.totpSecret);

  const revoked = await fetch(BASE + '/api/admin/account', { headers: { Cookie: cookie } });
  assert.equal(revoked.status, 401, '轮换前签发的旧会话应失效');
  await revoked.arrayBuffer();
  cookie = resetCookie;

  const enableResponse = await fetch(BASE + '/api/admin/account/totp/enable', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      password: TEST_PASSWORD,
      code: currentTotp(resetAccount.totpSecret)
    })
  });
  assert.equal(enableResponse.status, 200);
  const enabled = await enableResponse.json();
  assert.equal(enabled.totpEnabled, true);
  assert.equal(enabled.totpSecretHidden, true);
  assert.equal(enabled.totpSecret, undefined, '启用后接口不应返回 TOTP 密钥');
  assert.equal(enabled.otpauthUri, undefined, '启用后接口不应返回 otpauth 链接');

  const enabledCookie = (enableResponse.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(enabledCookie.startsWith('site_admin='), '启用 TOTP 后应续签当前会话');

  const refreshEnabled = await fetch(BASE + '/api/admin/account/totp/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: enabledCookie },
    body: '{}'
  });
  assert.equal(refreshEnabled.status, 400, '启用后不应继续刷新待配置密钥');
  await refreshEnabled.arrayBuffer();

  const saveResponse = await fetch(BASE + '/api/admin/account', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: enabledCookie },
    body: JSON.stringify({
      username: TEST_USERNAME,
      currentPassword: TEST_PASSWORD,
      newPassword: '',
      totp: currentTotp(resetAccount.totpSecret)
    })
  });
  assert.equal(saveResponse.status, 200);
  const saved = await saveResponse.json();
  assert.equal(saved.totpSecret, undefined);
  assert.equal(saved.otpauthUri, undefined);
  const savedCookie = (saveResponse.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(savedCookie.startsWith('site_admin='));

  const hiddenResponse = await fetch(BASE + '/api/admin/account', { headers: { Cookie: savedCookie } });
  assert.equal(hiddenResponse.status, 200);
  const hidden = await hiddenResponse.json();
  assert.equal(hidden.totpSecret, undefined);
  assert.equal(hidden.otpauthUri, undefined);

  const noCodeResponse = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: TEST_USERNAME, password: TEST_PASSWORD })
  });
  assert.equal(noCodeResponse.status, 401);
  const noCode = await noCodeResponse.json();
  assert.equal(noCode.totpRequired, true, '需要 TOTP 时应提示前端显示验证码输入框');

  const step = Math.floor(Date.now() / 30000);
  const wrongCodeResponse = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: TEST_USERNAME, password: TEST_PASSWORD, totp: totpCode(resetAccount.totpSecret, step + 10) })
  });
  assert.equal(wrongCodeResponse.status, 401);
  assert.equal((await wrongCodeResponse.json()).totpRequired, true);

  const loginResponse = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: TEST_USERNAME, password: TEST_PASSWORD, totp: currentTotp(resetAccount.totpSecret) })
  });
  assert.equal(loginResponse.status, 200);
  const loginCookie = (loginResponse.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(loginCookie.startsWith('site_admin='));

  await logout(loginCookie);
});
