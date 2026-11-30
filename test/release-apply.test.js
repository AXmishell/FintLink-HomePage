'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const updateModule = path.join(__dirname, '..', 'lib', 'update.js');

async function withTemp(run) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fintlink-release-apply-'));
  try {
    await run(dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function write(file, content) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, content);
}

function applyInChild(installRoot, appRoot, context) {
  const script = [
    'const update = require(process.argv[1]);',
    'const context = JSON.parse(process.argv[2]);',
    'update._applyRelease(context).then(function () { console.log("OK"); })',
    '  .catch(function (err) { console.error("ERR " + err.message); process.exit(1); });'
  ].join('\n');

  const result = spawnSync(process.execPath, ['-e', script, updateModule, JSON.stringify(context)], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, {
      APP_INSTALL_ROOT: installRoot,
      APP_ROOT: appRoot,
      APP_DATA_DIR: path.join(installRoot, 'data'),
      APP_UPLOADS_DIR: path.join(installRoot, 'www', 'uploads'),
      UPDATE_STRATEGY: 'release',
      FINTLINK_LAUNCHER: '1'
    })
  });

  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || ''
  };
}

test('蓝绿发布：构建新版本、切换 current 并删除旧文件', async function () {
  await withTemp(async function (dir) {
    const installRoot = path.join(dir, 'install');
    const appRoot = path.join(installRoot, 'app');
    const staging = path.join(dir, 'staging');

    await write(path.join(appRoot, 'server.js'), '// server\n');
    await write(path.join(appRoot, 'package.json'), '{"version":"1.0.0"}\n');
    await write(path.join(appRoot, 'lib', 'paths.js'), '// paths\n');
    await write(path.join(appRoot, 'www', 'index.html'), '<h1>home</h1>\n');
    await write(path.join(appRoot, 'old.js'), 'old\n');
    await write(path.join(appRoot, 'lib', 'keep.js'), 'old keep\n');

    await write(path.join(staging, 'new.js'), 'new\n');
    await write(path.join(staging, 'lib', 'keep.js'), 'new keep\n');

    const context = {
      state: { state: 'updating', phase: 'applying', from: '1.0.0', to: '1.1.0' },
      remote: { version: '1.1.0', commit: 'a'.repeat(40) },
      changed: [{ path: 'new.js' }, { path: 'lib/keep.js' }],
      deleted: ['old.js'],
      stagingRoot: staging
    };

    const result = applyInChild(installRoot, appRoot, context);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /OK/);

    const releaseMod = require('../lib/release');
    const current = await releaseMod.resolveCurrentDir(installRoot);
    assert.ok(current, 'current 应指向新版本');
    assert.equal(await fsp.readFile(path.join(current, 'new.js'), 'utf8'), 'new\n');
    assert.equal(await fsp.readFile(path.join(current, 'lib', 'keep.js'), 'utf8'), 'new keep\n');
    await assert.rejects(fsp.stat(path.join(current, 'old.js')), { code: 'ENOENT' });
    assert.ok((await fsp.stat(path.join(current, '.release.json'))).isFile());
  });
});

test('蓝绿发布：缺少关键文件时不切换 current 并清理半成品', async function () {
  await withTemp(async function (dir) {
    const installRoot = path.join(dir, 'install');
    const appRoot = path.join(installRoot, 'app');
    const staging = path.join(dir, 'staging');

    await write(path.join(appRoot, 'server.js'), '// server\n');
    await write(path.join(appRoot, 'package.json'), '{"version":"1.0.0"}\n');
    await write(path.join(appRoot, 'lib', 'paths.js'), '// paths\n');
    // 故意缺少 www/index.html
    await write(path.join(staging, 'new.js'), 'new\n');

    const context = {
      state: { state: 'updating', phase: 'applying', from: '1.0.0', to: '1.1.0' },
      remote: { version: '1.1.0', commit: 'b'.repeat(40) },
      changed: [{ path: 'new.js' }],
      deleted: [],
      stagingRoot: staging
    };

    const result = applyInChild(installRoot, appRoot, context);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /缺少关键文件/);

    const releaseMod = require('../lib/release');
    assert.equal(await releaseMod.resolveCurrentDir(installRoot), null);
    const releases = await releaseMod.listReleases(installRoot);
    assert.equal(releases.length, 0);
  });
});
