'use strict';
/**
 * Time-based one-time passwords (RFC 6238 / RFC 4226) for two-step sign-in with any
 * authenticator app, plus single-use recovery codes. No external services involved.
 */
const crypto = require('node:crypto');
const sec = require('./security');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30000;

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function hotp(key, counter, digits) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** The code an authenticator app shows at time `ms`. */
function codeAt(secret, ms, digits = 6) {
  return hotp(base32Decode(secret), Math.floor(ms / STEP_MS), digits);
}

/**
 * Check a 6-digit code, allowing one step (30 s) of clock drift either way.
 * Returns the matched time step, or null. Steps at or before `lastStep` are refused (no replays).
 */
function verify(secret, code, { now = Date.now(), lastStep = -1 } = {}) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const key = base32Decode(secret);
  const step = Math.floor(now / STEP_MS);
  for (const s of [step - 1, step, step + 1]) {
    if (s <= lastStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(hotp(key, s, 6)), Buffer.from(c))) return s;
  }
  return null;
}

function generateSecret() { return base32Encode(crypto.randomBytes(20)); }

/** Setup link for authenticator apps. Uses the alias, never the email, as the account label. */
function otpauthUrl(secret, alias) {
  const label = encodeURIComponent(`Entwine:${alias}`).replace('%3A', ':');
  return `otpauth://totp/${label}?secret=${secret}&issuer=Entwine&algorithm=SHA1&digits=6&period=30`;
}

const normalizeRecovery = code => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function makeRecoveryCodes(n = 8) {
  const codes = Array.from({ length: n }, () => sec.randomCode(2, 4));
  return { codes, hashes: codes.map(c => sec.sha256(normalizeRecovery(c))) };
}

/** Returns the remaining hashes if `code` matched one (which is then used up), else null. */
function useRecoveryCode(hashes, code) {
  const h = sec.sha256(normalizeRecovery(code));
  const i = (hashes || []).indexOf(h);
  if (i < 0) return null;
  return hashes.filter((_, j) => j !== i);
}

module.exports = { base32Encode, base32Decode, codeAt, verify, generateSecret, otpauthUrl, makeRecoveryCodes, useRecoveryCode };
