'use strict';

const { DATA_FILE } = require('./paths');
const { readJsonFile, writeJsonFile } = require('./files');

const FOOTER_SCRIPT_MAX = 100000;

async function readConfig() {
  return readJsonFile(DATA_FILE);
}

async function writeConfig(config) {
  await writeJsonFile(DATA_FILE, config, 'utf8');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function checkStringFields(target, fields, label) {
  for (const field of fields) {
    const value = target[field];
    if (value == null) continue;
    if (typeof value !== 'string') return label + '.' + field + ' 必须是字符串';
    if (value.length > 4096) return label + '.' + field + ' 内容过长';
  }
  return null;
}

const HOST_PATTERN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

function checkAliasHosts(list) {
  if (list == null) return null;
  if (!Array.isArray(list)) return 'site.aliasHosts 必须是数组';
  if (list.length > 20) return 'site.aliasHosts 最多 20 个域名';

  const seen = new Set();
  for (let index = 0; index < list.length; index += 1) {
    const value = list[index];
    if (typeof value !== 'string') {
      return 'site.aliasHosts 第 ' + (index + 1) + ' 项必须是字符串';
    }
    const host = value.trim().toLowerCase();
    if (!host) return 'site.aliasHosts 第 ' + (index + 1) + ' 项不能为空';
    if (!HOST_PATTERN.test(host)) {
      return 'site.aliasHosts 第 ' + (index + 1) + ' 项不是合法域名（不要带协议、端口或路径）';
    }
    if (seen.has(host)) return 'site.aliasHosts 存在重复域名：' + host;
    seen.add(host);
  }
  return null;
}

function checkItemList(list, label, fields) {
  if (!Array.isArray(list)) return label + ' 必须是数组';
  if (list.length > 200) return label + ' 项目过多';
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    if (!isPlainObject(item)) return label + ' 第 ' + (index + 1) + ' 项必须是对象';
    const error = checkStringFields(item, fields, label + '[' + (index + 1) + ']');
    if (error) return error;
  }
  return null;
}

function checkStringList(list, label) {
  if (!Array.isArray(list)) return label + ' 必须是数组';
  if (list.length > 100) return label + ' 项目过多';
  for (let index = 0; index < list.length; index += 1) {
    const value = list[index];
    if (typeof value !== 'string') return label + ' 第 ' + (index + 1) + ' 项必须是字符串';
    if (value.length > 4096) return label + ' 第 ' + (index + 1) + ' 项内容过长';
  }
  return null;
}

function checkOptionalItemList(list, label, fields) {
  return list == null ? null : checkItemList(list, label, fields);
}

function validateConfig(config) {
  if (!isPlainObject(config)) return '配置必须是一个对象';
  if (!isPlainObject(config.site)) return '缺少 site 配置';
  if (!isPlainObject(config.profile)) return '缺少 profile 配置';
  if (!isPlainObject(config.nav)) return '缺少 nav 配置';
  if (!isPlainObject(config.friends)) return '缺少 friends 配置';

  let error = checkStringFields(config.site, [
    'name', 'title', 'description', 'keywords', 'author', 'url', 'robots', 'favicon',
    'ogTitle', 'ogDescription', 'ogImage', 'twitterCard', 'logo', 'logoAlt',
    'backgroundVideo', 'footerText', 'footerCredit', 'footerCreditText', 'footerCreditUrl',
    'footerIcp', 'footerIcpUrl', 'footerPolice', 'footerPoliceUrl'
  ], 'site');
  if (error) return error;

  error = checkAliasHosts(config.site.aliasHosts);
  if (error) return error;

  const footerScript = config.site.footerScript;
  if (footerScript != null) {
    if (typeof footerScript !== 'string') return 'site.footerScript 必须是字符串';
    if (footerScript.length > FOOTER_SCRIPT_MAX) {
      return 'site.footerScript 内容过长（最多 ' + FOOTER_SCRIPT_MAX + ' 个字符）';
    }
  }

  error = checkStringFields(config.profile, [
    'eyebrow', 'name', 'handle', 'avatar', 'avatarImage', 'description', 'url', 'urlText'
  ], 'profile');
  if (error) return error;

  error = checkItemList(config.profile.socials, 'profile.socials', ['icon', 'label', 'url']);
  if (error) return error;

  const about = config.about;
  if (about != null) {
    if (!isPlainObject(about)) return 'about 必须是对象';
    if (about.enabled != null && typeof about.enabled !== 'boolean') {
      return 'about.enabled 必须是布尔值';
    }
    error = checkStringFields(about, ['title', 'intro'], 'about');
    if (error) return error;
    if (about.paragraphs != null) {
      error = checkStringList(about.paragraphs, 'about.paragraphs');
      if (error) return error;
    }
    error = checkOptionalItemList(about.facts, 'about.facts', ['label', 'value']);
    if (error) return error;
    error = checkOptionalItemList(about.timeline, 'about.timeline', ['date', 'title', 'desc']);
    if (error) return error;
  }

  error = checkItemList(config.nav.sites, 'nav.sites', ['name', 'desc', 'icon', 'url']);
  if (error) return error;
  error = checkItemList(config.nav.tools, 'nav.tools', ['name', 'desc', 'icon', 'url']);
  if (error) return error;
  error = checkStringFields(config.friends, ['note', 'email'], 'friends');
  if (error) return error;
  return checkItemList(config.friends.items, 'friends.items', ['name', 'desc', 'icon', 'url']);
}

module.exports = { readConfig, writeConfig, validateConfig, isPlainObject };
