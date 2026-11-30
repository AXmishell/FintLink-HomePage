'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

let runRoot;
let dataDir;
let generate;

function baseConfig() {
  return {
    site: {
      name: '生成测试站',
      title: '生成测试站 · 首页',
      description: '用于验证静态预生成的描述',
      url: 'https://example.com',
      footerScript: 'document.documentElement.dataset.generated = "yes";'
    },
    profile: { name: 'Tester', socials: [] },
    nav: { sites: [], tools: [] },
    friends: { items: [] }
  };
}

before(function () {
  runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fintlink-generate-'));
  dataDir = path.join(runRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(runRoot, 'www'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'www', 'index.html'), path.join(runRoot, 'www', 'index.html'));
  fs.writeFileSync(
    path.join(dataDir, 'site.json'),
    JSON.stringify(baseConfig(), null, 2) + '\n',
    'utf8'
  );

  process.env.APP_ROOT = runRoot;
  process.env.APP_DATA_DIR = dataDir;
  process.env.APP_UPLOADS_DIR = path.join(runRoot, 'www', 'uploads');

  generate = require('../lib/generate');
});

after(function () {
  if (runRoot) fs.rmSync(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('保存配置后生成完整首页、页脚与元信息', async function () {
  const meta = await generate.generate();

  assert.equal(meta.generator, generate.GENERATOR_VERSION);
  assert.ok(meta.configHash);
  assert.ok(meta.templateKey);
  assert.ok(meta.id);

  const dir = path.join(dataDir, 'generated');
  const html = await fsp.readFile(path.join(dir, 'index.html'), 'utf8');
  const footer = await fsp.readFile(path.join(dir, 'footer.js'), 'utf8');
  const savedMeta = JSON.parse(await fsp.readFile(path.join(dir, 'meta.json'), 'utf8'));

  assert.ok(html.includes('id="site-config"'), '应内嵌站点配置');
  assert.ok(html.includes('<title>生成测试站 · 首页</title>'), '应注入标题');
  assert.ok(html.includes('rel="canonical"'), '应注入 canonical');
  assert.ok(html.includes('<script src="/footer.js" defer></script>'), '应引用页脚脚本');
  assert.ok(!html.includes('footerScript'), '页脚脚本不应重复写入配置 JSON');
  assert.equal(footer, baseConfig().site.footerScript);
  assert.equal(savedMeta.id, meta.id);
});

test('配置未变化时可以直接读取生成结果', async function () {
  const config = JSON.parse(await fsp.readFile(path.join(dataDir, 'site.json'), 'utf8'));
  const generated = await generate.loadFresh(config);

  assert.ok(generated);
  assert.ok(generated.html.includes('生成测试站'));
  assert.equal(generated.footer, config.site.footerScript);
});

test('配置变化后旧生成文件立即失效', async function () {
  const config = JSON.parse(await fsp.readFile(path.join(dataDir, 'site.json'), 'utf8'));
  config.site.title = '修改后的标题';

  assert.equal(await generate.loadFresh(config), null, '配置哈希不一致时应回退');
});

test('重新生成后使用新配置', async function () {
  const config = JSON.parse(await fsp.readFile(path.join(dataDir, 'site.json'), 'utf8'));
  config.site.title = '修改后的标题';
  fs.writeFileSync(path.join(dataDir, 'site.json'), JSON.stringify(config, null, 2) + '\n', 'utf8');

  await generate.generate();
  const generated = await generate.loadFresh(config);

  assert.ok(generated);
  assert.ok(generated.html.includes('<title>修改后的标题</title>'));
});

test('模板变化后旧生成文件失效，重新生成后包含新模板', async function () {
  const config = JSON.parse(await fsp.readFile(path.join(dataDir, 'site.json'), 'utf8'));
  const templateFile = path.join(runRoot, 'www', 'index.html');
  fs.appendFileSync(templateFile, '\n<!-- template-v2 -->\n', 'utf8');

  assert.equal(await generate.loadFresh(config), null, '模板变化后应回退');

  await generate.generate();
  const generated = await generate.loadFresh(config);
  assert.ok(generated);
  assert.ok(generated.html.includes('<!-- template-v2 -->'));
});

test('缺少 meta.json 时不会返回过期生成结果', async function () {
  const config = JSON.parse(await fsp.readFile(path.join(dataDir, 'site.json'), 'utf8'));
  fs.rmSync(path.join(dataDir, 'generated', 'meta.json'), { force: true });

  assert.equal(await generate.loadFresh(config), null);
});

test('配置哈希与对象键顺序无关', function () {
  assert.equal(
    generate.hashConfig({ site: { title: 'a', name: 'b' }, nav: { tools: [] } }),
    generate.hashConfig({ nav: { tools: [] }, site: { name: 'b', title: 'a' } })
  );
});
