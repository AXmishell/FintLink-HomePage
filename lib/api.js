'use strict';

const { json, readBody, readRawBody, clientIp } = require('./http');
const { readConfig, writeConfig, validateConfig } = require('./config');
const { saveUpload, MAX_UPLOAD_BYTES } = require('./upload');
const auth = require('./auth');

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
    json(res, 200, { ok: true, savedAt: new Date().toISOString() });
  } catch (err) {
    console.error('[config]', err);
    json(res, 500, { error: '保存配置失败' });
  }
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

  if (current.totpEnabled && !auth.verifyTotp(current.totpSecret, body.totp)) {
    return json(res, 401, { error: '动态验证码不正确' });
  }

  auth.clearAttempts(ip);
  res.setHeader('Set-Cookie', auth.sessionCookie(req, auth.createToken(current)));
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
  json(res, 200, Object.assign({ ok: true }, auth.accountPayload(current)));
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
  '/api/admin/account/totp/reset': { auth: true, POST: apiResetTotp }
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
