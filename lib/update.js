'use strict';

/*
 * 在线更新（v2）
 *
 * 两种发布方式：
 * - inplace：逐文件覆盖部署目录（默认），只写有变化的文件；
 * - release：把新版本构建到 .update/releases/<id>/，校验通过后原子切换 current 软链，
 *   实现「蓝绿」发布，旧版本保留可人工回切。
 *
 * 共同能力：
 * - 只从固定的 GitHub 仓库/分支读取，使用 git blob SHA 校验每个文件；
 * - 记录并删除远端已移除的旧文件（只限于更新器自己安装过的文件，见 manifest.json）；
 * - 覆盖前备份、失败回滚；状态写入 data/update-status.json，审计写入 data/update-log.json；
 * - 内置 launcher（cluster）默认开启，通过 IPC 滚动重启实现零停机；
 *   显式关闭内置 launcher 时，交给 pm2 / systemd 重启或提示手动重启。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const cluster = require('node:cluster');

const { ROOT, INSTALL_ROOT, DATA_DIR, DATA_FILE } = require('./paths');
const { readJsonFile, writeJsonFile } = require('./files');
const release = require('./release');

const DEFAULT_REPO = 'AXmishell/FintLink-HomePage';
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const REPO = REPO_PATTERN.test(String(process.env.UPDATE_REPO || ''))
  ? String(process.env.UPDATE_REPO)
  : DEFAULT_REPO;
const BRANCH = String(process.env.UPDATE_BRANCH || 'main').trim() || 'main';
const SOURCE = /^release$/i.test(String(process.env.UPDATE_SOURCE || '')) ? 'release' : 'branch';
const STRATEGY = /^release$/i.test(String(process.env.UPDATE_STRATEGY || '')) ? 'release' : 'inplace';
// 默认启用；设置 ENABLE_UPDATER=0 / false / no / off 可关闭。
const ENABLED = !/^(0|false|no|off)$/i.test(String(process.env.ENABLE_UPDATER || '').trim());
// 默认删除远端已移除、且由更新器管理过的文件。
const DELETE_STALE = !/^(0|false|no|off)$/i.test(String(process.env.UPDATE_DELETE_STALE || '').trim());
const GITHUB_TOKEN = String(process.env.GITHUB_TOKEN || '').trim();
const LAUNCHER = process.env.FINTLINK_LAUNCHER === '1';
const LAUNCHER_MODE = String(process.env.FINTLINK_LAUNCHER_MODE || '');
const ZERO_DOWNTIME = LAUNCHER_MODE === 'cluster' && LAUNCHER;

const USER_AGENT = 'FintLink-Updater/2.0';
const API_BASE = 'https://api.github.com';
const RAW_BASE = 'https://raw.githubusercontent.com';

const STATUS_FILE = path.join(DATA_DIR, 'update-status.json');
const LOG_FILE = path.join(DATA_DIR, 'update-log.json');
const UPDATE_DIR = path.join(INSTALL_ROOT, '.update');
const STAGING_DIR = path.join(UPDATE_DIR, 'staging');
const BACKUP_DIR = path.join(UPDATE_DIR, 'backups');
const RELEASES_DIR = release.releasesDir(INSTALL_ROOT);
const MANIFEST_FILE = path.join(UPDATE_DIR, 'manifest.json');
const LOCK_FILE = path.join(UPDATE_DIR, 'update.lock');

const CHECK_CACHE_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const DOWNLOAD_CONCURRENCY = 4;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const LOG_LIMIT = 50;
const LOCK_STALE_MS = 30 * 60 * 1000;
const KEEP_RELEASES = Math.max(1, Math.min(50, Number(process.env.UPDATE_KEEP_RELEASES) || 5));

// 入口文件不能被远端删除，否则重启后站点直接不可用。
const PROTECTED_DELETE = new Set(['server.js', 'package.json', 'package-lock.json', 'launcher.js']);

let lastCheck = null;
let running = null;
let lockToken = null;

/* ============ 工具 ============ */

function publicError(status, message, cause) {
  return Object.assign(new Error(message), { status, publicMessage: message, cause });
}

function normalizeVersion(value) {
  return String(value || '').trim().replace(/^v/i, '');
}

