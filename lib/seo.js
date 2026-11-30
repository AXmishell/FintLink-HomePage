'use strict';

const { isPlainObject } = require('./config');

const HTML_ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
    return HTML_ESCAPE[char];
  });
}

function resolveUrl(value, base) {
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (/^https?:\/\//i.test(base || '')) {
    try {
      return new URL(value, base).href;
    } catch (err) {
      return value;
    }
  }
  return value;
}

function injectSeo(html, config) {
  const site = (config && config.site) || {};
  const title = site.title || '';
  const description = site.description || '';
  const siteUrl = /^https?:\/\//i.test(site.url || '') ? site.url : '';
  const canonical = siteUrl ? resolveUrl(siteUrl) : '';
  const ogTitle = site.ogTitle || title;
  const ogDescription = site.ogDescription || description;
  const ogImage = resolveUrl(site.ogImage || '', siteUrl);
  const twitterCard = site.twitterCard || (ogImage ? 'summary_large_image' : 'summary');
  const siteName = site.name || site.logoAlt || title;

  if (title) {
    html = html.replace(/<title>[\s\S]*?<\/title>/i, '<title>' + escHtml(title) + '</title>');
  }
  if (description) {
    html = html.replace(
      /<meta\s+name=["']description["'][^>]*>/i,
      '<meta name="description" content="' + escHtml(description) + '">'
    );
  }

  const tags = [];
  const metaName = function (key, value) {
    if (value) tags.push('<meta name="' + key + '" content="' + escHtml(value) + '">');
  };
  const metaProperty = function (key, value) {
    if (value) tags.push('<meta property="' + key + '" content="' + escHtml(value) + '">');
  };

  metaName('keywords', site.keywords || '');
  metaName('author', site.author || '');
  metaName('robots', site.robots || 'index,follow');
  if (canonical) tags.push('<link rel="canonical" href="' + escHtml(canonical) + '">');
  if (site.favicon) tags.push('<link rel="icon" href="' + escHtml(site.favicon) + '">');

  metaProperty('og:type', 'website');
  metaProperty('og:locale', 'zh_CN');
  metaProperty('og:title', ogTitle);
  metaProperty('og:description', ogDescription);
  metaProperty('og:url', canonical);
  metaProperty('og:image', ogImage);
  metaProperty('og:site_name', siteName);

  metaName('twitter:card', twitterCard);
  metaName('twitter:title', ogTitle);
  metaName('twitter:description', ogDescription);
  metaName('twitter:image', ogImage);

  return html.replace('</head>', '\n  <!-- SEO -->\n  ' + tags.join('\n  ') + '\n</head>');
}

function injectSiteConfig(html, config) {
  const publicConfig = isPlainObject(config) ? Object.assign({}, config) : config;
  if (isPlainObject(publicConfig) && isPlainObject(publicConfig.site)) {
    publicConfig.site = Object.assign({}, publicConfig.site);
    // 页脚自定义 JS 通过 /footer.js 单独加载，无需重复写入页面
    delete publicConfig.site.footerScript;
  }
  const data = JSON.stringify(publicConfig).replace(/</g, '\\u003c');
  const tag = '<script type="application/json" id="site-config">' + data + '</script>\n  ';
  // 兼容 js/script.js、/js/script.js 与 ./js/script.js，保留页面原有的写法。
  const scriptPattern = /<script\s+src=["'](?:\.?\/)?js\/script\.js["']\s*><\/script>/i;
  if (scriptPattern.test(html)) {
    return html.replace(scriptPattern, function (match) {
      return tag + match;
    });
  }
  return html.replace(/<\/head>/i, tag + '</head>');
}

function injectFooterScript(html, config) {
  const site = (config && config.site) || {};
  if (typeof site.footerScript !== 'string' || !site.footerScript.trim()) return html;
  return html.replace(/<\/body>/i, '  <script src="/footer.js" defer></script>\n</body>');
}

module.exports = { escHtml, resolveUrl, injectSeo, injectSiteConfig, injectFooterScript };
