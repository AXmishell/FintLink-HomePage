'use strict';

/*
 * 稳定启动入口。
 *
 * - 默认：用 Node cluster 启动 worker（默认 1 个），更新完成后先拉起新代码的 worker，
 *   等其就绪再优雅关闭旧 worker；不依赖 pm2 / systemd / 宝塔守护；
 * - 设置 UPDATE_ZERO_DOWNTIME=0：退回单进程模式，等价于直接 require server.js，
 *   更新后需要外部守护或手动重启。
 *
 * 推荐 pm2 / systemd / 宝塔直接启动本文件：
 *   pm2 start launcher.js --name fintlink
 *   node launcher.js
 *
 * 直接 `node server.js` 时，server.js 也会自动切换到本文件。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const cluster = require('node:cluster');

const release = require('./lib/release');

const INSTALL_ROOT = path.resolve(__dirname);
const WORKERS = Math.max(1, Math.min(16, Number(process.env.WORKERS) || 1));
// 默认启用 cluster，更新后无需外部守护即可自动重启；显式设为 0 才退回单进程。
const ZERO_DOWNTIME = !/^(0|false|no|off)$/i.test(String(process.env.UPDATE_ZERO_DOWNTIME || '').trim());
const READY_TIMEOUT_MS = 20000;
const DRAIN_TIMEOUT_MS = 15000;

/* 未设置 SESSION_SECRET 时生成并持久化一个，保证多 worker 与重启后会话一致。 */
async function ensureSessionSecret() {
  if (process.env.SESSION_SECRET) return;

  const dir = path.join(INSTALL_ROOT, '.update');
  const file = path.join(dir, 'session-secret');

  try {
    const saved = (await fsp.readFile(file, 'utf8')).trim();
    if (saved.length >= 32) {
      process.env.SESSION_SECRET = saved;
      return;
    }
  } catch (err) {
    // 首次启动
  }

  const secret = crypto.randomBytes(48).toString('base64url');
  try {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(file, secret + '\n', { mode: 0o600 });
  } catch (err) {
    console.warn('[launcher] 无法持久化 SESSION_SECRET，重启后需要重新登录：' + err.message);
  }
  process.env.SESSION_SECRET = secret;
}

async function resolveAppDir() {
  return (await release.resolveCurrentDir(INSTALL_ROOT)) || INSTALL_ROOT;
}

function applyEnv(appDir, mode) {
  process.env.APP_ROOT = appDir;
  process.env.APP_INSTALL_ROOT = INSTALL_ROOT;
  process.env.APP_DATA_DIR = process.env.APP_DATA_DIR
    ? path.resolve(process.env.APP_DATA_DIR)
    : path.join(INSTALL_ROOT, 'data');
  process.env.APP_UPLOADS_DIR = process.env.APP_UPLOADS_DIR
    ? path.resolve(process.env.APP_UPLOADS_DIR)
    : path.join(INSTALL_ROOT, 'www', 'uploads');
  process.env.FINTLINK_LAUNCHER = '1';
  process.env.FINTLINK_LAUNCHER_MODE = mode;
}

async function startSingle() {
  const appDir = await resolveAppDir();
  applyEnv(appDir, 'single');
  console.log('[launcher] 单进程模式，代码目录: ' + appDir);
  require(path.join(appDir, 'server.js'));
}