function compareVersions(left, right) {
  const a = normalizeVersion(left).split('.').map(function (part) { return parseInt(part, 10) || 0; });
  const b = normalizeVersion(right).split('.').map(function (part) { return parseInt(part, 10) || 0; });
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const x = a[index] || 0;
    const y = b[index] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function gitBlobSha(buffer) {
  const header = Buffer.from('blob ' + buffer.length + '\0');
  return crypto.createHash('sha1').update(header).update(buffer).digest('hex');
}

function isSafeRelative(relative) {
  if (typeof relative !== 'string' || !relative) return false;
  if (relative.includes('\0')) return false;
  const value = relative.replace(/\\/g, '/');
  if (value.startsWith('/')) return false;
  if (/^[a-zA-Z]:/.test(value)) return false;
  const segments = value.split('/');
  if (!segments.length) return false;
  return segments.every(function (segment) {
    return Boolean(segment) && segment !== '.' && segment !== '..';
  });
}

function isExcluded(relative) {
  const value = String(relative || '').replace(/\\/g, '/');
  if (!value) return true;

  const low = value.toLowerCase();
  if (low === 'data' || low.startsWith('data/')) return true;
  if (low.startsWith('www/uploads/')) return true;
  if (low === '.git' || low.startsWith('.git/')) return true;
  if (low === 'node_modules' || low.startsWith('node_modules/')) return true;
  if (low === '.update' || low.startsWith('.update/')) return true;
  // 蓝绿发布的软链与元数据
  if (low === 'current' || low.startsWith('current/')) return true;
  if (low === '.release.json') return true;

  const base = low.split('/').pop();
  // 只保护本地运行时配置；.env.example 是随版本发布的模板，需要参与在线更新。
  if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) return true;
  if (/\.(log|tmp)$/.test(base)) return true;

  return false;
}

function isProtectedDelete(relative) {
  return PROTECTED_DELETE.has(String(relative || '').replace(/\\/g, '/').toLowerCase());
}

function isInside(base, target) {
  const relative = path.relative(base, target);
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

function localVersion() {
  try {
    return normalizeVersion(require(path.join(ROOT, 'package.json')).version) || '0.0.0';
  } catch (err) {
    return '0.0.0';
  }
}

function supervisorName() {
  if (process.env.pm_id != null && String(process.env.pm_id) !== '') return 'pm2';
  if (process.env.INVOCATION_ID) return 'systemd';
  return null;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function run() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  }

  const workers = [];
  const count = Math.max(1, Math.min(limit, items.length));
  for (let index = 0; index < count; index += 1) workers.push(run());
  await Promise.all(workers);
  return results;
}

/* ============ 网络 ============ */

async function fetchWithTimeout(url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(function () {
    controller.abort();
  }, FETCH_TIMEOUT_MS);

  try {
    return await fetch(url, {
      headers: Object.assign({ 'User-Agent': USER_AGENT }, headers || {}),
      signal: controller.signal,
      redirect: 'follow'
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw publicError(504, '访问 GitHub 超时，请检查服务器网络', err);
    }
    throw publicError(502, '无法连接 GitHub，请检查服务器网络或代理设置', err);
  } finally {
    clearTimeout(timer);
  }
}

async function ghJson(pathname) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (GITHUB_TOKEN) headers.Authorization = 'Bearer ' + GITHUB_TOKEN;

  const response = await fetchWithTimeout(API_BASE + pathname, headers);

  if (response.status === 404) {
    throw publicError(404, '未找到对应的 GitHub 资源', null);
  }
  if (response.status === 403 || response.status === 429) {
    throw publicError(503, 'GitHub 接口限流，请稍后重试或配置 GITHUB_TOKEN', null);
  }
  if (!response.ok) {
    throw publicError(502, 'GitHub 接口返回 ' + response.status, null);
  }

  return response.json();
}

async function downloadRaw(commit, relative) {
  const encoded = relative.split('/').map(encodeURIComponent).join('/');
  const url = RAW_BASE + '/' + REPO + '/' + commit + '/' + encoded;
  const response = await fetchWithTimeout(url);

  if (!response.ok) {
    throw publicError(502, '下载文件失败（' + response.status + '）：' + relative, null);
  }

  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
    throw publicError(413, '文件超过大小限制：' + relative, null);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_FILE_BYTES) {
    throw publicError(413, '文件超过大小限制：' + relative, null);
  }
  return buffer;
}

/* ============ 远端解析 ============ */

async function resolveRemote() {
  let releaseTag = '';
  let notes = '';
  let publishedAt = null;
  let htmlUrl = '';

  try {
    const data = await ghJson('/repos/' + REPO + '/releases/latest');
    releaseTag = data && data.tag_name ? String(data.tag_name) : '';
    notes = data && typeof data.body === 'string' ? data.body : '';
    publishedAt = data && data.published_at ? data.published_at : null;
    htmlUrl = data && data.html_url ? String(data.html_url) : '';
  } catch (err) {
    if (err.status !== 404) throw err;
  }

  const ref = SOURCE === 'release' && releaseTag ? releaseTag : BRANCH;
  const commit = await ghJson('/repos/' + REPO + '/commits/' + encodeURIComponent(ref));
  const sha = commit && commit.sha ? String(commit.sha).toLowerCase() : '';
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw publicError(502, '无法解析远端提交信息', null);
  }

  // 版本号以远端 package.json 为准，避免依赖手动打 tag。
  let version = releaseTag ? normalizeVersion(releaseTag) : '';
  try {
    const buffer = await downloadRaw(sha, 'package.json');
    const pkg = JSON.parse(buffer.toString('utf8'));
    if (pkg && pkg.version) version = normalizeVersion(pkg.version);
  } catch (err) {
    // package.json 读取失败时保留 tag 版本或空字符串
  }

  return {
    tag: releaseTag,
    version: version,
    commit: sha,
    ref: ref,
    notes: notes.slice(0, 20000),
    publishedAt: publishedAt,
    htmlUrl: htmlUrl
  };
}

