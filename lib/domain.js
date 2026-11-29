'use strict';

const { requestHost } = require('./http');

function normalizeHost(value) {
  let host = String(value == null ? '' : value).trim().toLowerCase();
  if (!host) return '';

  // IPv6 字面量（[::1]:3000）只保留方括号内的地址
  if (host.charAt(0) === '[') {
    const end = host.indexOf(']');
    return end === -1 ? '' : host.slice(0, end + 1);
  }

  const colon = host.indexOf(':');
  if (colon !== -1) host = host.slice(0, colon);
  return host.replace(/\.+$/, '');
}

function siteOrigin(config) {
  const raw = String((config && config.site && config.site.url) || '').trim();
  if (!/^https?:\/\//i.test(raw)) return null;
  try {
    const url = new URL(raw);
    return url.hostname ? url : null;
  } catch (err) {
    return null;
  }
}

function aliasHosts(config) {
  const list = config && config.site && config.site.aliasHosts;
  return Array.isArray(list) ? list : [];
}

/**
 * 判断当前请求是否来自别名域名，并返回应跳转到的主域地址。
 * 只处理 GET/HEAD 的页面/静态资源请求，不处理 /api/*，避免把 POST 变成 GET。
 */
function aliasRedirectUrl(req, config) {
  if (!req || (req.method !== 'GET' && req.method !== 'HEAD')) return '';

  const origin = siteOrigin(config);
  if (!origin) return '';

  const primary = normalizeHost(origin.host);
  const host = normalizeHost(requestHost(req));
  if (!host || !primary || host === primary) return '';

  const matched = aliasHosts(config).some(function (value) {
    return normalizeHost(value) === host;
  });
  if (!matched) return '';

  let incoming;
  try {
    incoming = new URL(req.url || '/', 'http://localhost');
  } catch (err) {
    return '';
  }

  if (incoming.pathname === '/api' || incoming.pathname.startsWith('/api/')) return '';

  origin.pathname = incoming.pathname;
  origin.search = incoming.search;
  origin.hash = '';
  return origin.href;
}

module.exports = { normalizeHost, aliasRedirectUrl };
