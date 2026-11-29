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

/* 拆出主机名与端口，兼容 IPv6 字面量与末尾的点（example.com.）。 */
function parseHostPort(raw) {
  const value = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!value) return { host: '', port: '' };

  if (value.charAt(0) === '[') {
    const end = value.indexOf(']');
    if (end === -1) return { host: '', port: '' };
    const rest = value.slice(end + 1);
    return {
      host: value.slice(0, end + 1),
      port: rest.charAt(0) === ':' ? rest.slice(1) : ''
    };
  }

  const colon = value.lastIndexOf(':');
  // 多个冒号说明是未加方括号的 IPv6，整体当作主机名
  if (colon === -1 || value.indexOf(':') !== colon) {
    return { host: value.replace(/\.+$/, ''), port: '' };
  }

  return {
    host: value.slice(0, colon).replace(/\.+$/, ''),
    port: value.slice(colon + 1)
  };
}

function isSameOrigin(req) {
  // 现代浏览器会带上 Sec-Fetch-Site，可绕过反代对 Host 的改写
  const fetchSite = String(req.headers['sec-fetch-site'] || '').split(',')[0].trim().toLowerCase();
  if (fetchSite === 'same-origin') return true;

  const origin = req.headers.origin;
  if (!origin) return true;

  let parsed;
  try {
    parsed = new URL(origin);
  } catch (err) {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const actual = parseHostPort(parsed.host);
  const expected = parseHostPort(requestHost(req));
  if (!actual.host || actual.host !== expected.host) return false;

  // 浏览器按 URL 规范省略默认端口，而反向代理常把 :80 / :443 写进 Host
  const actualPort = actual.port || (parsed.protocol === 'https:' ? '443' : '80');
  if (expected.port) return expected.port === actualPort;
  return actualPort === '80' || actualPort === '443';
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
