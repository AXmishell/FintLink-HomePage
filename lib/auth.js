'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { promisify } = require('node:util');

const { AUTH_FILE } = require('./paths');
const { readJsonFile, writeJsonFile } = require('./files');
const { parseCookies, isHttps } = require('./http');

const scryptAsync = promisify(crypto.scrypt);

const BOOTSTRAP_USERNAME = 'admin';
const BOOTSTRAP_PASSWORD = 'admin123';
const TOTP_ISSUER = 'FintLink Admin';
const SESSION_MAX_AGE = 8 * 60 * 60;
const COOKIE_NAME = 'site_admin';
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_ATTEMPTS_MAX_KEYS = 5000;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SESSION_SECRET = process.env.SESSION_SECRET
  ? crypto.createHash('sha256').update(String(process.env.SESSION_SECRET)).digest()
  : crypto.randomBytes(32);

const loginAttempts = new Map();

/* ============ 密码 ============ */

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scryptAsync(String(password), salt, 64);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

async function verifyPassword(password, saltHex, hashHex) {
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = await scryptAsync(String(password || ''), salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (err) {
    return false;
  }
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a == null ? '' : a));
  const right = Buffer.from(String(b == null ? '' : b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/* ============ TOTP ============ */

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input) {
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

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function totpCode(secret, counter) {
  const key = base32Decode(secret);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', key).update(buffer).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary =
    ((digest[offset] & 127) << 24) |
    ((digest[offset + 1] & 255) << 16) |
    ((digest[offset + 2] & 255) << 8) |
    (digest[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, '0');
}

function verifyTotp(secret, code) {
  const value = String(code || '').replace(/\D/g, '');
  if (value.length !== 6) return false;
  const step = Math.floor(Date.now() / 30000);
  for (let offset = -1; offset <= 1; offset += 1) {
    if (safeEqual(totpCode(secret, step + offset), value)) return true;
  }
  return false;
}

function otpauthUri(username, secret) {
  const label = encodeURIComponent(TOTP_ISSUER + ':' + username);
  const params = new URLSearchParams({
    secret: secret,
    issuer: TOTP_ISSUER,
    algorithm: 'SHA1',
    digits: '6',
    period: '30'
  });
  return 'otpauth://totp/' + label + '?' + params.toString();
}

function accountPayload(auth) {
  const enabled = Boolean(auth.totpEnabled);
  const payload = {
    username: auth.username,
    totpEnabled: enabled,
    totpSecretHidden: enabled,
    issuer: TOTP_ISSUER
  };

  // 启用后不再向客户端返回密钥与 otpauth 链接，避免会话泄露时直接暴露 TOTP。
  if (!enabled) {
    payload.totpSecret = auth.totpSecret;
    payload.otpauthUri = otpauthUri(auth.username, auth.totpSecret);
  }

  return payload;
}

/* ============ 账号文件 ============ */

function authError(message, cause) {
  return Object.assign(new Error(message), { status: 500, publicMessage: message, cause });
}

async function readAuth() {
  try {
    return await readJsonFile(AUTH_FILE);
  } catch (err) {
    throw authError('读取管理员账号失败', err);
  }
}

function sessionVersion(auth) {
  const value = Number(auth && auth.sessionVersion);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function bumpSessionVersion(auth) {
  auth.sessionVersion = sessionVersion(auth) + 1;
  return auth.sessionVersion;
}

async function writeAuth(auth, failureMessage, options) {
  try {
    auth.sessionVersion = sessionVersion(auth);
    // 轮换未启用的待配置密钥时保持 updatedAt/sessionVersion 不变，避免当前会话失效。
    if (!options || options.touch !== false) {
      auth.updatedAt = new Date().toISOString();
    }
    await writeJsonFile(AUTH_FILE, auth, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    throw authError(failureMessage || '保存管理员账号失败', err);
  }
}

async function ensureAuthFile() {
  if (fs.existsSync(AUTH_FILE)) return null;
  const password = await hashPassword(BOOTSTRAP_PASSWORD);
  const now = new Date().toISOString();
  const auth = {
    username: BOOTSTRAP_USERNAME,
    passwordSalt: password.salt,
    passwordHash: password.hash,
    totpSecret: generateTotpSecret(),
    totpEnabled: false,
    sessionVersion: 0,
    createdAt: now,
    updatedAt: now
  };
  await fsp.mkdir(path.dirname(AUTH_FILE), { recursive: true });
  await writeJsonFile(AUTH_FILE, auth, { encoding: 'utf8', mode: 0o600 });
  return auth;
}

/* ============ 会话 ============ */

function sign(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('base64url');
}

function authStamp(auth) {
  return crypto
    .createHash('sha256')
    .update(String((auth && (auth.updatedAt || auth.createdAt)) || ''))
    .digest('base64url')
    .slice(0, 22);
}

function createToken(auth) {
  const expires = Date.now() + SESSION_MAX_AGE * 1000;
  const version = sessionVersion(auth);
  const payload = expires + '.' + version + '.' + authStamp(auth);
  return payload + '.' + sign(payload);
}

function verifyToken(token, auth) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 4) return false;
  if (!/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) return false;
  const expires = Number(parts[0]);
  const version = Number(parts[1]);
  if (!Number.isFinite(expires) || expires < Date.now()) return false;
  if (!auth) return false;
  if (!Number.isSafeInteger(version) || version !== sessionVersion(auth)) return false;
  if (!safeEqual(parts[2], authStamp(auth))) return false;
  const expected = sign(parts[0] + '.' + parts[1] + '.' + parts[2]);
  const actual = parts[3];
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

async function readAuthedAuth(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  let auth;
  try {
    auth = await readAuth();
  } catch (err) {
    return null;
  }
  return verifyToken(token, auth) ? auth : null;
}

async function isAuthed(req) {
  return Boolean(await readAuthedAuth(req));
}

function sessionCookie(req, token) {
  const parts = [
    COOKIE_NAME + '=' + encodeURIComponent(token),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + SESSION_MAX_AGE
  ];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie() {
  return COOKIE_NAME + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
}

/* ============ 登录限流 ============ */

function tooManyAttempts(ip) {
  const now = Date.now();
  const record = loginAttempts.get(ip);
  if (!record || now > record.reset) {
    if (loginAttempts.size >= LOGIN_ATTEMPTS_MAX_KEYS) {
      loginAttempts.delete(loginAttempts.keys().next().value);
    }
    loginAttempts.set(ip, { count: 1, reset: now + LOGIN_WINDOW_MS });
    return false;
  }
  record.count += 1;
  return record.count > LOGIN_MAX_ATTEMPTS;
}

function clearAttempts(ip) {
  loginAttempts.delete(ip);
}

module.exports = {
  ensureAuthFile,
  readAuth,
  writeAuth,
  bumpSessionVersion,
  hashPassword,
  verifyPassword,
  safeEqual,
  generateTotpSecret,
  verifyTotp,
  accountPayload,
  createToken,
  readAuthedAuth,
  isAuthed,
  sessionCookie,
  clearCookie,
  tooManyAttempts,
  clearAttempts
};
