'use strict';

/*
 * 在线更新：从 GitHub 拉取指定提交的文件树，逐文件校验后覆盖到本地。
 *
 * 设计要点：
 * - 只依赖 Node 内置模块（fetch / crypto / zlib 之外都不需要）。
 * - 使用 git blob SHA 校验内容完整性，避免半截文件或镜像篡改。
 * - 永远不覆盖 data/、www/uploads/、.git/、node_modules/ 等运行时目录。
 * - 覆盖前自动备份，失败时回滚。
 * - 默认启用，可设置 ENABLE_UPDATER=0 关闭。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

const { ROOT, DATA_DIR, DATA_FILE } = require('./paths');
const { readJsonFile, writeJsonFile } = require('./files');

const DEFAULT_REPO = 'AXmishell/FintLink-HomePage';
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const REPO = REPO_PATTERN.test(String(process.env.UPDATE_REPO || ''))
  ? String(process.env.UPDATE_REPO)
  : (process.env.UPDATE_REPO ? DEFAULT_REPO : DEFAULT_REPO);
const BRANCH = String(process.env.UPDATE_BRANCH || 'main').trim() || 'main';
const SOURCE = /^release$/i.test(String(process.env.UPDATE_SOURCE || '')) ? 'release' : 'branch';
// 默认启用；设置 ENABLE_UPDATER=0 / false / no / off 可关闭。
const ENABLED = !/^(0|false|no|off)$/i.test(String(process.env.ENABLE_UPDATER || '').trim());
const GITHUB_TOKEN = String(process.env.GITHUB_TOKEN || '').trim();

const USER_AGENT = 'FintLink-Updater/1.0';
const API_BASE = 'https://api.github.com';
const RAW_BASE = 'https://raw.githubusercontent.com';

const STATUS_FILE = path.join(DATA_DIR, 'update-status.json');
const LOG_FILE = path.join(DATA_DIR, 'update-log.json');
const UPDATE_DIR = path.join(ROOT, '.update');
const STAGING_DIR = path.join(UPDATE_DIR, 'staging');
const BACKUP_DIR = path.join(UPDATE_DIR, 'backups');

const CHECK_CACHE_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const DOWNLOAD_CONCURRENCY = 4;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const LOG_LIMIT = 50;

let lastCheck = null;
let running = null;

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

  const base = low.split('/').pop();
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (/\.(log|tmp)$/.test(base)) return true;

  return false;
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
    return normalizeVersion(require('../package.json').version) || '0.0.0';
  } catch (err) {
    return '0.0.0';
  }
}

function supervisorName() {
  if (process.env.pm_id != null && String(process.env.pm_id) !== '') return 'pm2';
  if (process.env.INVOCATION_ID) return 'systemd';
  return null;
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
  // Release 信息只用于展示更新说明，默认更新目标始终是分支最新提交，
  // 避免「发布版落后于 main」时把站点降级。
  let releaseTag = '';
  let notes = '';
  let publishedAt = null;
  let htmlUrl = '';

  try {
    const release = await ghJson('/repos/' + REPO + '/releases/latest');
    releaseTag = release && release.tag_name ? String(release.tag_name) : '';
    notes = release && typeof release.body === 'string' ? release.body : '';
    publishedAt = release && release.published_at ? release.published_at : null;
    htmlUrl = release && release.html_url ? String(release.html_url) : '';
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

/* ============ 状态与日志 ============ */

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

async function status() {
  const last = await readStatus();
  return {
    enabled: ENABLED,
    repo: REPO,
    branch: BRANCH,
    source: SOURCE,
    currentVersion: localVersion(),
    supervisor: supervisorName(),
    running: Boolean(running),
    last: last,
    check: lastCheck ? {
      latestVersion: lastCheck.value.latestVersion,
      latestCommit: lastCheck.value.latestCommit,
      latestShort: lastCheck.value.latestShort,
      hasUpdate: lastCheck.value.hasUpdate,
      downgrade: lastCheck.value.downgrade,
      changedCount: lastCheck.value.changedCount,
      checkedAt: lastCheck.value.checkedAt
    } : null
  };
}

/* ============ 检查更新 ============ */

async function localBlobSha(relative) {
  try {
    const buffer = await fsp.readFile(path.join(ROOT, relative));
    return gitBlobSha(buffer);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') return null;
    throw err;
  }
}

async function checkUpdate(force) {
  if (!force && lastCheck && Date.now() - lastCheck.at < CHECK_CACHE_MS) {
    return lastCheck.value;
  }

  const remote = await resolveRemote();
  const blobs = await listTree(remote.commit);
  const changed = [];

  await mapLimit(blobs, 8, async function (blob) {
    const local = await localBlobSha(blob.path);
    if (local !== blob.sha) {
      changed.push({
        path: blob.path,
        sha: blob.sha,
        size: Number(blob.size) || 0,
        status: local ? 'modified' : 'added'
      });
    }
  });

  changed.sort(function (left, right) {
    return left.path.localeCompare(right.path);
  });

  const current = localVersion();
  const downgrade = Boolean(remote.version) && compareVersions(remote.version, current) < 0;

  const value = {
    enabled: ENABLED,
    repo: REPO,
    branch: BRANCH,
    source: SOURCE,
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
    changed: changed,
    changedCount: changed.length,
    downgrade: downgrade,
    hasUpdate: changed.length > 0 && !downgrade
  };

  lastCheck = { at: Date.now(), value: value };
  return value;
}

