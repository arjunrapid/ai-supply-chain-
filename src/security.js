'use strict';
/**
 * Encryption at rest, password hashing, tokens.
 *
 * Medical data (report JSON and uploaded files) is encrypted with AES-256-GCM using a
 * server data key: ENTWINE_DATA_KEY (64 hex chars) or, if unset, a key generated on first
 * run and stored next to the database with 0600 permissions.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

let DATA_KEY = null;

function initKey(dataDir) {
  const fromEnv = process.env.ENTWINE_DATA_KEY;
  if (fromEnv) {
    if (!/^[0-9a-fA-F]{64}$/.test(fromEnv)) throw new Error('ENTWINE_DATA_KEY must be 64 hex characters');
    DATA_KEY = Buffer.from(fromEnv, 'hex');
    return;
  }
  const keyFile = path.join(dataDir, '.datakey');
  if (fs.existsSync(keyFile)) {
    DATA_KEY = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
  } else {
    DATA_KEY = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, DATA_KEY.toString('hex'), { mode: 0o600 });
  }
}

function key() {
  if (!DATA_KEY) throw new Error('Data key not initialised');
  return DATA_KEY;
}

function encryptBuffer(buf) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}

function decryptBuffer(blob) {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const ct = blob.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

function encryptJSON(obj) {
  return 'v1:' + encryptBuffer(Buffer.from(JSON.stringify(obj), 'utf8')).toString('base64');
}

function decryptJSON(text) {
  if (!text || !text.startsWith('v1:')) throw new Error('Unknown ciphertext format');
  return JSON.parse(decryptBuffer(Buffer.from(text.slice(3), 'base64')).toString('utf8'));
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

// No 0/O, 1/I/L to keep codes easy to read aloud.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randomCode(groups = 2, size = 4) {
  const parts = [];
  for (let g = 0; g < groups; g++) {
    let s = '';
    for (let i = 0; i < size; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    parts.push(s);
  }
  return parts.join('-');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = {
  initKey, encryptBuffer, decryptBuffer, encryptJSON, decryptJSON,
  hashPassword, verifyPassword, randomToken, sha256, randomCode, safeEqual
};
