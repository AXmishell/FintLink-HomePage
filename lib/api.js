'use strict';

const { json, readBody, readRawBody, clientIp } = require('./http');
const { readConfig, writeConfig, validateConfig } = require('./config');
const { saveUpload, MAX_UPLOAD_BYTES } = require('./upload');
const auth = require('./auth');
const generate = require('./generate');
const update = require('./update');

async function apiHealth(req, res) {
  json(res, 200, { ok: true, time: new Date().toISOString() });
}

async function apiReadConfig(req, res) {
  try {
    json(res, 200, await readConfig());
  } catch (err) {
    console.error('[config]', err);
    json(res, 500, { error: '读取站点配置失败' });
  }
}

async function apiWriteConfig(req, res) {
  const body = await readBody(req);
  const error = validateConfig(body);
  if (error) return json(res, 400, { error });

  if (body.site && Array.isArray(body.site.aliasHosts)) {
    body.site.aliasHosts = body.site.aliasHosts.map(function (host) {
      return host.trim().toLowerCase();
    });
  }

  try {
    await writeConfig(body);
  } catch (err) {
    console.error('[config]', err);
    return json(res, 500, { error: '保存配置失败' });
  }

  // 配置已落盘即视为保存成功；生成失败时前台仍会回退到按请求注入。
  let generated = false;
  try {
    await generate.generate();
    generated = true;
  } catch (err) {
    console.error('[generate] 保存后生成静态首页失败:', err);
  }

  json(res, 200, { ok: true, savedAt: new Date().toISOString(), generated: generated });
}

/* 图片以原始二进制提交：POST /api/admin/upload?name=avatar.png，请求体就是文件内容。 */
async function apiUpload(req, res) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
    return json(res, 413, { error: '图片不能超过 5 MB' });
  }

  let originalName = 'image';
  try {
    originalName = new URL(req.url, 'http://localhost').searchParams.get('name') || 'image';
  } catch (err) {
    // 保持默认文件名即可
  }

  const body = await readRawBody(req, MAX_UPLOAD_BYTES);
  const result = await saveUpload(body, originalName);
  json(res, 201, Object.assign({ ok: true }, result));
}

function renewSession(req, res, current) {
  res.setHeader('Set-Cookie', auth.sessionCookie(req, auth.createToken(current)));
}

async function apiLogin(req, res) {
  const ip = clientIp(req);
  if (auth.tooManyAttempts(ip)) {
    return json(res, 429, { error: '尝试次数过多，请 10 分钟后再试' });
  }

  const body = await readBody(req);
  const current = await auth.readAuth();

  const usernameOk = auth.safeEqual(body.username, current.username);
  const passwordOk = await auth.verifyPassword(body.password, current.passwordSalt, current.passwordHash);
  if (!usernameOk || !passwordOk) {
    return json(res, 401, { error: '用户名或密码不正确' });
  }

  if (current.totpEnabled) {
    const code = String(body.totp || '').trim();
    if (!code) {
      return json(res, 401, { error: '请输入动态验证码', totpRequired: true });
    }
    if (!auth.verifyTotp(current.totpSecret, code)) {
      return json(res, 401, { error: '动态验证码不正确', totpRequired: true });
    }
  }

  auth.clearAttempts(ip);
  renewSession(req, res, current);
  return json(res, 200, { ok: true, totpEnabled: Boolean(current.totpEnabled) });
}

async function apiLogout(req, res) {
  const current = await auth.readAuthedAuth(req);
  if (current) {
    auth.bumpSessionVersion(current);
    await auth.writeAuth(current, '退出登录失败，请重试');
  }
  res.setHeader('Set-Cookie', auth.clearCookie());
  return json(res, 200, { ok: true });
}

async function apiSession(req, res) {
  json(res, 200, { loggedIn: await auth.isAuthed(req) });
}

async function apiGetAccount(req, res) {
  json(res, 200, auth.accountPayload(await auth.readAuth()));
}

async function apiPutAccount(req, res) {
  const body = await readBody(req);
  const current = await auth.readAuth();

  if (!(await auth.verifyPassword(body.currentPassword, current.passwordSalt, current.passwordHash))) {
    return json(res, 400, { error: '当前密码不正确' });
  }
  if (current.totpEnabled && !auth.verifyTotp(current.totpSecret, body.totp)) {
    return json(res, 400, { error: '动态验证码不正确' });
  }

  const username = String(body.username || '').trim();
  if (!/^\S{2,32}$/.test(username)) {
    return json(res, 400, { error: '账号需为 2-32 个字符，且不能包含空格' });
  }

  const newPassword = String(body.newPassword || '');
  if (newPassword && newPassword.length < 8) {
    return json(res, 400, { error: '新密码至少需要 8 位' });
  }

  current.username = username;
  if (newPassword) {
    const hashed = await auth.hashPassword(newPassword);
    current.passwordSalt = hashed.salt;
    current.passwordHash = hashed.hash;
  }
  auth.bumpSessionVersion(current);

  await auth.writeAuth(current, '保存管理员账号失败');
  renewSession(req, res, current);
  json(res, 200, Object.assign({ ok: true }, auth.accountPayload(current)));
}