/* ============ 应用更新 ============ */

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

async function rollback(backupRoot, written) {
  for (const blob of written) {
    const target = path.join(ROOT, blob.path);
    const backup = path.join(backupRoot, blob.path);
    try {
      const buffer = await fsp.readFile(backup);
      await replaceFile(target, buffer);
    } catch (err) {
      if (err.code === 'ENOENT') {
        await fsp.rm(target, { force: true }).catch(function () {});
      } else {
        console.error('[update] 回滚失败:', blob.path, err);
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
    await fsp.rm(path.join(BACKUP_DIR, name), { recursive: true, force: true }).catch(function () {});
  }
}

function scheduleRestart() {
  setTimeout(function () {
    console.log('[update] 更新完成，正在退出进程交给管理器重启…');
    process.exit(0);
  }, 800).unref();
}

async function runUpdate(options) {
  const startedAt = new Date().toISOString();
  const fromVersion = localVersion();
  const updateStamp = String(Date.now());
  const stagingRoot = path.join(STAGING_DIR, updateStamp);
  const backupRoot = path.join(BACKUP_DIR, updateStamp);

  const state = {
    state: 'updating',
    phase: 'checking',
    from: fromVersion,
    to: options.version || '',
    commit: options.commit,
    operator: options.operator || '',
    files: 0,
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

    const changed = [];
    for (const blob of blobs) {
      const local = await localBlobSha(blob.path);
      if (local !== blob.sha) changed.push(blob);
    }

    if (!changed.length) {
      state.state = 'done';
      state.phase = 'done';
      state.files = 0;
      state.message = '文件已是最新，无需更新';
      state.finishedAt = new Date().toISOString();
      await writeStatus(state);
      return;
    }

    state.files = changed.length;
    state.phase = 'downloading';
    await writeStatus(state);

    let totalBytes = 0;
    for (const blob of changed) totalBytes += Number(blob.size) || 0;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw publicError(413, '本次更新文件总大小超过限制', null);
    }

    await fsp.mkdir(stagingRoot, { recursive: true });

    await mapLimit(changed, DOWNLOAD_CONCURRENCY, async function (blob) {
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

    // 只回滚真正开始写入的文件：备份在写入前完成，失败时可恢复到原内容。
    const written = [];
    try {
      for (const blob of changed) {
        const target = path.join(ROOT, blob.path);
        if (!isInside(ROOT, target)) {
          throw publicError(400, '检测到非法文件路径：' + blob.path, null);
        }

        const backup = path.join(backupRoot, blob.path);
        try {
          await fsp.mkdir(path.dirname(backup), { recursive: true });
          await fsp.copyFile(target, backup);
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }

        const buffer = await fsp.readFile(path.join(stagingRoot, blob.path));
        written.push(blob);
        await replaceFile(target, buffer);
      }
    } catch (err) {
      await rollback(backupRoot, written);
      throw err;
    }

    await pruneBackups(3);

    state.state = 'done';
    state.phase = 'done';
    state.message = '更新完成';
    state.finishedAt = new Date().toISOString();
    await writeStatus(state);

    await appendLog({
      at: state.finishedAt,
      from: state.from,
      to: state.to,
      commit: state.commit,
      files: state.files,
      operator: state.operator,
      result: 'done'
    }).catch(function (err) {
      console.error('[update] 写入更新日志失败', err);
    });

    if (supervisorName()) {
      scheduleRestart();
    } else {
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
      files: state.files,
      operator: state.operator,
      result: 'failed',
      message: message
    }).catch(function (logError) {
      console.error('[update] 写入更新日志失败', logError);
    });
    console.error('[update]', err && err.cause ? err.cause : err);
  } finally {
    await fsp.rm(STAGING_DIR, { recursive: true, force: true }).catch(function () {});
  }
}

function start(options) {
  if (!ENABLED) throw publicError(403, '在线更新已关闭（ENABLE_UPDATER=0）', null);
  if (running) throw publicError(409, '已有更新任务正在进行', null);

  const commit = String(options.commit || '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw publicError(400, '提交号格式不正确，请重新检查更新', null);
  }

  running = runUpdate({
    commit: commit,
    version: String(options.version || '').trim(),
    operator: String(options.operator || '').trim()
  }).finally(function () {
    running = null;
  });

  return { ok: true, state: 'updating', commit: commit };
}

async function cleanupStale() {
  // 启动时清理上次中断留下的暂存文件；备份目录保留，便于人工回滚。
  await fsp.rm(STAGING_DIR, { recursive: true, force: true }).catch(function () {});

  try {
    const last = await readStatus();
    if (last && (last.state === 'updating' || last.phase === 'applying')) {
      console.warn('[update] 上次更新可能未完成，如站点异常请从 .update/backups 恢复文件。');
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
  _files: { DATA_FILE, STATUS_FILE, LOG_FILE, UPDATE_DIR }
};
