'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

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