async function listTree(commit) {
  const data = await ghJson('/repos/' + REPO + '/git/trees/' + commit + '?recursive=1');
  if (!data || !Array.isArray(data.tree)) {
    throw publicError(502, '无法读取远端文件列表', null);
  }
  if (data.truncated) {
    throw publicError(502, '远端文件列表过大，无法在线更新', null);
  }

  return data.tree.filter(function (item) {
    return item && item.type === 'blob' && isSafeRelative(item.path) && !isExcluded(item.path);
  });
}

/* ============ 状态、日志与清单 ============ */

async function readStatus() {
  try {
    return await readJsonFile(STATUS_FILE);
  } catch (err) {
    return null;
  }
}

async function writeStatus(state) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await writeJsonFile(STATUS_FILE, state, 'utf8');
}

async function appendLog(entry) {
  let list = [];
  try {
    const current = await readJsonFile(LOG_FILE);
    if (Array.isArray(current)) list = current;
  } catch (err) {
    list = [];
  }
  list.unshift(entry);
  await writeJsonFile(LOG_FILE, list.slice(0, LOG_LIMIT), 'utf8');
}

async function readManifest() {
  try {
    const value = await readJsonFile(MANIFEST_FILE);
    if (value && value.files && typeof value.files === 'object') return value;
  } catch (err) {
    // 首次更新还没有清单
  }
  return { version: 1, files: {} };
}

async function writeManifest(blobs, remote) {
  const files = {};
  for (const blob of blobs) files[blob.path] = blob.sha;

  await writeJsonFile(MANIFEST_FILE, {
    version: 1,
    updatedAt: new Date().toISOString(),
    commit: remote.commit,
    appVersion: remote.version || '',
    files: files
  }, 'utf8');
}

function isRunning(last) {
  if (running) return true;
  if (!last || last.state !== 'updating') return false;
  const started = Date.parse(last.startedAt || '');
  return Number.isFinite(started) && Date.now() - started < 2 * 60 * 60 * 1000;
}

async function status() {
  const last = await readStatus();
  const manifest = await readManifest();
  const current = STRATEGY === 'release' ? await release.currentInfo(INSTALL_ROOT) : null;
  const releases = STRATEGY === 'release' ? await release.listReleases(INSTALL_ROOT) : [];

  return {
    enabled: ENABLED,
    repo: REPO,
    branch: BRANCH,
    source: SOURCE,
    strategy: STRATEGY,
    zeroDowntime: ZERO_DOWNTIME,
    launcher: LAUNCHER,
    releaseReady: STRATEGY !== 'release' || LAUNCHER,
    currentVersion: localVersion(),
    supervisor: supervisorName(),
    release: current,
    releases: releases.slice(0, 10).map(function (item) {
      return { id: item.id, at: new Date(item.mtimeMs).toISOString() };
    }),
    manifestCount: Object.keys(manifest.files).length,
    running: isRunning(last),
    last: last,
    check: lastCheck ? {
      latestVersion: lastCheck.value.latestVersion,
      latestCommit: lastCheck.value.latestCommit,
      latestShort: lastCheck.value.latestShort,
      hasUpdate: lastCheck.value.hasUpdate,
      downgrade: lastCheck.value.downgrade,
      changedCount: lastCheck.value.changedCount,
      deletedCount: lastCheck.value.deletedCount,
      checkedAt: lastCheck.value.checkedAt
    } : null
  };
}

/* ============ 差异计算 ============ */

async function localBlobSha(baseRoot, relative) {
  try {
    const buffer = await fsp.readFile(path.join(baseRoot, relative));
    return gitBlobSha(buffer);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') return null;
    throw err;
  }
}

async function buildLocalMap(blobs, baseRoot) {
  const map = {};
  await mapLimit(blobs, 8, async function (blob) {
    map[blob.path] = await localBlobSha(baseRoot, blob.path);
  });
  return map;
}

/*
 * 纯函数，便于测试：
 *   remote   远端 blob 列表 [{ path, sha, size }]
 *   local    本地 path -> sha（缺失为 null）
 *   managed  上次成功更新写入的 path -> sha 清单
 * 返回需要写入的 changed（新增/修改）与需要删除的 deleted 路径。
 */
