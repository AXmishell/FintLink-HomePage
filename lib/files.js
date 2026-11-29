'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');

async function readTextFile(file) {
  return fsp.readFile(file, 'utf8');
}

async function readJsonFile(file) {
  return JSON.parse(await readTextFile(file));
}

async function writeFileAtomic(file, data, options) {
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    await fsp.writeFile(tmp, data, options);
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.unlink(tmp).catch(function () {});
    throw err;
  }
}

async function writeJsonFile(file, value, options) {
  await writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n', options);
}

module.exports = { readTextFile, readJsonFile, writeFileAtomic, writeJsonFile };
