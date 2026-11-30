'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = fs.promises;
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const FAKE_SERVER = `
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const revisionFile = path.join(__dirname, 'revision.txt');
const triggerFile = path.join(__dirname, 'reload.now');
const readRevision = function () {
  return fs.existsSync(revisionFile) ? fs.readFileSync(revisionFile, 'utf8').trim() : '';
};
// 启动时读取一次，模拟旧代码：只有重新拉起 worker 才能拿到新内容。
const revision = readRevision();

const server = http.createServer(function (req, res) {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(revision);
});

server.listen(Number(process.env.PORT), process.env.HOST, function () {
  if (process.send) process.send({ type: 'ready' });
});

let reloading = false;
setInterval(function () {
  if (reloading || !fs.existsSync(triggerFile)) return;
  reloading = true;
  fs.rmSync(triggerFile, { force: true });
  if (process.send) process.send({ type: 'reload' });
}, 100).unref();

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close(function () { process.exit(0); });
  setTimeout(function () { process.exit(0); }, 1000).unref();
}

process.on('message', function (message) {
  if (message && message.type === 'shutdown') shutdown();
});
process.on('disconnect', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
`;

function freePort() {
  return new Promise(function (resolve, reject) {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', function () {
      const port = server.address().port;
      server.close(function () { resolve(port); });
    });
  });
}

async function waitFor(check, timeoutMs) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await check();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise(function (resolve) { setTimeout(resolve, 100); });
  }
  throw new Error('等待超时' + (lastError ? '：' + lastError.message : ''));
}

async function fetchBody(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
  return (await response.text()).trim();
}

test('launcher：更新后自动替换 worker 并加载新代码', { timeout: 30000 }, async function () {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fintlink-launcher-'));

  await fsp.cp(path.join(ROOT, 'launcher.js'), path.join(dir, 'launcher.js'));
  await fsp.mkdir(path.join(dir, 'lib'));
  await fsp.cp(path.join(ROOT, 'lib', 'release.js'), path.join(dir, 'lib', 'release.js'));
  await fsp.writeFile(path.join(dir, 'server.js'), FAKE_SERVER);
  await fsp.writeFile(path.join(dir, 'revision.txt'), 'before');

  const port = await freePort();
  const url = 'http://127.0.0.1:' + port + '/';
  const child = spawn(process.execPath, ['launcher.js'], {
    cwd: dir,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      HOST: '127.0.0.1',
      WORKERS: '1'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let output = '';
  child.stdout.on('data', function (chunk) { output += chunk; });
  child.stderr.on('data', function (chunk) { output += chunk; });

  try {
    assert.equal(await waitFor(async function () { return fetchBody(url); }, 15000), 'before');

    // 模拟更新器写入新代码，再触发一次 launcher 滚动重启。
    await fsp.writeFile(path.join(dir, 'revision.txt'), 'after');
    await fsp.writeFile(path.join(dir, 'reload.now'), '1');

    assert.equal(await waitFor(async function () {
      const body = await fetchBody(url);
      return body === 'after' ? body : null;
    }, 15000), 'after');

    assert.ok(await waitFor(function () {
      return /滚动重启/.test(output) ? true : null;
    }, 5000));
  } finally {
    child.kill();
    await new Promise(function (resolve) {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 3000).unref();
    });
    await waitFor(async function () {
      try {
        await fetchBody(url);
        return false;
      } catch (err) {
        return true;
      }
    }, 5000).catch(function () {});
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
