'use strict';

const TRUST_PROXY = /^(1|true|yes)$/i.test(String(process.env.TRUST_PROXY || ''));
const BODY_LIMIT = 2 * 1024 * 1024;

const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "img-src 'self' data: https:",
  "media-src 'self' https:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'"
].join('; ');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': CSP,
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

const SECURITY_HEADERS_HTTPS = Object.assign({}, SECURITY_HEADERS, {
  'Strict-Transport-Security': 'max-age=15552000; includeSubDomains'
});

function isHttps(req) {
  if (req.socket && req.socket.encrypted) return true;
  if (!TRUST_PROXY) return false;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function securityHeadersFor(req) {
  return isHttps(req) ? SECURITY_HEADERS_HTTPS : SECURITY_HEADERS;
}

function clientIp(req) {
  if (TRUST_PROXY) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress || 'unknown';
}

function requestHost(req) {
  const raw = TRUST_PROXY
    ? (req.headers['x-forwarded-host'] || req.headers.host)
    : req.headers.host;
  return String(raw || '').split(',')[0].trim().toLowerCase();
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === requestHost(req);
  } catch (err) {
    return false;
  }
}

function send(res, status, body, headers) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  res.writeHead(status, Object.assign({
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, headers));
  res.end(payload);
}

function json(res, status, data) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (status === 413) headers.Connection = 'close';
  send(res, status, JSON.stringify(data), headers);
}

function text(res, status, body, extraHeaders) {
  send(res, status, body, Object.assign({
    'Content-Type': 'text/plain; charset=utf-8'
  }, extraHeaders));
}

function sendHtml(req, res, html, cacheControl) {
  const body = Buffer.from(html, 'utf8');
  res.writeHead(200, Object.assign({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': cacheControl
  }, securityHeadersFor(req)));
  if (req.method === 'HEAD') return res.end();
  res.end(body);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    let settled = false;
    const chunks = [];

    function fail(error) {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(error);
    }

    req.on('data', function (chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        req.pause();
        fail(Object.assign(new Error('请求内容过大'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function () {
      if (settled) return;
      settled = true;
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks, size).toString('utf8')));
      } catch (err) {
        reject(Object.assign(new Error('JSON 格式不正确'), { status: 400 }));
      }
    });
    req.on('error', fail);
  });
}

function readRawBody(req, limit) {
  const max = limit || BODY_LIMIT;
  return new Promise(function (resolve, reject) {
    let size = 0;
    let settled = false;
    const chunks = [];

    function fail(error) {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(error);
    }

    req.on('data', function (chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > max) {
        req.pause();
        fail(Object.assign(new Error('请求内容过大'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function () {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, size));
    });
    req.on('error', fail);
  });
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  header.split(';').forEach(function (part) {
    const index = part.indexOf('=');
    if (index === -1) return;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      cookies[name] = decodeURIComponent(value);
    } catch (err) {
      cookies[name] = value;
    }
  });
  return cookies;
}

module.exports = {
  TRUST_PROXY,
  isHttps,
  securityHeadersFor,
  clientIp,
  requestHost,
  isSameOrigin,
  send,
  json,
  text,
  sendHtml,
  readBody,
  readRawBody,
  parseCookies
};
