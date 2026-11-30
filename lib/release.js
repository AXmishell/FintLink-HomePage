'use strict';

/*
 * 蓝绿发布布局辅助模块。
 *
 * 目录结构：
 *   <installRoot>/
 *     launcher.js          稳定入口（pm2 / systemd 启动它）
 *     current -> .update/releases/<id>   当前版本软链（Windows 用 junction）
 *     .update/
 *       current.json       软链失败时的回退指针
 *       releases/<id>/     每次发布的完整代码快照
 *       manifest.json      由更新器管理的文件清单
 *       backups/<ts>/      就地更新的备份
 *     data/                共享数据
 *     www/uploads/         共享上传文件
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

function isInside(base, target) {
  const relative = path.relative(base, target);
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

function releasesDir(installRoot) {
  return path.resolve(
    process.env.UPDATE_RELEASES_DIR || path.join(installRoot, '.update', 'releases')
  );
}

function currentLinkPath(installRoot) {
  return path.join(installRoot, 'current');
}

function currentPointerPath(installRoot) {
  return path.join(installRoot, '.update', 'current.json');
}

function releaseId(version, commit, now) {
  const ver = String(version || 'v')
    .trim()
    .replace(/^v/i, '')
    .replace(/[^0-9A-Za-z._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 32) || 'v';
  const sha = /^[0-9a-f]{7,40}$/i.test(String(commit || ''))
    ? String(commit).toLowerCase().slice(0, 7)
    : 'unknown';
  const stamp = String(now || Date.now());
  return ver + '-' + sha + '-' + stamp;
}

async function writePointer(installRoot, releaseDir) {
  const file = currentPointerPath(installRoot);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const relative = path.relative(installRoot, releaseDir).replace(/\\/g, '/');
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({
    path: relative,
    at: new Date().toISOString()
  }, null, 2) + '\n');

  try {
    await fsp.rename(tmp, file);
  } catch (err) {
    if (err.code === 'EEXIST' || err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'ENOTEMPTY') {
      await fsp.rm(file, { force: true });
      await fsp.rename(tmp, file);
    } else {
      await fsp.rm(tmp, { force: true }).catch(function () {});
      throw err;
    }
  }
}

async function readPointer(installRoot) {
  try {
    const value = JSON.parse(await fsp.readFile(currentPointerPath(installRoot), 'utf8'));
    if (!value || typeof value.path !== 'string') return null;
    const dir = path.resolve(installRoot, value.path);
    if (!isInside(releasesDir(installRoot), dir)) return null;
    const stat = await fsp.stat(dir).catch(function () { return null; });
    return stat && stat.isDirectory() ? dir : null;
  } catch (err) {
    return null;
  }
}

async function resolveCurrentDir(installRoot) {
  const link = currentLinkPath(installRoot);
  try {
    const stat = await fsp.lstat(link);
    if (stat.isSymbolicLink() || stat.isDirectory()) {
      const real = await fsp.realpath(link);
      const target = await fsp.stat(real).catch(function () { return null; });
      if (target && target.isDirectory()) return real;
    }
  } catch (err) {
    // 没有软链时读取指针文件
  }
  return readPointer(installRoot);
}

async function currentInfo(installRoot) {
  const dir = await resolveCurrentDir(installRoot);
  if (!dir) return null;

  let meta = null;
  try {
    meta = JSON.parse(await fsp.readFile(path.join(dir, '.release.json'), 'utf8'));
  } catch (err) {
    meta = null;
  }

  return {
    dir: dir,
    id: meta && meta.id ? String(meta.id) : path.basename(dir),
    version: meta && meta.version ? String(meta.version) : '',
    commit: meta && meta.commit ? String(meta.commit) : '',
    createdAt: meta && meta.createdAt ? String(meta.createdAt) : null
  };
}

async function switchCurrent(installRoot, releaseDir) {
  await writePointer(installRoot, releaseDir);

  const link = currentLinkPath(installRoot);
  const tmp = link + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');

  try {
    await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(function () {});
    // POSIX 用目录软链；Windows 无权限时用 junction（不需要管理员）。
    await fsp.symlink(releaseDir, tmp, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      await fsp.rename(tmp, link);
      return { symlink: true, pointer: true };
    } catch (err) {
      if (err.code === 'EEXIST' || err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'ENOTEMPTY') {
        await fsp.rm(link, { recursive: true, force: true });
        await fsp.rename(tmp, link);
        return { symlink: true, pointer: true };
      }
      throw err;
    }
  } catch (err) {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(function () {});
    console.warn('[release] 无法切换 current 软链，已写入指针文件回退：' + err.message);
    return { symlink: false, pointer: true };
  }
}

async function listReleases(installRoot) {
  const dir = releasesDir(installRoot);
  let names;
  try {
    names = await fsp.readdir(dir);
  } catch (err) {
    return [];
  }

  const result = [];
  for (const name of names) {
    const full = path.join(dir, name);
    const stat = await fsp.stat(full).catch(function () { return null; });
    if (!stat || !stat.isDirectory()) continue;
    result.push({ id: name, dir: full, mtimeMs: stat.mtimeMs });
  }
  return result.sort(function (left, right) { return right.mtimeMs - left.mtimeMs; });
}

async function pruneReleases(installRoot, keep, currentDir) {
  const list = await listReleases(installRoot);
  const keepCount = Math.max(1, Number(keep) || 5);
  const protectedDir = currentDir ? path.resolve(currentDir) : null;
  const remove = [];

  list.forEach(function (item, index) {
    if (index < keepCount) return;
    if (protectedDir && path.resolve(item.dir) === protectedDir) return;
    remove.push(item);
  });

  for (const item of remove) {
    await fsp.rm(item.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(function (err) {
      console.warn('[release] 清理旧版本失败：' + item.dir + ' ' + err.message);
    });
  }
  return remove.length;
}

/* 给 cluster worker 注入共享目录与当前代码目录。 */
function workerEnv(installRoot, appDir, extra) {
  const env = Object.assign({}, process.env, extra || {});
  env.APP_ROOT = appDir;
  env.APP_INSTALL_ROOT = installRoot;
  env.APP_DATA_DIR = process.env.APP_DATA_DIR
    ? path.resolve(process.env.APP_DATA_DIR)
    : path.join(installRoot, 'data');
  env.APP_UPLOADS_DIR = process.env.APP_UPLOADS_DIR
    ? path.resolve(process.env.APP_UPLOADS_DIR)
    : path.join(installRoot, 'www', 'uploads');
  env.FINTLINK_LAUNCHER = '1';
  return env;
}

module.exports = {
  isInside,
  releasesDir,
  currentLinkPath,
  currentPointerPath,
  releaseId,
  writePointer,
  readPointer,
  resolveCurrentDir,
  currentInfo,
  switchCurrent,
  listReleases,
  pruneReleases,
  workerEnv
};