function planChanges(remoteBlobs, localShas, managedFiles) {
  const remotePaths = new Set();
  const changed = [];

  for (const blob of remoteBlobs) {
    remotePaths.add(blob.path);
    const local = localShas[blob.path] || null;
    if (local !== blob.sha) {
      changed.push({
        path: blob.path,
        sha: blob.sha,
        size: Number(blob.size) || 0,
        status: local ? 'modified' : 'added'
      });
    }
  }

  changed.sort(function (left, right) {
    return left.path.localeCompare(right.path);
  });

  const deleted = Object.keys(managedFiles || {})
    .filter(function (relative) {
      return !remotePaths.has(relative) &&
        isSafeRelative(relative) &&
        !isExcluded(relative) &&
        !isProtectedDelete(relative);
    })
    .sort();

  return { changed: changed, deleted: deleted };
}

function sourceRoot() {
  // 就地更新始终写入当前运行的代码目录；默认（未使用 launcher）就是 INSTALL_ROOT。
  return ROOT;
}

/* ============ 检查更新 ============ */

async function checkUpdate(force) {
  if (!force && lastCheck && Date.now() - lastCheck.at < CHECK_CACHE_MS) {
    return lastCheck.value;
  }

  const remote = await resolveRemote();
  const blobs = await listTree(remote.commit);
  const local = await buildLocalMap(blobs, sourceRoot());
  const manifest = DELETE_STALE ? await readManifest() : { files: {} };
  const plan = planChanges(blobs, local, manifest.files);

  const current = localVersion();
  const downgrade = Boolean(remote.version) && compareVersions(remote.version, current) < 0;
  const changedCount = plan.changed.length;
  const deletedCount = plan.deleted.length;

  const value = {
    enabled: ENABLED,
    repo: REPO,
    branch: BRANCH,
    source: SOURCE,
    strategy: STRATEGY,
    zeroDowntime: ZERO_DOWNTIME,
    releaseReady: STRATEGY !== 'release' || LAUNCHER,
    ref: remote.ref,
    currentVersion: current,
    latestVersion: remote.version || null,
    latestTag: remote.tag || null,
    latestCommit: remote.commit,
    latestShort: remote.commit.slice(0, 7),
    publishedAt: remote.publishedAt,
    htmlUrl: remote.htmlUrl,
    notes: remote.notes,
    checkedAt: new Date().toISOString(),
    changed: plan.changed,
    deleted: plan.deleted.map(function (relative) {
      return { path: relative, status: 'deleted' };
    }),
    changedCount: changedCount,
    deletedCount: deletedCount,
    downgrade: downgrade,
    hasUpdate: (changedCount > 0 || deletedCount > 0) && !downgrade
  };

  lastCheck = { at: Date.now(), value: value };
  return value;
}

/* ============ 文件操作 ============ */

async function replaceFile(target, buffer) {
  const tmp = target + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(tmp, buffer);

  try {
    await fsp.rename(tmp, target);
  } catch (err) {
    // Windows 上 rename 不能直接覆盖已存在文件，退回「删除后重命名」。
    if (err.code === 'EEXIST' || err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'ENOTEMPTY') {
      await fsp.rm(target, { force: true });
      await fsp.rename(tmp, target);
    } else {
      await fsp.rm(tmp, { force: true }).catch(function () {});
      throw err;
    }
  }
}

async function backupTarget(baseRoot, backupRoot, relative) {
  const target = path.join(baseRoot, relative);
  const backup = path.join(backupRoot, relative);
  let existed = true;

  try {
    const stat = await fsp.stat(target);
    if (!stat.isFile()) {
      existed = false;
    } else {
      await fsp.mkdir(path.dirname(backup), { recursive: true });
      await fsp.copyFile(target, backup);
    }
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') existed = false;
    else throw err;
  }

  return { path: relative, backup: backup, existed: existed };
}

async function rollbackOps(baseRoot, operations) {
  for (const operation of operations.slice().reverse()) {
    const target = path.join(baseRoot, operation.path);
    try {
      if (operation.existed) {
        await replaceFile(target, await fsp.readFile(operation.backup));
      } else {
        await fsp.rm(target, { force: true });
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error('[update] 回滚失败:', operation.path, err);
      }
    }
  }
}

