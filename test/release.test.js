'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const release = require('../lib/release');

async function withInstall(run) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fintlink-release-'));
  try {
    await run(dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('releaseId 生成安全的目录名', function () {
  const id = release.releaseId('v1.2.3', 'abcdef0123456789abcdef0123456789abcdef01', 1700000000000);
  assert.equal(id, '1.2.3-abcdef0-1700000000000');
  assert.match(release.releaseId('../../etc', 'zzz', 1), /^etc-unknown-1$/);
});

test('current 指针文件可解析出 release 目录，且拒绝越界路径', async function () {
  await withInstall(async function (root) {
    const releaseDir = path.join(release.releasesDir(root), '1.0.0-abcdef0-1');
    await fsp.mkdir(releaseDir, { recursive: true });
    await fsp.writeFile(path.join(releaseDir, 'server.js'), '// test\n');

    await release.writePointer(root, releaseDir);
    assert.equal(await release.resolveCurrentDir(root), releaseDir);

    const info = await release.currentInfo(root);
    assert.equal(info.id, '1.0.0-abcdef0-1');

    // 指向 releases 之外的路径必须被忽略
    await fsp.writeFile(release.currentPointerPath(root), JSON.stringify({ path: '../../etc' }));
    assert.equal(await release.resolveCurrentDir(root), null);
  });
});

test('pruneReleases 保留最新版本与当前版本', async function () {
  await withInstall(async function (root) {
    const dir = release.releasesDir(root);
    const names = ['a', 'b', 'c', 'd'];
    for (const name of names) {
      await fsp.mkdir(path.join(dir, name), { recursive: true });
      // 拉开 mtime，保证排序稳定
      const time = new Date(Date.now() - (10 - names.indexOf(name)) * 1000);
      await fsp.utimes(path.join(dir, name), time, time);
    }

    const current = path.join(dir, 'a');
    const removed = await release.pruneReleases(root, 1, current);
    assert.equal(removed, 2);

    const left = (await release.listReleases(root)).map(function (item) { return item.id; }).sort();
    assert.deepEqual(left, ['a', 'd']);
  });
});
