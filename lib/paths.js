'use strict';

const fs = require('node:fs');
const path = require('node:path');

/*
 * 路径解析。
 *
 * 默认布局（单目录就地更新）：
 *   ROOT = INSTALL_ROOT = 项目根目录，data/ 在项目内，www/uploads 在 www/ 下。
 *
 * 蓝绿布局（launcher.js + .update/releases/ + current 软链）：
 *   INSTALL_ROOT 是部署根目录，ROOT 是当前 release 的代码目录；
 *   data/ 与 www/uploads 通过 APP_* 环境变量指向部署根目录下的共享目录。
 * 这样发布新版本时只切换 current 软链，数据与上传文件不随版本复制。
 */
const ROOT = process.env.APP_ROOT
  ? path.resolve(process.env.APP_ROOT)
  : path.join(__dirname, '..');
const INSTALL_ROOT = process.env.APP_INSTALL_ROOT
  ? path.resolve(process.env.APP_INSTALL_ROOT)
  : ROOT;
const WWW_ROOT = process.env.APP_WWW_ROOT
  ? path.resolve(process.env.APP_WWW_ROOT)
  : path.join(ROOT, 'www');
const DATA_DIR = process.env.APP_DATA_DIR
  ? path.resolve(process.env.APP_DATA_DIR)
  : path.join(INSTALL_ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'site.json');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const UPLOADS_DIR = process.env.APP_UPLOADS_DIR
  ? path.resolve(process.env.APP_UPLOADS_DIR)
  : path.join(INSTALL_ROOT, 'www', 'uploads');
const REAL_WWW_ROOT = fs.existsSync(WWW_ROOT) ? fs.realpathSync(WWW_ROOT) : WWW_ROOT;
const REAL_UPLOADS_DIR = fs.existsSync(UPLOADS_DIR) ? fs.realpathSync(UPLOADS_DIR) : UPLOADS_DIR;

module.exports = {
  ROOT,
  INSTALL_ROOT,
  WWW_ROOT,
  REAL_WWW_ROOT,
  DATA_DIR,
  DATA_FILE,
  AUTH_FILE,
  UPLOADS_DIR,
  REAL_UPLOADS_DIR
};