async function pruneBackups(keep) {
  let entries;
  try {
    entries = await fsp.readdir(BACKUP_DIR);
  } catch (err) {
    return;
  }
  entries.sort().reverse();
  const remove = entries.slice(Math.max(1, Number(keep) || 3));
  for (const name of remove) {
    await fsp.rm(path.join(BACKUP_DIR, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(function () {});
  }
}

async function copyAppTree(src, dst) {
  await fsp.mkdir(dst, { recursive: true });
  await fsp.cp(src, dst, {
    recursive: true,
    force: true,
    errorOnExist: false,
    filter: function (source) {
      const relative = path.relative(src, source);
      if (!relative) return true;
      const low = relative.replace(/\\/g, '/').toLowerCase();
      if (low === 'data' || low.startsWith('data/')) return false;
      if (low === 'www/uploads' || low.startsWith('www/uploads/')) return false;
      if (low === '.git' || low.startsWith('.git/')) return false;
      if (low === 'node_modules' || low.startsWith('node_modules/')) return false;
      if (low === '.update' || low.startsWith('.update/')) return false;
      if (low === 'current' || low.startsWith('current/')) return false;
      if (low === '.release.json') return false;
      const base = low.split('/').pop();
      if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) return false;
      if (/\.(log|tmp)$/.test(base)) return false;
      return true;
    }
  });
}

/* ============ 环境变量模板 ============ */

/*
 * .env.example 随版本更新，而 .env 保存本机真实配置，永远不覆盖。
 * 新版本模板里新增的配置项会自动追加到 .env 末尾（保留已有值），
 * 方便升级后及时发现并填写新变量。
 */
const ENV_KEY_PATTERN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

function envKeys(content) {
  const keys = new Set();
  for (const line of String(content == null ? '' : content).split(/\r?\n/)) {
    const match = ENV_KEY_PATTERN.exec(line);
    if (match) keys.add(match[1]);
  }
  return keys;
}

function envTemplateEntries(template) {
  const entries = [];
  let comments = [];
  let keys = [];
  let block = 0;

  // 以空行分隔配置块，块内注释归属于块里的每个配置项。
  function flush() {
    if (keys.length) {
      for (const key of keys) {
        entries.push({ key: key.key, line: key.line, comments: comments.slice(), block: block });
      }
      block += 1;
    }
    comments = [];
    keys = [];
  }

  for (const raw of String(template == null ? '' : template).split(/\r?\n/)) {
    const line = raw.replace(/\r$/, '');
    const match = ENV_KEY_PATTERN.exec(line);
    if (match) {
      keys.push({ key: match[1], line: line.replace(/\s+$/, '') });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^\s*#/.test(line)) {
      // 注释掉的配置项（如 "# GITHUB_TOKEN="）只作为文档，不带到新配置项上方。
      if (!/^\s*#\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line)) {
        comments.push(line.replace(/\s+$/, ''));
      }
    } else {
      comments = [];
    }
  }
  flush();
  return entries;
}

/*
 * 纯函数：把模板中 .env 缺失的配置项追加到末尾。
 * 返回 { content, added }，added 为新增的键名；没有新增时 content 原样返回。
 */
function mergeEnvTemplate(current, template, options) {
  const original = String(current == null ? '' : current);
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const existing = envKeys(original);
  const additions = envTemplateEntries(template).filter(function (entry) {
    return !existing.has(entry.key);
  });

  if (!additions.length) return { content: original, added: [] };

  const label = options && options.label ? String(options.label) : '';
  const section = ['# ===== 以下配置由在线更新自动补充' + (label ? '（' + label + '）' : '') + ' ====='];
  let lastBlock = null;
  for (const entry of additions) {
    // 同一配置块的注释只输出一次，避免多行示例重复注释。
    if (entry.block !== lastBlock) {
      for (const comment of entry.comments) section.push(comment);
      lastBlock = entry.block;
    }
    section.push(entry.line);
    section.push('');
  }

  let body = original;
  if (body && !/[\r\n]$/.test(body)) body += eol;
  if (body) body += eol;

  return {
    content: body + section.join(eol) + eol,
    added: additions.map(function (entry) { return entry.key; })
  };
}

async function mergeEnvFile(context) {
  const envPath = path.join(INSTALL_ROOT, '.env');
  const templatePath = path.join(context.templateRoot, '.env.example');

  const current = await fsp.readFile(envPath, 'utf8').catch(function (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  // 没有本地 .env（例如完全使用系统环境变量）时不自动创建。
  if (current === null) return null;

  const template = await fsp.readFile(templatePath, 'utf8').catch(function (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (template === null) return null;

  const label = context.remote.version
    ? 'v' + context.remote.version
    : String(context.remote.commit || '').slice(0, 7);
  const result = mergeEnvTemplate(current, template, { label: label });
  if (!result.added.length) return null;

  await backupTarget(INSTALL_ROOT, context.backupRoot, '.env');
  await replaceFile(envPath, Buffer.from(result.content, 'utf8'));
  return result.added;
}

/* ============ 锁 ============ */

async function acquireLock() {
  await fsp.mkdir(UPDATE_DIR, { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = process.pid + '-' + crypto.randomBytes(8).toString('hex');
    try {
      const handle = await fsp.open(LOCK_FILE, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, token: token, at: Date.now() }));
      await handle.close();
      lockToken = token;
      return;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;

      const info = await readJsonFile(LOCK_FILE).catch(function () { return null; });
      const stale = !info ||
        !Number.isFinite(info.at) ||
        Date.now() - info.at > LOCK_STALE_MS ||
        !isPidAlive(info.pid);
      if (!stale) throw publicError(409, '已有更新任务正在进行', null);
      await fsp.rm(LOCK_FILE, { force: true }).catch(function () {});
    }
  }

  throw publicError(409, '无法获取更新锁，请稍后重试', null);
}

async function releaseLock() {
  if (!lockToken) return;
  const token = lockToken;
  lockToken = null;
  try {
    const info = await readJsonFile(LOCK_FILE);
    if (info && info.token === token) await fsp.rm(LOCK_FILE, { force: true });
  } catch (err) {
    // 锁文件已被清理
  }
}

/* ============ 应用更新 ============ */

async function applyFiles(baseRoot, backupRoot, stagingRoot, changed, deleted) {
  const operations = [];

  try {
    for (const blob of changed) {
      const target = path.join(baseRoot, blob.path);
      if (!isInside(baseRoot, target)) {
        throw publicError(400, '检测到非法文件路径：' + blob.path, null);
      }
      operations.push(await backupTarget(baseRoot, backupRoot, blob.path));
      const buffer = await fsp.readFile(path.join(stagingRoot, blob.path));
      await replaceFile(target, buffer);
    }

    for (const relative of deleted) {
      const target = path.join(baseRoot, relative);
      if (!isInside(baseRoot, target)) {
        throw publicError(400, '检测到非法文件路径：' + relative, null);
      }
      operations.push(await backupTarget(baseRoot, backupRoot, relative));
      await fsp.rm(target, { force: true });
    }
  } catch (err) {
    await rollbackOps(baseRoot, operations);
    throw err;
  }

  return operations;
}

async function applyInPlace(context) {
  await applyFiles(
    ROOT,
    context.backupRoot,
    context.stagingRoot,
    context.changed,
    context.deleted
  );

  context.state.phase = 'applied';
  await writeStatus(context.state);
}

async function applyRelease(context) {
  const id = release.releaseId(
    context.remote.version || context.state.to,
    context.remote.commit,
    Date.now()
  );
  const releaseDir = path.join(RELEASES_DIR, id);

  await fsp.rm(releaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  await fsp.mkdir(releaseDir, { recursive: true });

  try {
    // 以当前版本为基线复制，随后覆盖有变化的文件，避免重新下载整个仓库。
    await copyAppTree(ROOT, releaseDir);

    for (const blob of context.changed) {
      const target = path.join(releaseDir, blob.path);
      if (!isInside(releaseDir, target)) {
        throw publicError(400, '检测到非法文件路径：' + blob.path, null);
      }
      const buffer = await fsp.readFile(path.join(context.stagingRoot, blob.path));
      await replaceFile(target, buffer);
    }

    for (const relative of context.deleted) {
      const target = path.join(releaseDir, relative);
      if (!isInside(releaseDir, target)) {
        throw publicError(400, '检测到非法文件路径：' + relative, null);
      }
      await fsp.rm(target, { force: true });
    }

    for (const required of ['server.js', 'package.json', 'lib/paths.js', 'www/index.html']) {
      const stat = await fsp.stat(path.join(releaseDir, required)).catch(function () { return null; });
      if (!stat || !stat.isFile()) {
        throw publicError(500, '新版本缺少关键文件：' + required, null);
      }
    }

    await writeJsonFile(path.join(releaseDir, '.release.json'), {
      id: id,
      version: context.remote.version || '',
      commit: context.remote.commit,
      createdAt: new Date().toISOString()
    }, 'utf8');

    context.state.releaseId = id;
    context.state.releaseDir = path.relative(INSTALL_ROOT, releaseDir).replace(/\\/g, '/');
    context.state.phase = 'applied';
    await writeStatus(context.state);

    const switched = await release.switchCurrent(INSTALL_ROOT, releaseDir);
    if (!switched.pointer) {
      throw publicError(500, '无法切换 current 版本指针', null);
    }

    await release.pruneReleases(INSTALL_ROOT, KEEP_RELEASES, releaseDir);
  } catch (err) {
    const current = await release.resolveCurrentDir(INSTALL_ROOT);
    if (!current || path.resolve(current) !== path.resolve(releaseDir)) {
      await fsp.rm(releaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(function () {});
    }
    throw err;
  }
}

/* ============ 重启 ============ */

function scheduleRestart() {
  setTimeout(function () {
    console.log('[update] 更新完成，正在退出进程交给管理器重启…');
    process.exit(0);
  }, 800).unref();
}

function requestReload() {
  if (ZERO_DOWNTIME && cluster.isWorker && typeof process.send === 'function') {
    try {
      process.send({ type: 'reload', reason: 'update' });
      return 'reload';
    } catch (err) {
      console.error('[update] 通知 launcher 失败:', err);
    }
  }
  if (supervisorName()) {
    scheduleRestart();
    return 'restart';
  }
  return 'manual';
}

/* ============ 主流程 ============ */

async function runUpdate(options) {
  const startedAt = new Date().toISOString();
  const fromVersion = localVersion();
  const updateStamp = String(Date.now());
  const stagingRoot = path.join(STAGING_DIR, updateStamp);
  const backupRoot = path.join(BACKUP_DIR, updateStamp);

  const state = {
    state: 'updating',
    phase: 'checking',
    strategy: STRATEGY,
    zeroDowntime: ZERO_DOWNTIME,
    from: fromVersion,
    to: options.version || '',
    commit: options.commit,
    operator: options.operator || '',
    files: 0,
    deletedFiles: 0,
    message: '',
    startedAt: startedAt,
    finishedAt: null
  };

  try {
    await writeStatus(state);

    const remote = await resolveRemote();
    if (remote.commit !== options.commit) {
      lastCheck = null;
      throw publicError(409, '远端提交已变化，请重新检查更新', null);
    }
    if (remote.version && compareVersions(remote.version, fromVersion) < 0) {
      throw publicError(409, '远端版本 v' + remote.version + ' 低于当前 v' + fromVersion + '，已阻止降级', null);
    }

    const blobs = await listTree(remote.commit);
    state.to = remote.version || remote.tag || remote.commit.slice(0, 7);
    state.phase = 'diffing';
    await writeStatus(state);

    const local = await buildLocalMap(blobs, sourceRoot());
    const manifest = DELETE_STALE ? await readManifest() : { files: {} };
    const plan = planChanges(blobs, local, manifest.files);

    if (!plan.changed.length && !plan.deleted.length) {
      state.state = 'done';
      state.phase = 'done';
      state.files = 0;
      state.message = '文件已是最新，无需更新';
      state.finishedAt = new Date().toISOString();
      await writeStatus(state);
      return;
    }

    state.files = plan.changed.length;
    state.deletedFiles = plan.deleted.length;
    state.phase = 'downloading';
    await writeStatus(state);

    let totalBytes = 0;
    for (const blob of plan.changed) totalBytes += Number(blob.size) || 0;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw publicError(413, '本次更新文件总大小超过限制', null);
    }

    await fsp.mkdir(stagingRoot, { recursive: true });

    await mapLimit(plan.changed, DOWNLOAD_CONCURRENCY, async function (blob) {
      const buffer = await downloadRaw(remote.commit, blob.path);
      if (Number(blob.size) >= 0 && buffer.length !== Number(blob.size)) {
        throw publicError(502, '文件大小不一致：' + blob.path, null);
      }
      if (gitBlobSha(buffer) !== blob.sha) {
        throw publicError(502, '文件校验失败：' + blob.path, null);
      }
      const target = path.join(stagingRoot, blob.path);
      if (!isInside(stagingRoot, target)) {
        throw publicError(400, '检测到非法文件路径：' + blob.path, null);
      }
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, buffer);
    });

    state.phase = 'applying';
    await writeStatus(state);

    const context = {
      state: state,
      remote: remote,
      blobs: blobs,
      changed: plan.changed,
      deleted: plan.deleted,
      stagingRoot: stagingRoot,
      backupRoot: backupRoot
    };

    if (STRATEGY === 'release') {
      await applyRelease(context);
    } else {
      await applyInPlace(context);
    }

    // 模板已随更新写入，把新增配置项补进本地 .env；失败不影响本次代码更新。
    try {
      const envAdded = await mergeEnvFile({
        remote: remote,
        backupRoot: backupRoot,
        templateRoot: STRATEGY === 'release'
          ? path.resolve(INSTALL_ROOT, context.state.releaseDir)
          : ROOT
      });
      if (envAdded && envAdded.length) {
        state.envAdded = envAdded;
        console.log('[update] 已自动补充 .env 配置项: ' + envAdded.join(', '));
      }
    } catch (err) {
      state.envError = err && err.message ? err.message : String(err);
      console.error('[update] 自动补充 .env 失败', err);
    }

    // 清单写入失败不影响本次更新，只影响下次清理旧文件。
    await writeManifest(blobs, remote).catch(function (err) {
      console.error('[update] 写入文件清单失败', err);
    });

    await pruneBackups(3);

    state.state = 'done';
    state.phase = 'done';
    state.message = STRATEGY === 'release' ? '更新完成，已切换到新版本' : '更新完成';
    if (state.envAdded && state.envAdded.length) {
      state.message += '，已自动补充 ' + state.envAdded.length + ' 项新配置到 .env';
    }
    if (state.envError) {
      state.message += '；.env 自动补充失败：' + state.envError;
    }
    state.finishedAt = new Date().toISOString();
    await writeStatus(state);

    await appendLog({
      at: state.finishedAt,
      from: state.from,
      to: state.to,
      commit: state.commit,
      strategy: STRATEGY,
      files: state.files,
      deletedFiles: state.deletedFiles,
      releaseId: state.releaseId || null,
      envAdded: state.envAdded || [],
      operator: state.operator,
      result: 'done'
    }).catch(function (err) {
      console.error('[update] 写入更新日志失败', err);
    });

    const reload = requestReload();
    if (reload === 'manual') {
      state.state = 'restart-required';
      state.message = '更新已完成，请手动重启 Node 进程使其生效';
      await writeStatus(state);
    }
  } catch (err) {
    const message = err && (err.publicMessage || err.message) ? (err.publicMessage || err.message) : '更新失败';
    state.state = 'failed';
    state.phase = 'failed';
    state.message = message;
    state.finishedAt = new Date().toISOString();
    await writeStatus(state).catch(function (writeError) {
      console.error('[update] 写入状态失败', writeError);
    });
    await appendLog({
      at: state.finishedAt,
      from: state.from,
      to: state.to,
      commit: state.commit,
      strategy: STRATEGY,
      files: state.files,
      deletedFiles: state.deletedFiles,
      operator: state.operator,
      result: 'failed',
      message: message
    }).catch(function (logError) {
      console.error('[update] 写入更新日志失败', logError);
    });
    console.error('[update]', err && err.cause ? err.cause : err);
  } finally {
    await fsp.rm(STAGING_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(function () {});
  }
}

async function start(options) {
  if (!ENABLED) throw publicError(403, '在线更新已关闭（ENABLE_UPDATER=0）', null);
  if (running) throw publicError(409, '已有更新任务正在进行', null);
  if (STRATEGY === 'release' && !LAUNCHER) {
    throw publicError(400, '蓝绿发布需要以 launcher.js 启动服务（UPDATE_STRATEGY=release）', null);
  }

  const commit = String(options.commit || '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw publicError(400, '提交号格式不正确，请重新检查更新', null);
  }

  await acquireLock();

  running = runUpdate({
    commit: commit,
    version: String(options.version || '').trim(),
    operator: String(options.operator || '').trim()
  }).catch(function (err) {
    console.error('[update] 未捕获异常', err);
  }).finally(function () {
    running = null;
    return releaseLock();
  });

  return { ok: true, state: 'updating', commit: commit, strategy: STRATEGY };
}

async function cleanupStale() {
  // 启动时清理上次中断留下的暂存文件；备份与旧版本保留，便于人工回滚。
  await fsp.rm(STAGING_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(function () {});

  await pruneBackups(3);

  if (STRATEGY === 'release') {
    const current = await release.resolveCurrentDir(INSTALL_ROOT);
    await release.pruneReleases(INSTALL_ROOT, KEEP_RELEASES, current);
  }

  try {
    const info = await readJsonFile(LOCK_FILE);
    if (!info || !Number.isFinite(info.at) || Date.now() - info.at > LOCK_STALE_MS || !isPidAlive(info.pid)) {
      await fsp.rm(LOCK_FILE, { force: true });
    }
  } catch (err) {
    // 没有锁文件
  }

  try {
    const last = await readStatus();
    if (last && (last.state === 'updating' || last.phase === 'applying')) {
      const started = Date.parse(last.startedAt || '') || 0;
      if (!started || Date.now() - started > 10 * 60 * 1000) {
        last.state = 'failed';
        last.phase = 'failed';
        last.message = '上次更新中断，如站点异常请从 .update/backups 或旧 release 恢复';
        last.finishedAt = new Date().toISOString();
        await writeStatus(last);
      } else {
        console.warn('[update] 上次更新可能未完成，如站点异常请从 .update/backups 恢复文件。');
      }
    }
  } catch (err) {
    // 忽略状态读取错误
  }
}

module.exports = {
  isEnabled: function () { return ENABLED; },
  supervisorName,
  status,
  checkUpdate,
  start,
  cleanupStale,
  // 供测试使用
  gitBlobSha,
  isSafeRelative,
  isExcluded,
  normalizeVersion,
  compareVersions,
  planChanges,
  isProtectedDelete,
  mergeEnvTemplate,
  _applyFiles: applyFiles,
  _applyRelease: applyRelease,
  _files: {
    DATA_FILE,
    STATUS_FILE,
    LOG_FILE,
    UPDATE_DIR,
    MANIFEST_FILE,
    LOCK_FILE,
    RELEASES_DIR
  }
};