function startCluster() {
  const state = {
    workers: new Map(),
    reloading: false,
    pendingReload: false
  };

  function forkWorker(appDir) {
    // 让 worker 直接执行当前版本的 server.js，而不是再次运行 launcher.js。
    cluster.setupPrimary({ exec: path.join(appDir, 'server.js') });
    const worker = cluster.fork(release.workerEnv(INSTALL_ROOT, appDir, {
      FINTLINK_LAUNCHER_MODE: 'cluster'
    }));
    worker.__ready = false;
    worker.__draining = false;
    state.workers.set(worker.id, worker);

    worker.on('message', function (message) {
      if (!message) return;
      if (message.type === 'ready') {
        worker.__ready = true;
      } else if (message.type === 'reload') {
        reload('worker');
      }
    });

    worker.on('exit', function (code, signal) {
      state.workers.delete(worker.id);
      if (worker.__draining) return;

      console.warn('[launcher] worker ' + worker.id + ' 退出（' + code + '/' + signal + '），准备补位');
      if (!state.reloading && state.workers.size < WORKERS) {
        setTimeout(function () {
          if (!state.reloading && state.workers.size < WORKERS) {
            resolveAppDir().then(function (appDir) {
              console.log('[launcher] 重新拉起 worker');
              forkWorker(appDir);
            });
          }
        }, 1000);
      }
    });

    return worker;
  }

  function waitReady(workers, timeoutMs) {
    return new Promise(function (resolve) {
      const started = Date.now();
      const timer = setInterval(function () {
        // 有新 worker 提前退出视为失败，避免把流量切到不完整的新版本。
        const failed = workers.some(function (worker) {
          return !worker.__ready && !worker.isConnected();
        });
        if (failed) {
          clearInterval(timer);
          resolve(false);
          return;
        }
        const ready = workers.every(function (worker) { return worker.__ready; });
        if (ready) {
          clearInterval(timer);
          resolve(true);
          return;
        }
        if (Date.now() - started > timeoutMs) {
          clearInterval(timer);
          resolve(false);
        }
      }, 100);
      timer.unref && timer.unref();
    });
  }

  function drain(workers) {
    workers.forEach(function (worker) {
      worker.__draining = true;
      try {
        worker.send({ type: 'shutdown' });
      } catch (err) {
        // 已断开
      }
    });

    setTimeout(function () {
      workers.forEach(function (worker) {
        if (worker.isConnected()) {
          try { worker.kill('SIGTERM'); } catch (err) { /* 已退出 */ }
        }
      });
    }, DRAIN_TIMEOUT_MS).unref();
  }

  async function reload(reason) {
    if (state.reloading) {
      state.pendingReload = true;
      return;
    }
    state.reloading = true;

    const appDir = await resolveAppDir();
    const oldWorkers = Array.from(state.workers.values());
    console.log('[launcher] 开始滚动重启（' + reason + '），代码目录: ' + appDir);

    const fresh = [];
    for (let index = 0; index < WORKERS; index += 1) {
      fresh.push(forkWorker(appDir));
    }

    const ready = await waitReady(fresh, READY_TIMEOUT_MS);
    if (ready) {
      console.log('[launcher] 新 worker 已就绪，排空旧 worker：' + oldWorkers.map(function (w) { return w.id; }).join(','));
      drain(oldWorkers);
    } else {
      console.error('[launcher] 新 worker 启动超时，保留旧 worker');
      drain(fresh);
    }

    state.reloading = false;
    if (state.pendingReload) {
      state.pendingReload = false;
      setTimeout(function () { reload('pending'); }, 100);
    }
  }

  cluster.on('online', function (worker) {
    console.log('[launcher] worker ' + worker.id + ' 已上线');
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, function () {
      console.log('[launcher] 收到 ' + signal + '，正在关闭所有 worker…');
      drain(Array.from(state.workers.values()));
      setTimeout(function () { process.exit(0); }, DRAIN_TIMEOUT_MS).unref();
    });
  }

  resolveAppDir().then(function (appDir) {
    console.log('[launcher] 集群模式，worker 数: ' + WORKERS + '，代码目录: ' + appDir);
    for (let index = 0; index < WORKERS; index += 1) forkWorker(appDir);
  });

  return { reload: reload };
}

async function main() {
  await ensureSessionSecret();

  if (ZERO_DOWNTIME && cluster.isPrimary) {
    startCluster();
    return;
  }

  if (cluster.isWorker) {
    // 理论上不会走到这里：worker 直接执行 server.js
    require(path.join(process.env.APP_ROOT || INSTALL_ROOT, 'server.js'));
    return;
  }

  await startSingle();
}

main().catch(function (err) {
  console.error('[launcher]', err);
  process.exit(1);
});
