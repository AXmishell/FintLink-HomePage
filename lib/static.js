'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

const { WWW_ROOT, REAL_WWW_ROOT, UPLOADS_DIR, REAL_UPLOADS_DIR } = require('./paths');
const { text, securityHeadersFor } = require('./http');

/* 后台上传的 SVG 可能被直接打开：用独立 CSP 禁止其中的脚本执行。 */
const UPLOADED_SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https:";

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8'
};

const NO_CACHE_EXT = new Set(['.html', '.css', '.js', '.json']);
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';

function isBlockedRelative(value) {
  let relative = String(value || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!relative) return false;
  if (CASE_INSENSITIVE_FS) relative = relative.toLowerCase();

  const segments = relative.split('/').filter(Boolean);
  if (!segments.length) return false;
  if (segments[0] === 'data' || segments[0] === 'node_modules') return true;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === '.' || segment === '..') return true;
    if (segment.startsWith('.') && !(index === 0 && segment === '.well-known')) return true;
  }

  const cleaned = segments.join('/');
  return cleaned === 'server.js' || cleaned === 'package.json' || cleaned === 'package-lock.json';
}

function isInside(base, target) {
  const relative = path.relative(base, target);
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

async function serveStatic(req, res, pathname) {
  let relative = pathname;
  if (relative === '/' || relative === '') relative = '/index.html';
  if (relative.endsWith('/')) relative += 'index.html';

  let decoded;
  try {
    decoded = decodeURIComponent(relative);
  } catch (err) {
    return text(res, 400, 'Bad Request');
  }

  if (isBlockedRelative(decoded)) return text(res, 404, 'Not Found');

  // 上传目录可以位于 www 之外（蓝绿部署时作为共享目录），单独解析 /uploads/*。
  if (decoded === '/uploads' || decoded.startsWith('/uploads/')) {
    return serveUpload(req, res, decoded);
  }

  let filePath = path.normalize(path.join(WWW_ROOT, decoded));
  if (!isInside(WWW_ROOT, filePath)) return text(res, 404, 'Not Found');

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (err) {
    return text(res, 404, 'Not Found');
  }

  if (stat.isDirectory()) {
    filePath = path.join(filePath, 'index.html');
    try {
      stat = await fsp.stat(filePath);
    } catch (err) {
      return text(res, 404, 'Not Found');
    }
  }

  if (!stat.isFile()) return text(res, 404, 'Not Found');

  let realPath;
  try {
    realPath = await fsp.realpath(filePath);
  } catch (err) {
    return text(res, 404, 'Not Found');
  }

  if (!isInside(REAL_WWW_ROOT, realPath)) return text(res, 403, 'Forbidden');
  if (isBlockedRelative(path.relative(REAL_WWW_ROOT, realPath))) return text(res, 404, 'Not Found');

  return sendFile(req, res, realPath, stat);
}

async function serveUpload(req, res, decoded) {
  const relative = decoded === '/uploads' ? '' : decoded.slice('/uploads/'.length);
  if (!relative || relative.endsWith('/')) return text(res, 404, 'Not Found');

  const filePath = path.normalize(path.join(UPLOADS_DIR, relative));
  if (!isInside(UPLOADS_DIR, filePath)) return text(res, 404, 'Not Found');

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (err) {
    return text(res, 404, 'Not Found');
  }
  if (!stat.isFile()) return text(res, 404, 'Not Found');

  let realPath;
  try {
    realPath = await fsp.realpath(filePath);
  } catch (err) {
    return text(res, 404, 'Not Found');
  }
  if (!isInside(REAL_UPLOADS_DIR, realPath)) return text(res, 403, 'Forbidden');

  return sendFile(req, res, realPath, stat);
}

function isNotModified(req, stat, etag) {
  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch) {
    const strong = etag.slice(2);
    return String(ifNoneMatch).split(',').some(function (tag) {
      const value = tag.trim();
      return value === '*' || value === etag || value === strong;
    });
  }

  const ifModifiedSince = req.headers['if-modified-since'];
  if (ifModifiedSince) {
    const since = Date.parse(ifModifiedSince);
    return Number.isFinite(since) && Math.floor(stat.mtimeMs / 1000) * 1000 <= since;
  }

  return false;
}

function sendFile(req, res, filePath, stat) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const cache = NO_CACHE_EXT.has(ext) ? 'no-cache' : 'public, max-age=86400';
  const etag = 'W/"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';

  const headers = Object.assign({
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': cache,
    'Last-Modified': stat.mtime.toUTCString(),
    'ETag': etag
  }, securityHeadersFor(req));

  if (ext === '.svg' && isInside(REAL_UPLOADS_DIR, filePath)) {
    headers['Content-Security-Policy'] = UPLOADED_SVG_CSP;
    headers['Cross-Origin-Resource-Policy'] = 'same-origin';
  }

  if (isNotModified(req, stat, etag)) {
    delete headers['Content-Length'];
    res.writeHead(304, headers);
    return res.end();
  }

  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();

  const stream = fs.createReadStream(filePath);
  stream.on('error', function (err) {
    console.error('[static]', err);
    if (!res.headersSent) return text(res, 500, 'Internal Server Error');
    res.destroy();
  });
  res.on('close', function () {
    stream.destroy();
  });
  stream.pipe(res);
}

module.exports = { serveStatic };