async function apiEnableTotp(req, res) {
  const body = await readBody(req);
  const current = await auth.readAuth();

  if (!(await auth.verifyPassword(body.password, current.passwordSalt, current.passwordHash))) {
    return json(res, 400, { error: '当前密码不正确' });
  }
  if (current.totpEnabled) {
    return json(res, 400, { error: 'TOTP 已经处于启用状态' });
  }
  if (!auth.verifyTotp(current.totpSecret, body.code)) {
    return json(res, 400, { error: '动态验证码不正确，请检查验证器时间' });
  }

  current.totpEnabled = true;
  auth.bumpSessionVersion(current);
  await auth.writeAuth(current, '启用 TOTP 失败');
  renewSession(req, res, current);
  json(res, 200, Object.assign({ ok: true }, auth.accountPayload(current)));
}

async function apiResetTotp(req, res) {
  const body = await readBody(req);
  const current = await auth.readAuth();

  if (!(await auth.verifyPassword(body.password, current.passwordSalt, current.passwordHash))) {
    return json(res, 400, { error: '当前密码不正确' });
  }
  if (current.totpEnabled && !auth.verifyTotp(current.totpSecret, body.code)) {
    return json(res, 400, { error: '动态验证码不正确' });
  }

  current.totpSecret = auth.generateTotpSecret();
  current.totpEnabled = false;
  auth.bumpSessionVersion(current);

  await auth.writeAuth(current, '重置 TOTP 失败');
  renewSession(req, res, current);
  json(res, 200, Object.assign({ ok: true }, auth.accountPayload(current)));
}

/* ============ 在线更新 ============ */

async function apiUpdateStatus(req, res) {
  json(res, 200, await update.status());
}

async function apiUpdateCheck(req, res) {
  try {
    // 60 秒内复用结果，避免重复点击触发 GitHub 限流。
    json(res, 200, await update.checkUpdate(false));
  } catch (err) {
    console.error('[update]', err.cause || err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 502;
    json(res, status, { error: err.publicMessage || err.message || '检查更新失败' });
  }
}

async function apiUpdateApply(req, res) {
  if (!update.isEnabled()) {
    return json(res, 403, { error: '在线更新已关闭（ENABLE_UPDATER=0）' });
  }

  const body = await readBody(req);
  const current = await auth.readAuth();

  if (!(await auth.verifyPassword(body.password, current.passwordSalt, current.passwordHash))) {
    return json(res, 400, { error: '当前密码不正确' });
  }
  if (current.totpEnabled && !auth.verifyTotp(current.totpSecret, body.totp)) {
    return json(res, 400, { error: '动态验证码不正确' });
  }

  const commit = String(body.commit || '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    return json(res, 400, { error: '提交号不合法，请重新检查更新' });
  }

  try {
    json(res, 202, await update.start({
      commit: commit,
      version: body.version,
      operator: current.username
    }));
  } catch (err) {
    json(res, err.status || 500, { error: err.publicMessage || err.message || '启动更新失败' });
  }
}

// 后台每次加载时轮换未启用的待配置密钥；不修改 updatedAt，当前会话保持有效。
async function apiRefreshPendingTotp(req, res) {
  const current = await auth.readAuth();

  if (current.totpEnabled) {
    return json(res, 400, { error: 'TOTP 已启用，无法刷新待配置密钥' });
  }

  current.totpSecret = auth.generateTotpSecret();
  await auth.writeAuth(current, '刷新 TOTP 密钥失败', { touch: false });
  json(res, 200, auth.accountPayload(current));
}

const API_ROUTES = {
  '/api/health': { GET: apiHealth },
  '/api/site': { GET: apiReadConfig },
  '/api/login': { POST: apiLogin },
  '/api/logout': { POST: apiLogout },
  '/api/admin/session': { GET: apiSession },
  '/api/admin/config': { auth: true, GET: apiReadConfig, PUT: apiWriteConfig },
  '/api/admin/upload': { auth: true, POST: apiUpload },
  '/api/admin/account': { auth: true, GET: apiGetAccount, PUT: apiPutAccount },
  '/api/admin/account/totp/enable': { auth: true, POST: apiEnableTotp },
  '/api/admin/account/totp/reset': { auth: true, POST: apiResetTotp },
  '/api/admin/account/totp/refresh': { auth: true, POST: apiRefreshPendingTotp },
  '/api/admin/update/status': { auth: true, GET: apiUpdateStatus },
  '/api/admin/update/check': { auth: true, POST: apiUpdateCheck },
  '/api/admin/update/apply': { auth: true, POST: apiUpdateApply }
};

async function handleApi(req, res, pathname) {
  const route = API_ROUTES[pathname];
  if (!route) return json(res, 404, { error: '接口不存在' });

  const methods = Object.keys(route).filter(function (key) {
    return typeof route[key] === 'function';
  });
  if (methods.indexOf(req.method) === -1) {
    res.setHeader('Allow', methods.join(', '));
    return json(res, 405, { error: '不支持的请求方法' });
  }

  try {
    if (route.auth && !(await auth.isAuthed(req))) {
      return json(res, 401, { error: '未登录或登录已过期' });
    }
    await route[req.method](req, res);
  } catch (err) {
    if (res.headersSent) return res.end();
    console.error('[api]', err.cause || err);
    if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
      return json(res, err.status, { error: err.message });
    }
    json(res, 500, { error: err.publicMessage || '服务器内部错误' });
  }
}

module.exports = { handleApi };
