'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const { UPLOADS_DIR } = require('./paths');
const { writeFileAtomic } = require('./files');

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const URL_PREFIX = '/uploads/';

function ascii(buffer, start, end) {
  return buffer.toString('latin1', start, end);
}

function isPng(buffer) {
  return buffer.length > 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a;
}

function isJpeg(buffer) {
  return buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

function isGif(buffer) {
  const head = ascii(buffer, 0, 6);
  return buffer.length > 6 && (head === 'GIF87a' || head === 'GIF89a');
}

function isWebp(buffer) {
  return buffer.length > 12 && ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 12) === 'WEBP';
}

function isAvif(buffer) {
  if (buffer.length <= 12 || ascii(buffer, 4, 8) !== 'ftyp') return false;
  const brand = ascii(buffer, 8, 12);
  return brand === 'avif' || brand === 'avis';
}

function isIco(buffer) {
  return buffer.length > 4 && buffer[0] === 0x00 && buffer[1] === 0x00 &&
    buffer[2] === 0x01 && buffer[3] === 0x00;
}

function isSvg(buffer) {
  const head = buffer.subarray(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!/^(<\?xml|<svg)/i.test(head)) return false;
  return /<svg[\s>]/i.test(head);
}

const SIGNATURES = [
  { ext: 'png', mime: 'image/png', test: isPng },
  { ext: 'jpg', mime: 'image/jpeg', test: isJpeg },
  { ext: 'gif', mime: 'image/gif', test: isGif },
  { ext: 'webp', mime: 'image/webp', test: isWebp },
  { ext: 'avif', mime: 'image/avif', test: isAvif },
  { ext: 'ico', mime: 'image/x-icon', test: isIco },
  { ext: 'svg', mime: 'image/svg+xml', test: isSvg }
];

function detectType(buffer) {
  for (const signature of SIGNATURES) {
    if (signature.test(buffer)) return signature;
  }
  return null;
}

function slugify(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/')).replace(/\.[^.]*$/, '');
  return base
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40) || 'image';
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

async function saveUpload(buffer, originalName) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw badRequest('上传内容为空');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw Object.assign(new Error('图片不能超过 5 MB'), { status: 413 });
  }

  const type = detectType(buffer);
  if (!type) {
    throw badRequest('只支持 PNG、JPEG、GIF、WebP、AVIF、ICO 或 SVG 图片');
  }

  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 10);
  const filename = slugify(originalName) + '-' + hash + '.' + type.ext;
  const filePath = path.join(UPLOADS_DIR, filename);

  await fsp.mkdir(UPLOADS_DIR, { recursive: true });
  // 文件名包含内容哈希，已存在即代表内容相同，无需重复写入。
  if (!fs.existsSync(filePath)) {
    await writeFileAtomic(filePath, buffer);
  }

  return {
    url: URL_PREFIX + filename,
    name: filename,
    type: type.mime,
    size: buffer.length
  };
}

module.exports = { MAX_UPLOAD_BYTES, URL_PREFIX, saveUpload, slugify, detectType };
