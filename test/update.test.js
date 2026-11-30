'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const update = require('../lib/update');

test('gitBlobSha 与 git 的对象哈希一致', function () {
  assert.equal(update.gitBlobSha(Buffer.alloc(0)), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
  assert.equal(update.gitBlobSha(Buffer.from('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('isSafeRelative 拒绝路径穿越与绝对路径', function () {
  assert.equal(update.isSafeRelative('lib/api.js'), true);
  assert.equal(update.isSafeRelative('www/images/a.png'), true);
  assert.equal(update.isSafeRelative('../package.json'), false);
  assert.equal(update.isSafeRelative('lib/../../etc/passwd'), false);
  assert.equal(update.isSafeRelative('/etc/passwd'), false);
  assert.equal(update.isSafeRelative('C:\\Windows\\system32'), false);
  assert.equal(update.isSafeRelative('a\\b.js'), true);
  assert.equal(update.isSafeRelative(''), false);
  assert.equal(update.isSafeRelative('a//b'), false);
  assert.equal(update.isSafeRelative('a\0b'), false);
});

test('isExcluded 保护运行时数据与依赖目录', function () {
  assert.equal(update.isExcluded('data/site.json'), true);
  assert.equal(update.isExcluded('data/auth.json'), true);
  assert.equal(update.isExcluded('www/uploads/avatar.png'), true);
  assert.equal(update.isExcluded('.git/config'), true);
  assert.equal(update.isExcluded('node_modules/foo/index.js'), true);
  assert.equal(update.isExcluded('.env'), true);
  assert.equal(update.isExcluded('.env.local'), true);
  assert.equal(update.isExcluded('app.log'), true);
  assert.equal(update.isExcluded('lib/api.js'), false);
  assert.equal(update.isExcluded('server.js'), false);
  assert.equal(update.isExcluded('www/js/admin.js'), false);
});

test('normalizeVersion 去掉前缀 v', function () {
  assert.equal(update.normalizeVersion('v1.2.3'), '1.2.3');
  assert.equal(update.normalizeVersion('  V2.0.0 '), '2.0.0');
  assert.equal(update.normalizeVersion('1.0.0'), '1.0.0');
  assert.equal(update.normalizeVersion(null), '');
});

test('compareVersions 按数字比较且识别降级', function () {
  assert.equal(update.compareVersions('1.2.0', '1.10.0'), -1);
  assert.equal(update.compareVersions('v2.0.0', '1.9.9'), 1);
  assert.equal(update.compareVersions('1.0', '1.0.0'), 0);
  assert.equal(update.compareVersions('1.0.1', '1.0.0'), 1);
});

test('planChanges 识别新增、修改与需要删除的旧文件', function () {
  const remote = [
    { path: 'server.js', sha: 'a', size: 1 },
    { path: 'lib/new.js', sha: 'b', size: 2 },
    { path: 'lib/keep.js', sha: 'd', size: 3 }
  ];
  const local = { 'server.js': 'a', 'lib/old.js': 'c', 'lib/keep.js': 'd' };
  const managed = { 'lib/old.js': 'c', 'lib/keep.js': 'd' };

  const plan = update.planChanges(remote, local, managed);
  assert.deepEqual(plan.changed.map(function (item) { return [item.path, item.status]; }), [
    ['lib/new.js', 'added']
  ]);
  assert.deepEqual(plan.deleted, ['lib/old.js']);
});

test('planChanges 不删除受保护或排除的文件', function () {
  const remote = [];
  const local = {};
  const managed = {
    'server.js': 'a',
    'package.json': 'b',
    'data/site.json': 'c',
    'www/uploads/a.png': 'd',
    'lib/old.js': 'e'
  };

  const plan = update.planChanges(remote, local, managed);
  assert.deepEqual(plan.deleted, ['lib/old.js']);
  assert.equal(update.isProtectedDelete('server.js'), true);
  assert.equal(update.isProtectedDelete('lib/old.js'), false);
});

test('isExcluded 不触碰蓝绿发布的 current 与 release 元数据', function () {
  assert.equal(update.isExcluded('current'), true);
  assert.equal(update.isExcluded('current/server.js'), true);
  assert.equal(update.isExcluded('.release.json'), true);
});

async function withTemp(run) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fintlink-apply-'));
  try {
    await run(dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('applyFiles 写入新增/修改文件并删除旧文件', async function () {
  await withTemp(async function (dir) {
    const base = path.join(dir, 'app');
    const staging = path.join(dir, 'staging');
    const backup = path.join(dir, 'backup');

    await fsp.mkdir(path.join(base, 'lib'), { recursive: true });
    await fsp.writeFile(path.join(base, 'lib', 'a.js'), 'old');
    await fsp.writeFile(path.join(base, 'lib', 'old.js'), 'bye');

    await fsp.mkdir(path.join(staging, 'lib'), { recursive: true });
    await fsp.writeFile(path.join(staging, 'lib', 'a.js'), 'new');
    await fsp.writeFile(path.join(staging, 'lib', 'new.js'), 'hi');

    await update._applyFiles(
      base,
      backup,
      staging,
      [{ path: 'lib/a.js' }, { path: 'lib/new.js' }],
      ['lib/old.js']
    );

    assert.equal(await fsp.readFile(path.join(base, 'lib', 'a.js'), 'utf8'), 'new');
    assert.equal(await fsp.readFile(path.join(base, 'lib', 'new.js'), 'utf8'), 'hi');
    await assert.rejects(fsp.stat(path.join(base, 'lib', 'old.js')), { code: 'ENOENT' });
    assert.equal(await fsp.readFile(path.join(backup, 'lib', 'a.js'), 'utf8'), 'old');
    assert.equal(await fsp.readFile(path.join(backup, 'lib', 'old.js'), 'utf8'), 'bye');
  });
});

test('applyFiles 失败时回滚已写入的文件', async function () {
  await withTemp(async function (dir) {
    const base = path.join(dir, 'app');
    const staging = path.join(dir, 'staging');
    const backup = path.join(dir, 'backup');

    await fsp.mkdir(path.join(base, 'lib'), { recursive: true });
    await fsp.writeFile(path.join(base, 'lib', 'a.js'), 'old');
    await fsp.writeFile(path.join(base, 'lib', 'keep.js'), 'keep');

    await fsp.mkdir(path.join(staging, 'lib'), { recursive: true });
    await fsp.writeFile(path.join(staging, 'lib', 'a.js'), 'new');

    await assert.rejects(update._applyFiles(
      base,
      backup,
      staging,
      [{ path: 'lib/a.js' }, { path: 'lib/missing.js' }],
      ['lib/keep.js']
    ));

    assert.equal(await fsp.readFile(path.join(base, 'lib', 'a.js'), 'utf8'), 'old');
    assert.equal(await fsp.readFile(path.join(base, 'lib', 'keep.js'), 'utf8'), 'keep');
  });
});

