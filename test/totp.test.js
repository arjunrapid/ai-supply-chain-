'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const totp = require('../src/totp');

// RFC 6238 Appendix B, SHA-1, 8 digits. Shared secret is the ASCII string "12345678901234567890".
const RFC_SECRET = totp.base32Encode(Buffer.from('12345678901234567890', 'ascii'));
const VECTORS = [
  [59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'],
  [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']
];

test('base32 encodes the RFC secret and round-trips', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(totp.base32Decode(RFC_SECRET).toString('ascii'), '12345678901234567890');
  assert.equal(totp.base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq').toString('ascii'), '12345678901234567890');
});

test('codes match the RFC 6238 test vectors', () => {
  for (const [t, code] of VECTORS) assert.equal(totp.codeAt(RFC_SECRET, t * 1000, 8), code, `t=${t}`);
  assert.equal(totp.codeAt(RFC_SECRET, 59 * 1000), '287082', '6-digit codes are the last six digits');
});

test('verify accepts one step of clock drift and refuses replays', () => {
  const secret = totp.generateSecret();
  const now = 1_800_000_000_000;
  const step = Math.floor(now / 30000);
  assert.equal(totp.verify(secret, totp.codeAt(secret, now), { now }), step);
  assert.equal(totp.verify(secret, totp.codeAt(secret, now - 30000), { now }), step - 1);
  assert.equal(totp.verify(secret, totp.codeAt(secret, now + 30000), { now }), step + 1);
  assert.equal(totp.verify(secret, totp.codeAt(secret, now - 90000), { now }), null, 'too old');
  assert.equal(totp.verify(secret, totp.codeAt(secret, now), { now, lastStep: step }), null, 'already used');
  assert.equal(totp.verify(secret, '12345', { now }), null);
  assert.equal(totp.verify(secret, 'abcdef', { now }), null);
});

test('secrets are 160-bit and the setup URL hides the email', () => {
  const s = totp.generateSecret();
  assert.equal(totp.base32Decode(s).length, 20);
  const url = totp.otpauthUrl(s, 'Velvet Heron 42');
  assert.match(url, /^otpauth:\/\/totp\/Entwine:Velvet%20Heron%2042\?secret=[A-Z2-7]+&issuer=Entwine/);
});

test('recovery codes are single-use and checked by hash', () => {
  const { codes, hashes } = totp.makeRecoveryCodes();
  assert.equal(codes.length, 8);
  assert.ok(hashes.every(h => !codes.includes(h)));
  const left = totp.useRecoveryCode(hashes, codes[3].toLowerCase());
  assert.equal(left.length, 7);
  assert.equal(totp.useRecoveryCode(left, codes[3]), null);
  assert.equal(totp.useRecoveryCode(hashes, 'NOPE-NOPE'), null);
});
