'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WWW_ROOT = path.join(ROOT, 'www');
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'site.json');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const UPLOADS_DIR = path.join(WWW_ROOT, 'uploads');
const REAL_WWW_ROOT = fs.existsSync(WWW_ROOT) ? fs.realpathSync(WWW_ROOT) : WWW_ROOT;

module.exports = { ROOT, WWW_ROOT, REAL_WWW_ROOT, DATA_DIR, DATA_FILE, AUTH_FILE, UPLOADS_DIR };
