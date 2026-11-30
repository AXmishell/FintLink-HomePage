'use strict';

/*
 * 预生成静态首页。
 *
 * 首页模板本身是静态的，内容由浏览器端读取 #site-config 后渲染。
 * 后台保存配置后直接把「模板 + SEO + 配置」合成一份 index.html，
 * 请求 / 时优先发送生成结果；生成文件缺失或过期时回退到按请求注入。
 */

const crypto = require('node:crypto');
const fsp = require('node:fs').promises;
const path = require('node:path');

const {
  WWW_ROOT,
  GENERATED_DIR,
  GENERATED_INDEX_FILE,
  GENERATED_FOOTER_FILE,
  GENERATED_META_FILE
} = require('./paths');
const { readConfig } = require('./config');
const { injectSeo, injectSiteConfig, injectFooterScript } = require('./seo');
const { writeFileAtomic } = require('./files');

/* 注入逻辑变化时递增，让旧的生成文件自动失效。 */
const GENERATOR_VERSION = 1;
const TEMPLATE_FILE = path.join(WWW_ROOT, 'index.html');

/* 进程内只保留最近一次读取的生成结果，meta.json 变化后自动重新加载。 */
let cache = null;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function stableStringify(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map(stableStringify).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys.map(function (key) {
    return JSON.stringify(key) + ':' + stableStringify(value[key]);
  }).join(',') + '}';
}

function hashConfig(config) {
  return sha256(stableStringify(config));
}

function statKey(stat) {
  return stat.size + '-' + stat.mtimeMs;
}

async function render(config) {
  const template = await fsp.readFile(TEMPLATE_FILE, 'utf8');
  const footerScript = config && config.site && typeof config.site.footerScript === 'string'
    ? config.site.footerScript
    : '';

  let html = injectSeo(template, config);
  html = injectSiteConfig(html, config);
  html = injectFooterScript(html, config);

  return {
    html: html,
    footerScript: footerScript,
    templateHash: sha256(template),
    configHash: hashConfig(config)
  };
}

async function generate(config) {
  const source = config || await readConfig();
  const rendered = await render(source);
  const templateStat = await fsp.stat(TEMPLATE_FILE);

  const meta = {
    generator: GENERATOR_VERSION,
    id: crypto.randomBytes(8).toString('hex'),
    generatedAt: new Date().toISOString(),
    templateHash: rendered.templateHash,
    templateKey: statKey(templateStat),
    templateRoot: path.resolve(WWW_ROOT),
    configHash: rendered.configHash
  };

  await fsp.mkdir(GENERATED_DIR, { recursive: true });
  await writeFileAtomic(GENERATED_FOOTER_FILE, rendered.footerScript, 'utf8');
  await writeFileAtomic(GENERATED_INDEX_FILE, rendered.html, 'utf8');
  // meta.json 最后写入，作为一次生成提交完成的标记。
  await writeFileAtomic(GENERATED_META_FILE, JSON.stringify(meta, null, 2) + '\n', 'utf8');

  cache = null;
  return meta;
}

async function loadFresh(config) {
  if (!config || typeof config !== 'object') return null;

  // meta.json 很小，每次读取可以避免同一毫秒内多次生成时的缓存误判。
  let meta;
  try {
    meta = JSON.parse(await fsp.readFile(GENERATED_META_FILE, 'utf8'));
  } catch (err) {
    cache = null;
    return null;
  }

  if (!meta || meta.generator !== GENERATOR_VERSION) return null;
  // 蓝绿发布时 www 目录会切换；即使文件大小和 mtime 相同也不能复用旧产物。
  if (meta.templateRoot !== path.resolve(WWW_ROOT)) return null;
  if (meta.configHash !== hashConfig(config)) return null;

  let templateStat;
  try {
    templateStat = await fsp.stat(TEMPLATE_FILE);
  } catch (err) {
    return null;
  }
  if (meta.templateKey !== statKey(templateStat)) return null;

  if (cache && cache.id === meta.id) {
    return { html: cache.html, footer: cache.footer, meta: meta };
  }

  try {
    const html = await fsp.readFile(GENERATED_INDEX_FILE, 'utf8');
    const footer = await fsp.readFile(GENERATED_FOOTER_FILE, 'utf8').catch(function () {
      return '';
    });
    cache = { id: meta.id, html: html, footer: footer };
    return { html: html, footer: footer, meta: meta };
  } catch (err) {
    cache = null;
    return null;
  }
}

module.exports = {
  GENERATOR_VERSION,
  render,
  generate,
  loadFresh,
  hashConfig
};
